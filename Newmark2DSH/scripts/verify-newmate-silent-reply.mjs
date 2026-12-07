import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createAgentApi } from '../packages/newmark-core/components/agent-api/component.js';
import { createNewMate } from '../packages/newmark-core/components/newmate/component.js';
import { normalizeReply } from '../packages/newmark-core/components/newmate/lib/reply-format.js';
import { hostTools } from './lib/host-call.mjs';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'newmate-silent-'));
const statePath = path.join(root, 'newMate', 'state.json');
let time = Date.parse('2026-12-08T09:00:00+08:00');
let response = '{"reply":false}', passed = 0;
const notifications = [], requests = [];
const llm = {
  async listModels(provider) { return [{ provider, id: 'fixture' }]; },
  async *stream(request) {
    requests.push(request);
    if (response) yield { type: 'block-end', index: 0, block: { type: 'text', text: response } };
    yield { type: 'finish', reason: { kind: 'stop' } };
  },
};
const core = { model: () => ({ provider: 'fixture', model: 'fixture' }) };
let send;
const tools = { ...hostTools(async call => ({
  isError: false, value: await send.execute(call.arguments, { signal: call.signal }),
})), getAll: () => [] };
send = createAgentApi({ root, services: () => ({ tools, core, llm }) }).tools().find(tool => tool.name === 'agent_api_send');
const mount = () => createNewMate({ root, tools, now: () => time, agents: () => null, onNotify: m => notifications.push(m) });
let mate = mount();
const check = (label, condition) => { assert.ok(condition, label); console.log(`ok ${++passed} - ${label}`); };
const task = id => mate.state().tasks.find(row => row.id === id);
const todo = id => mate.state().todos.find(row => row.id === id);
async function chat(text) {
  const { id } = mate.chat(text);
  await mate.tick();
  return id;
}
function schedule(content, repeat) {
  return mate.todoAdd({ content, repeat, mode: 'conversation', activateAt: new Date(time + 1000).toISOString() }).todo;
}

try {
  await mate.configure({ companion: true, initiative: false, quietEnabled: false });
  const silent = await chat('收到，谢谢');
  check('explicit silence completes the task without an assistant message or desktop bubble',
    task(silent).status === 'completed' && task(silent).noReply === true
      && mate.state().messages.length === 1 && notifications.length === 0 && !mate.loopStatus().running);
  check('the model receives the silence option and MCP-visible task carries the durable outcome',
    JSON.stringify(requests[0].messages).includes('reply') && task(silent).noReply === true);

  response = '{"text":"结论已核对。","notify":false}';
  const normal = await chat('核对结果是什么？');
  check('a normal answer keeps its text even when the notify flag is false', mate.state().messages.some(m => m.id === normal && m.text === '结论已核对。'));
  response = '';
  const empty = await chat('提供明确结果');
  check('an empty provider stream remains a failure', task(empty).status === 'failed' && !task(empty).noReply);
  assert.throws(() => normalizeReply('{"reply":false,"text":"冲突"}'), /静默回复协议/);
  check('malformed no-reply envelopes are rejected', normalizeReply('{"text":""}').noReply !== true);

  response = '{"reply":false}';
  const once = schedule('后台整理，无事不用回复');
  time += 2000;
  await mate.tick();
  check('a silent one-shot delegated todo completes without a delivery receipt',
    todo(once.id).status === 'completed' && task(todo(once.id).taskId).noReply
      && !todo(once.id).messageId && !mate.state().messages.some(m => m.todoId === once.id));
  const recurring = schedule('每分钟检查', { every: 1, unit: 'min' });
  time += 2000;
  await mate.tick();
  const first = todo(recurring.id);
  check('a silent recurring todo advances the schedule without recording a delivery',
    first.status === 'pending' && first.activateAt > time && !first.messageId && !first.deliveries);
  mate.stop();
  mate = mount();
  await mate.tick();
  check('a restart retains the silent outcome without duplicate inference',
    todo(recurring.id).taskId === first.taskId && task(first.taskId).noReply && todo(recurring.id).activateAt === first.activateAt);
  response = '{"text":"检查发现问题。"}';
  time = first.activateAt + 1000;
  await mate.tick();
  const second = todo(recurring.id);
  check('the next occurrence uses a distinct task and can deliver a normal reply',
    second.taskId !== first.taskId && second.deliveries === 1 && task(second.taskId).status === 'completed'
      && mate.state().messages.filter(m => m.todoId === recurring.id).length === 1);

  response = '{"reply":false,"notify":false,"text":""}';
  await mate.configure({ initiative: true });
  const state = JSON.parse(fs.readFileSync(statePath, 'utf8'));
  state.tasks.push({ id: 'silent-proactive', status: 'pending', kind: 'forced_proactive',
    destination: 'newmate', threadId: 'default', prompt: '定时主动检查', created: time });
  fs.writeFileSync(statePath, JSON.stringify(state));
  await mate.tick();
  check('a scheduled proactive check may finish silently through the structured Agent API path',
    task('silent-proactive').noReply === true && !mate.state().messages.some(m => m.id === 'silent-proactive'));
  console.log(`PASS ${passed} explicit silent-reply checks`);
} finally {
  mate.stop();
  fs.rmSync(root, { recursive: true, force: true });
}
