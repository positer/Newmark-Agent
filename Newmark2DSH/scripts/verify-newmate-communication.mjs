import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createAgentApi } from '../packages/newmark-core/components/agent-api/component.js';
import { createNewMate } from '../packages/newmark-core/components/newmate/component.js';
import { CLAWBOT_FILE, CLAWBOT_TEXT, COMMUNICATION_CONFIG, COMMUNICATION_FAMILY, createCommunicationFamily } from '../packages/newmark-core/components/newmate/lib/communication-tools.js';
import { hostTools } from './lib/host-call.mjs';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'newmate-communication-'));
const config = path.join(root, 'config', COMMUNICATION_CONFIG);
const statePath = path.join(root, 'newMate', 'state.json');
const calls = [];
const requests = [];
const now = () => new Date('2026-12-08T12:00:00+08:00').valueOf();
const plugin = { name: 'fixture_relay', description: 'Fixture relay', parameters: { type: 'object' } };
let api, intent, silence = false, serial = 0;
const tools = {
  ...hostTools(async call => {
    if (call.name === plugin.name) {
      calls.push(call.arguments);
      return { isError: false, value: { ok: true, id: 'relay-fixture' } };
    }
    const sender = api.tools().find(definition => definition.name === call.name);
    return { isError: false, value: await sender.execute(call.arguments, { signal: call.signal }) };
  }),
  getAll: () => [plugin],
};
const channel = {
  async sendText(args) { calls.push(args); return { ok: true, messageId: 'clawbot-fixture' }; },
  async sendFile(args) { calls.push(args); return { ok: true, messageId: 'file-fixture' }; },
};
const family = createCommunicationFamily({ root, tools, getChannel: () => channel });
const mate = createNewMate({ root, tools, communicationFamily: family, now, agents: () => null });
const core = { model: () => ({ provider: 'fixture', model: 'fixture' }) };
const llm = {
  async listModels(provider) { return [{ provider, id: 'fixture' }]; },
  async *stream(request) {
    requests.push(request);
    if (silence) {
      silence = false;
      await mate.configure({ snoozeUntil: now() + 60000 });
    }
    if (intent) {
      const { name, args } = intent;
      intent = null;
      yield { type: 'block-end', index: 0, block: { type: 'tool-call', id: `send-${serial++}`, name, arguments: JSON.stringify(args) } };
      yield { type: 'finish', reason: { kind: 'tool-calls' } };
    } else {
      yield { type: 'block-end', index: 0, block: { type: 'text', text: '{"notify":false,"text":"处理完成。"}' } };
      yield { type: 'finish', reason: { kind: 'stop' } };
    }
  },
};
api = createAgentApi({ root, services: () => ({ tools, core, llm }) });

let passed = 0;
function check(description, condition) {
  assert.ok(condition, description);
  console.log(`ok ${++passed} - ${description}`);
}
async function chat() {
  const task = mate.chat('通信工具族验收');
  await mate.tick();
  const receipt = mate.state().tasks.find(({ id }) => id === task.id);
  assert.equal(receipt.status, 'completed', receipt.error);
}
function plan(entry) {
  fs.writeFileSync(config, JSON.stringify({ family: COMMUNICATION_FAMILY, tools: [entry] }));
}
function autoTask() {
  const state = JSON.parse(fs.readFileSync(statePath, 'utf8'));
  state.tasks.push({ id: `automatic-${serial++}`, status: 'pending', kind: 'forced_proactive',
    destination: 'newmate', threadId: 'default', prompt: '自主检查是否有值得汇报的结果', created: now() });
  fs.writeFileSync(statePath, JSON.stringify(state) + '\n');
}

try {
  await chat();
  check('a normal model answer performs no proactive send', calls.length === 0);
  await mate.configure({ companion: true, initiative: true, quietEnabled: false });
  autoTask();
  intent = { name: CLAWBOT_TEXT, args: { text: '已确认结果' } };
  const initialRequest = requests.length;
  await mate.tick();
  check('the automatic run receives the ClawBot text tool but not the file tool',
    requests[initialRequest].tools.some(({ name }) => name === CLAWBOT_TEXT)
      && !requests[initialRequest].tools.some(({ name }) => name === CLAWBOT_FILE));
  check('the model tool call sends once even when the independent desktop notify verdict is false',
    calls.length === 1 && calls[0].text === '已确认结果'
      && JSON.stringify(requests.at(-1).messages).includes('clawbot-fixture'));
  autoTask();
  intent = { name: CLAWBOT_TEXT, args: { text: '不应发送' } };
  silence = true;
  await mate.tick();
  check('a snooze beginning during model thinking blocks the automatic send', calls.length === 1
    && JSON.stringify(requests.at(-1).messages).includes('communication_blocked'));
  await mate.configure({ snoozeUntil: 0 });

  fs.mkdirSync(path.dirname(config), { recursive: true });
  const entry = {
    name: 'newmate_comm_report', tool: 'fixture_relay', description: 'Send to the configured channel',
    schema: { type: 'object', properties: { text: { type: 'string', maxLength: 24 } },
      required: ['text'], additionalProperties: false },
    arguments: { destination: 'channel-a' },
  };
  plan(entry);
  const stale = family.snapshot().definitions[entry.name];
  plan({ ...entry, arguments: { destination: 'channel-b' } });
  check('an already advertised tool refuses stale configuration', (await stale.execute({ text: 'Old' })).code === 'communication_config_changed');
  const newRequest = requests.length;
  intent = { name: entry.name, args: { text: 'New' } };
  await chat();
  check('the new config publishes its schema and only dispatches the named target with fixed arguments',
    requests[newRequest].tools.some(({ name, parameters }) => name === entry.name && parameters.properties.text.maxLength === 24)
      && !requests[newRequest].tools.some(({ name }) => [plugin.name, CLAWBOT_TEXT, CLAWBOT_FILE].includes(name))
      && calls.at(-1).text === 'New' && calls.at(-1).destination === 'channel-b');
  intent = { name: entry.name, args: { text: 'wrong', destination: 'elsewhere' } };
  await chat();
  check('unchecked model fields cannot override the configured destination', calls.length === 2
    && JSON.stringify(requests.at(-1).messages).includes('communication_invalid_arguments'));
  fs.writeFileSync(path.join(path.dirname(config), 'newmate-pretoken.json'), JSON.stringify({
    checks: [{ id: 'relay', tool: plugin.name, arguments: { text: 'pretend check' } }],
  }));
  await chat();
  check('configured send tools cannot also be invoked by the pretoken checks', calls.length === 2
    && mate.startupChecks.snapshot().checks[0]?.ok === false);
  fs.writeFileSync(config, '{"family":"invalid"}');
  check('invalid configuration disables the family and keeps its last routes masked', Object.keys(family.snapshot().definitions).length === 0
    && family.snapshot().targets.has(plugin.name) && mate.memoryContext().communication.error);
  console.log(`PASS ${passed} communication-family checks`);
} finally {
  mate.stop();
  fs.rmSync(root, { recursive: true, force: true });
}
