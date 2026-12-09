import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createAgentApi } from '../packages/newmark-core/components/agent-api/component.js';
import { runAgentLoop } from '../packages/newmark-core/components/agent-api/lib/loop.js';
import { createNewMate, newMateRunTools } from '../packages/newmark-core/components/newmate/component.js';
import { createShortMemory } from '../packages/newmark-core/components/memorylab/lib/short-memory.js';
import { newMateContext, withNewMateContext } from '../packages/newmark-core/lib/newmate-context.js';
import { hostTools } from './lib/host-call.mjs';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'newmate-policy-'));
const definition = name => ({ name, description: name, parameters: { type: 'object', properties: {} } });
const ok = result => ({ isError: false, value: { ok: true, result } });
let passed = 0;
function check(label, predicate) {
  assert.ok(predicate, label);
  console.log(`ok ${++passed} - ${label}`);
}
let now = Date.parse('2026-12-08T10:00:00+08:00');
let ready = false;
let hintRequest, privateEnvelope, holdHints = false;
const calls = [], sent = [];
const general = ['fixture_inventory', 'fixture_file_read'];
const privateTools = { newmate_ask: { ...definition('newmate_ask'), execute: () => ({ text: 'private' }) } };
const nativeScope = { session: { id: 'fixture-origin', header: {} } };
const ptcScope = { session: { id: 'ptc-origin', header: {} } };
const tools = {
  ...hostTools(async (call) => {
    calls.push(call);
    if (call.name === 'fixture_inventory') return { isError: false, value: { summary: 'inventory:' + call.arguments.project } };
    if (newMateContext()?.quietHint) {
      hintRequest = call;
      if (holdHints) return new Promise(resolve => call.signal.addEventListener('abort', () =>
        resolve(ok({ structured: { hints: ['过期结果甲', '过期结果乙'] } })), { once: true }));
      return ok({ structured: { hints: ['早上好！', '天琴项目如何？', 'https://example.com', '天琴项目如何？'] } });
    }
    sent.push({ call, context: newMateContext() });
    return ok({ output: '收到。' });
  }),
  getAll(scope) {
    const names = scope === ptcScope ? ['run_code']
      : scope === nativeScope ? ['fixture_file_read', 'newmate_todo_add']
        : [...general, 'agent_api_send', 'run_code', 'memory_lab_delete', 'newmate_todo_add'];
    return names.map(definition);
  },
};
const mate = createNewMate({
  root, now: () => now, tools, privateTools,
  agents: () => ({ get: id => id === 'fixture-origin' ? nativeScope : id === 'ptc-origin' ? ptcScope : undefined }),
  environment: () => ({ ready, idleMs: 5 * 60000 }),
});
try {
  const config = path.join(root, 'config', 'newmate-pretoken.json');
  fs.mkdirSync(path.dirname(config), { recursive: true });
  const writePlan = project => fs.writeFileSync(config, JSON.stringify({
    checks: [{ id: 'inventory', tool: 'fixture_inventory', arguments: { project } }],
  }));
  writePlan('A');
  mate.chat('第一个任务');
  await mate.tick();
  check('pretoken sends the configured name and exact arguments before inference',
    calls[0].name === 'fixture_inventory' && calls[0].arguments.project === 'A'
      && sent.at(-1).call.arguments.prompt.includes('inventory:A'));
  check('standalone chat mirrors the process general tools after excluding reserved families',
    general.every(name => sent.at(-1).call.arguments.tools.allow.includes(name))
      && !sent.at(-1).call.arguments.tools.allow.includes('run_code')
      && !sent.at(-1).call.arguments.tools.allow.includes('memory_lab_delete'));
  writePlan('B');
  mate.chat('第二个任务', { agent: nativeScope });
  await mate.tick();
  const bound = sent.at(-1);
  check('same-size config edit is visible to the next pretoken call',
    calls.filter(({ name }) => name === 'fixture_inventory').at(-1).arguments.project === 'B'
      && bound.call.arguments.prompt.includes('inventory:B') && !bound.call.arguments.prompt.includes('inventory:A'));
  check('bound native chat uses the exact origin visibility and private map', bound.context.toolScope === nativeScope
    && bound.call.arguments.tools.allow.includes('fixture_file_read') && !bound.call.arguments.tools.allow.includes('fixture_inventory')
    && bound.context.privateTools.newmate_ask === privateTools.newmate_ask);
  fs.writeFileSync(config, '{broken');
  mate.chat('第三个任务', { agent: ptcScope });
  await mate.tick();
  check('invalid config reports a warning and clears the stale snapshot', sent.at(-1).call.arguments.prompt.includes('pretoken JSON 格式错误')
    && !sent.at(-1).call.arguments.prompt.includes('inventory:B'));
  check('PTC does not grant process tools or expose the transport as a tool', !sent.at(-1).call.arguments.tools.allow.some(name =>
    [...general, 'run_code'].includes(name)));
  fs.writeFileSync(config, '{"checks":[]}');
  mate.chat('第四个任务');
  await mate.tick();
  check('an empty plan disables the whole configured family', mate.startupChecks.snapshot().checks.length === 0);
  check('automatic runs exclude host general tools and conversation mutation', !newMateRunTools({ automatic: true, general }).some(name =>
    [...general, 'newmate_conversation_new', 'newmate_conversation_send', 'newmate_ask'].includes(name)));

  createShortMemory(root, () => now).add({ content: '用户当前在推进天琴项目' });
  await mate.configure({ companion: true, initiative: false, quietEnabled: false });
  await mate.tick();
  check('hints use local fallbacks until an idle opportunity', !hintRequest && mate.companionHints().length === 3);
  const previous = mate.state().messages.length;
  ready = true;
  await mate.tick();
  await new Promise(resolve => setImmediate(resolve));
  check('an idle refresh uses memory, validates phrases, and stays outside the timeline',
    hintRequest?.arguments.prompt.includes('天琴项目')
      && mate.companionHints().filter(line => line === '天琴项目如何？').length === 1
      && !mate.companionHints().some(line => line.includes('https:')) && mate.state().messages.length === previous);
  await mate.tick();
  check('idle turns reuse the saved list for an hour', calls.filter(({ id }) => id.startsWith('newmate-hints:')).length === 1);
  now += 61 * 60000;
  holdHints = true;
  await mate.tick();
  const refreshSignal = hintRequest.signal;
  mate.chat('优先回复用户');
  await mate.tick();
  await new Promise(resolve => setImmediate(resolve));
  check('foreground chat cancels the idle generation and rejects its late result',
    refreshSignal.aborted && mate.companionHints().includes('天琴项目如何？') && !mate.companionHints().includes('过期结果甲'));
  const client = fs.readFileSync(new URL('../packages/newmark-core/client.js', import.meta.url), 'utf8');
  const greetingSource = client.slice(client.indexOf('const NEWMATE_GREETINGS'), client.indexOf('function NewMatePanel'));
  const greeting = new Function(greetingSource + 'return newMateGreeting;')();
  const at = (day, hour, minute, locale) => greeting(new Date(2026, 11, day, hour, minute), locale);
  check('the NewMate subtitle uses the date-based greeting independently of host hints',
    client.includes("h('span',{className:'nm-subtitle'},subtitle)")
      && client.includes('newMateGreeting(new Date(), language)')
      && !client.includes('hintIndex') && !client.includes('state.companionHints'));
  for (const locale of ['zh', 'en']) {
    const periodStarts = [5, 11, 14, 18];
    check(`the ${locale} greeting changes at local time-slot boundaries`,
      periodStarts.every(hour => at(10, hour - 1, 59, locale) !== at(10, hour, 0, locale))
        && at(10, 4, 59, locale) === at(10, 18, 0, locale)
        && at(10, 11, 0, locale) === at(10, 13, 59, locale));
    check(`the ${locale} greetings rotate daily across the year boundary`,
      periodStarts.every(hour => {
        const week = Array.from({ length: 7 }, (_, index) => at(27 + index, hour, 0, locale));
        return new Set(week).size === 7 && at(34, hour, 0, locale) === week[0];
      }) && at(31, 23, 59, locale) !== at(32, 0, 0, locale));
  }
  check('both languages expose their matching greeting', at(10, 5, 0, 'zh') === '早上好！'
    && at(10, 5, 0, 'en') === 'Good morning!');

  const requests = [], refreshes = [], measurements = [];
  const stream = async function* (request) {
    requests.push(request);
    const step = requests.length % 3;
    if (step) {
      yield { type: 'block-end', index: 0, block: { type: 'tool-call', id: `call-${step}`, name: 'fixture_file_read', arguments: '{}' } };
      yield { type: 'usage', usage: step === 1
        ? { inputTokens: 73000, outputTokens: 10, totalTokens: 73010 }
        : { inputTokens: 2000, outputTokens: 200, cacheReadTokens: 78000, totalTokens: 80200 } };
      yield { type: 'finish', reason: { kind: 'tool-calls' } };
    } else {
      yield { type: 'block-end', index: 0, block: { type: 'text', text: '完成' } };
      yield { type: 'finish', reason: { kind: 'stop' } };
    }
  };
  const llm = { resolveModelInfo: async (provider, id) => ({ provider, id, context: { contextWindow: 100000 } }), stream };
  const core = { model: () => ({ provider: 'fixture', model: 'fixture' }) };
  const api = createAgentApi({ root, services: () => ({ tools, core, llm }) });
  const send = api.tools().find(({ name }) => name === 'agent_api_send');
  const context = {
    prefix: 'stable prefix', privateTools,
    onContextBudget: value => measurements.push(value),
    onContextNearLimit: ({ tokens, windowTokens }) => {
      refreshes.push({ tokens, windowTokens, turns: requests.length });
      return { ok: true, messages: [{ role: 'user', content: [{ type: 'text', text: '已由记忆承接。' }] }] };
    },
  };
  const sendArgs = { prompt: 'keep this prefix', tools: { allow: ['fixture_file_read', 'newmate_ask'] } };
  const receipt = await withNewMateContext(context, async () => {
    const first = await send.execute(sendArgs);
    privateEnvelope = await send.execute({ ...sendArgs, tools: { allow: ['*'] } });
    return first;
  });
  check('private tool only appears in its claimed run, including against a nested wildcard', receipt.result.tool_names.includes('newmate_ask')
    && !privateEnvelope.result.tool_names.includes('newmate_ask') && !requests[3].system.includes('stable prefix'));
  check('provider usage, including cache hits, commits refresh at 80% of the selected model',
    refreshes.length === 1 && refreshes[0].turns === 2 && refreshes[0].windowTokens === 100000
      && refreshes[0].tokens >= 80200 && measurements[0].thresholdTokens === 80000);
  check('the unmodified prefix, tool declarations and message projections are reused within a loop',
    requests[0].system === requests[1].system && requests[0].sessionId === requests[1].sessionId
      && requests[0].tools === requests[1].tools && requests[0].messages[0] === requests[1].messages[0]
      && requests[2].messages[0] !== requests[1].messages[0]);
  let sweptBeforeFirstRequest = false;
  await runAgentLoop([{ role: 'user', content: [{ type: 'text', text: '开始' }] }], {
    state: { model: {}, systemPrompt: '记'.repeat(85), tools: [] },
    contextWindowTokens: 100,
    onContextNearLimit: ({ turns, tokens }) => {
      assert.equal(turns, 0);
      assert.ok(tokens >= 80);
      sweptBeforeFirstRequest = true;
      return { ok: true, systemPrompt: '短前缀' };
    },
    async *streamFn() {
      assert.ok(sweptBeforeFirstRequest);
      yield { type: 'done', message: { role: 'assistant', content: [], stopReason: 'stop' } };
    },
  });
  check('the first request accounts for the system prefix before provider usage exists', sweptBeforeFirstRequest);
  console.log(`PASS ${passed} NewMate runtime policy checks`);
} finally {
  mate.stop();
  fs.rmSync(root, { recursive: true, force: true });
}
