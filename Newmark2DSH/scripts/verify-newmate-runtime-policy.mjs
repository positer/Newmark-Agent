import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createAgentApi } from '../packages/newmark-core/components/agent-api/component.js';
import { runAgentLoop } from '../packages/newmark-core/components/agent-api/lib/loop.js';
import { createNewMate, newMateRunTools } from '../packages/newmark-core/components/newmate/component.js';
import { NEWMATE_SHELL_TOOL } from '../packages/newmark-core/components/newmate/lib/shell.js';
import { COMPANION_HINTS } from '../packages/newmark-core/components/newmate/lib/companion-hints.js';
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
const ptcScope = { session: { id: 'ptc-origin', header: { cwd: 'C:\\fixture-ptc-work' } } };
/**
 * The host's own native scope: what NewMate's runs borrow when the conversation presents PTC or
 * there is no conversation at all. It carries the shell and file tools the process layer does not
 * (~/.Newmark measured 2026-12-10: the process layer had no `pwsh` and no `read`).
 */
const hostScopeFixture = { session: { id: 'fixture-host', header: { cwd: 'C:\\fixture-host-work' } } };
/** A conversation whose own scope carries the host's shell tool: the fallback must stand down. */
const shellScope = { session: { id: 'shell-origin', header: { cwd: 'C:\\fixture-shell-work' } } };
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
        : scope === hostScopeFixture ? ['fixture_shell', 'fixture_file_read', 'newmate_todo_add']
          : scope === shellScope ? ['pwsh', 'read', 'newmate_todo_add']
          : [...general, 'agent_api_send', 'run_code', 'memory_lab_delete', 'newmate_todo_add'];
    return names.map(definition);
  },
};
const mate = createNewMate({
  root, now: () => now, tools, privateTools,
  agents: () => ({ get: id => id === 'fixture-origin' ? nativeScope : id === 'ptc-origin' ? ptcScope : id === 'shell-origin' ? shellScope : undefined }),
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

  /*
   * HOST REACH — the two cases the previous rule left with no host tool at all.
   *
   * A PTC conversation exposes only `run_code`, and a standalone chat has no conversation and so
   * reads the host composition; measured on a real DSH 0.2.3-alpha.4 host, a NewMate run in either
   * case was offered no `pwsh` and no `read` — the reported "NewMate has no shell tool". These
   * checks pin the fix: the run adopts NewMate's native host scope, its offer comes from that scope,
   * its calls resolve there, and it still never gets the PTC transport as a tool.
   */
  const hostRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'newmate-host-'));
  const hostMates = { get: id => id === 'ptc-origin' ? ptcScope : id === 'fixture-origin' ? nativeScope : id === 'shell-origin' ? shellScope : undefined };
  const hostMate = createNewMate({
    root: hostRoot, now: () => now, tools, privateTools,
    agents: () => hostMates,
    hostScope: async () => hostScopeFixture,
    hostScopeNow: () => hostScopeFixture,
  });
  const hostStart = sent.length;
  hostMate.chat('宿主工具任务');
  await hostMate.tick();
  const standalone = sent.slice(hostStart).at(-1);
  check('a standalone chat is offered the host scope general tools, shell included',
    standalone.call.arguments.tools.allow.includes('fixture_shell')
      && standalone.call.arguments.tools.allow.includes('fixture_file_read')
      && standalone.context.toolScope === hostScopeFixture
      && !standalone.call.arguments.tools.allow.includes('run_code'));
  check('the initialization payload reports the same host scope tools the run is offered',
    hostMate.memoryContext().generalTools.some(({ name }) => name === 'fixture_shell')
      && hostMate.memoryContext().generalTools.every(({ name }) => name !== 'fixture_inventory'));
  const ptcStart = sent.length;
  hostMate.chat('PTC 对话任务', { agent: ptcScope });
  await hostMate.tick();
  const ptcRun = sent.slice(ptcStart).at(-1);
  check('a PTC conversation run adopts the host scope instead of being offered nothing',
    ptcRun.call.arguments.tools.allow.includes('fixture_shell')
      && ptcRun.context.toolScope === hostScopeFixture
      && !ptcRun.call.arguments.tools.allow.includes('run_code')
      && ptcRun.call.arguments.prompt.includes('原对话工作区'));
  const nativeStart = sent.length;
  hostMate.chat('原生对话任务', { agent: nativeScope });
  await hostMate.tick();
  const nativeRun = sent.slice(nativeStart).at(-1);
  check('a native conversation keeps its own scope and its own tools',
    nativeRun.context.toolScope === nativeScope
      && nativeRun.call.arguments.tools.allow.includes('fixture_file_read')
      && !nativeRun.call.arguments.tools.allow.includes('fixture_shell')
      && !nativeRun.call.arguments.prompt.includes('原对话工作区'));

  /*
   * `newmate_shell` — the FALLBACK, offered only where the host has no shell of its own.
   * The user's rule (2026-12-10): it is the road back when the native DSH shell tool is
   * unavailable, not a second way to run commands.
   */
  check('a run with no host shell at all is offered the fallback shell',
    standalone.call.arguments.tools.allow.includes(NEWMATE_SHELL_TOOL));
  const shellStart = sent.length;
  await hostMate.chat('宿主 shell 任务', { agent: shellScope });
  await hostMate.tick();
  const shellRun = sent.slice(shellStart).at(-1);
  check('a conversation scope that carries pwsh keeps it and is not offered the fallback',
    shellRun.context.toolScope === shellScope
      && shellRun.call.arguments.tools.allow.includes('pwsh')
      && !shellRun.call.arguments.tools.allow.includes(NEWMATE_SHELL_TOOL));
  check('an autonomous check carries neither the host shell nor the fallback',
    !newMateRunTools({ automatic: true, general: ['pwsh'] }).includes(NEWMATE_SHELL_TOOL)
      && !newMateRunTools({ automatic: true, general: [] }).includes(NEWMATE_SHELL_TOOL));

  const expectedHints = [
    '早上好！',
    '早上好！今天想先处理什么？',
    '中午好！',
    '中午好！午休有益身心',
    '下午好！',
    '下午好！进度如何？',
    '晚上好！',
    '晚上好！今天过得好吗？',
  ];
  check('companion hints export the fixed 8-item list in exact order',
    JSON.stringify(COMPANION_HINTS) === JSON.stringify(expectedHints));
  const savedNow = now;
  const localAt = (hour, minute) => new Date(2026, 11, 8, hour, minute).getTime();
  const hintsAt = (hour, minute) => {
    now = localAt(hour, minute);
    return mate.companionHints();
  };
  check('companion hints pick the fixed pair for each time-of-day boundary',
    JSON.stringify(hintsAt(4, 59)) === JSON.stringify(['晚上好！', '晚上好！今天过得好吗？'])
      && JSON.stringify(hintsAt(5, 0)) === JSON.stringify(['早上好！', '早上好！今天想先处理什么？'])
      && JSON.stringify(hintsAt(10, 59)) === JSON.stringify(['早上好！', '早上好！今天想先处理什么？'])
      && JSON.stringify(hintsAt(11, 0)) === JSON.stringify(['中午好！', '中午好！午休有益身心'])
      && JSON.stringify(hintsAt(13, 59)) === JSON.stringify(['中午好！', '中午好！午休有益身心'])
      && JSON.stringify(hintsAt(14, 0)) === JSON.stringify(['下午好！', '下午好！进度如何？'])
      && JSON.stringify(hintsAt(17, 59)) === JSON.stringify(['下午好！', '下午好！进度如何？'])
      && JSON.stringify(hintsAt(18, 0)) === JSON.stringify(['晚上好！', '晚上好！今天过得好吗？'])
      && JSON.stringify(hintsAt(23, 59)) === JSON.stringify(['晚上好！', '晚上好！今天过得好吗？']));
  now = localAt(12, 30);
  createShortMemory(root, () => now).add({ content: '用户当前在推进天琴项目' });
  fs.mkdirSync(path.join(root, 'newMate'), { recursive: true });
  fs.writeFileSync(path.join(root, 'newMate', 'companion-hints.json'), JSON.stringify({ at: now, hints: ['旧缓存短句一', '旧缓存短句二'] }));
  await mate.configure({ companion: true, initiative: false, quietEnabled: false });
  const previous = mate.state().messages.length;
  ready = true;
  await mate.tick();
  await new Promise(resolve => setImmediate(resolve));
  now += 61 * 60000;
  await mate.tick();
  await new Promise(resolve => setImmediate(resolve));
  check('idle ticks do not invoke model hint generation and ignore legacy hint cache',
    !hintRequest
      && calls.filter(({ id }) => id.startsWith('newmate-hints:')).length === 0
      && JSON.stringify(mate.companionHints()) === JSON.stringify(['中午好！', '中午好！午休有益身心'])
      && mate.state().messages.length === previous);
  now = savedNow;
  const client = fs.readFileSync(new URL('../packages/newmark-core/client.js', import.meta.url), 'utf8');
  check('the top-bar renders one local-time greeting and ignores old hint lists',
    client.includes("h('span',{className:'nm-subtitle'},subtitle)")
      && client.includes('newMateGreeting(new Date(), locale)')
      && !client.includes('hintIndex') && !client.includes('state.companionHints')
      && expectedHints.filter((_, index) => index % 2 === 0).every(line => client.includes(line))
      && !client.includes('双击桌宠来聊聊') && !client.includes('今天顺利吗？') && !client.includes('想聊点什么？'));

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
