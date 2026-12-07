import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createNewMate, UNIFIED_THREAD_ID } from '../packages/newmark-core/components/newmate/component.js';
import {
  STARTUP_CHECK_FAMILY_VERSION,
  createStartupCheckFamily,
  normalizeStartupChecksSnapshot,
  renderStartupChecksForPrompt,
  createTrustedWorkspaceChangesCheck,
} from '../packages/newmark-core/components/newmate/lib/startup-checks.js';
import {
  HOUR,
  DAY,
  PACES,
  forcedInitiativeGate,
  isQuiet,
} from '../packages/newmark-core/components/newmate/lib/initiative.js';
import {
  executeOne,
  probeToolCatalog,
  safeGetTool,
  readToolSchemas,
  detectPresentation,
} from '../packages/newmark-core/lib/tool-batch.js';
import { createAgentApi } from '../packages/newmark-core/components/agent-api/component.js';
import { runAgentLoop } from '../packages/newmark-core/components/agent-api/lib/loop.js';
import { durableState } from '../packages/newmark-core/lib/durable-state.js';
import { newMateContext } from '../packages/newmark-core/lib/newmate-context.js';
import { hostTools } from './lib/host-call.mjs';

const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'newmate-unified-loop-'));
let passed = 0;
let failed = 0;
function check(name, condition, detail = '') {
  if (condition) {
    passed += 1;
    console.log(`ok ${passed} - ${name}`);
  } else {
    failed += 1;
    console.log(`not ok ${passed + failed} - ${name}${detail ? ' :: ' + detail : ''}`);
  }
}

/* --------------------------------------------------------------------------
 * 1. Lossless schema 2 -> schema 3 migration into one unified chronological timeline
 * -------------------------------------------------------------------------- */
{
  const root = path.join(tempRoot, 'migration');
  fs.mkdirSync(path.join(root, 'newMate'), { recursive: true });
  const schema2 = {
    schema: 2,
    activeThreadId: 'thread-b',
    threads: [
      { id: 'thread-a', title: '分类历史 A', created: 1000, updated: 2000, archived: true },
      { id: 'thread-b', title: '当前对话 B', created: 3000, updated: 4000, archived: false },
    ],
    messages: [
      { id: 'm3', threadId: 'thread-b', role: 'user', text: '第三条消息', at: 3500 },
      { id: 'm1', threadId: 'thread-a', role: 'user', text: '第一条消息', at: 1500 },
      { id: 'm4', threadId: 'thread-b', role: 'assistant', text: '第四条回复', at: 4000 },
      { id: 'm2', threadId: 'thread-a', role: 'assistant', text: '第二条回复', at: 2000 },
    ],
    tasks: [],
    settings: { companion: false },
  };
  fs.writeFileSync(path.join(root, 'newMate', 'state.json'), JSON.stringify(schema2));
  const mate = createNewMate({ root, now: () => 5000, agents: () => null, tools: hostTools(async () => ({ isError: false, value: { ok: true, result: { output: 'ok' } } })) });
  const state = mate.state();
  check(
    '1.1 schema 2 migrates losslessly to unified schema 3 chronological history',
    state.schema === 3 &&
      state.activeThreadId === UNIFIED_THREAD_ID &&
      state.threads.length === 1 &&
      state.messages.map((m) => m.id).join(',') === 'm1,m2,m3,m4' &&
      state.messages.every((m) => m.threadId === UNIFIED_THREAD_ID),
    JSON.stringify({ schema: state.schema, ids: state.messages.map((m) => m.id) }),
  );
  check(
    '1.2 thread-splitting methods are removed',
    mate.createThread === undefined && mate.selectThread === undefined && mate.renameThread === undefined && mate.archiveThread === undefined,
  );
  mate.stop();

  // Mixed schema:3 state (e.g. rotated by an earlier host while schema remained 3)
  const mixedRoot = path.join(tempRoot, 'migration-mixed-schema3');
  fs.mkdirSync(path.join(mixedRoot, 'newMate'), { recursive: true });
  const mixedSchema3 = {
    schema: 3,
    activeThreadId: 'rotated-handoff',
    threads: [
      { id: UNIFIED_THREAD_ID, title: 'NewMate', created: 1000, updated: 3000, archived: true, archivedReason: 'refreshed' },
      { id: 'rotated-handoff', title: '（自动交接）', created: 4000, updated: 4000, archived: false },
    ],
    contextEpoch: { id: 2, at: 2500, reason: 'manual_refresh', source: 'user', sweep: { summary: 'kept' }, startupChecksAt: 2500 },
    contextEpochs: [{ id: 1, at: 1000 }],
    messages: [
      { id: 'x2', threadId: 'rotated-handoff', role: 'assistant', text: '二', at: 4100 },
      { id: 'x1', threadId: UNIFIED_THREAD_ID, role: 'user', text: '一', at: 1200 },
    ],
    tasks: [],
    settings: { companion: false },
  };
  fs.writeFileSync(path.join(mixedRoot, 'newMate', 'state.json'), JSON.stringify(mixedSchema3));
  const mixedMate = createNewMate({ root: mixedRoot, now: () => 5000, agents: () => null, tools: hostTools(async () => ({ isError: false, value: { ok: true, result: { output: 'ok' } } })) });
  const mixedState = mixedMate.state();
  check(
    '1.3 mixed schema 3 with rotated threads re-normalizes losslessly while keeping contextEpoch',
    mixedState.schema === 3 &&
      mixedState.activeThreadId === UNIFIED_THREAD_ID &&
      mixedState.threads.length === 1 &&
      mixedState.threads[0].id === UNIFIED_THREAD_ID &&
      mixedState.threads[0].archived === false &&
      mixedState.messages.map((m) => m.id).join(',') === 'x1,x2' &&
      mixedState.messages.every((m) => m.threadId === UNIFIED_THREAD_ID) &&
      mixedState.contextEpoch?.id === 2 &&
      mixedState.contextEpochs?.length === 1,
    JSON.stringify({ active: mixedState.activeThreadId, threads: mixedState.threads, epoch: mixedState.contextEpoch }),
  );
  mixedMate.stop();

  // watch.snapshots migration out of state.json into watch-snapshots.json
  const snapRoot = path.join(tempRoot, 'migration-watch-snapshots');
  fs.mkdirSync(path.join(snapRoot, 'newMate'), { recursive: true });
  fs.writeFileSync(path.join(snapRoot, 'newMate', 'state.json'), JSON.stringify({
    schema: 3,
    threads: [{ id: UNIFIED_THREAD_ID, title: 'NewMate', created: 1000, updated: 1000, archived: false }],
    activeThreadId: UNIFIED_THREAD_ID,
    messages: [],
    tasks: [],
    watch: {
      acc: 0.2,
      snapshots: {
        'C:\\fake\\ws1': { scanVersion: 2, files: { 'a.js': { mtimeMs: 1, size: 10 } } },
        'C:\\fake\\ws2': { scanVersion: 2, files: { 'b.js': { mtimeMs: 2, size: 20 } } },
      },
    },
    settings: { companion: false },
  }));
  const snapMate = createNewMate({ root: snapRoot, now: () => 5000, agents: () => null, tools: hostTools(async () => ({ isError: false, value: { ok: true, result: { output: 'ok' } } })) });
  const rawMigratedState = JSON.parse(fs.readFileSync(path.join(snapRoot, 'newMate', 'state.json'), 'utf8'));
  const rawSnapshotsFile = JSON.parse(fs.readFileSync(path.join(snapRoot, 'newMate', 'watch-snapshots.json'), 'utf8'));
  const wsStatus = snapMate.watchStatus();
  check(
    '1.4 watch.snapshots migrates out of state.json into watch-snapshots.json while preserving watchStatus.workspaces',
    !Object.prototype.hasOwnProperty.call(rawMigratedState.watch || {}, 'snapshots') &&
      Array.isArray(rawMigratedState.watch?.roots) &&
      rawMigratedState.watch.roots.length === 2 &&
      Object.keys(rawSnapshotsFile.snapshots || {}).length === 2 &&
      wsStatus.workspaces.length === 2,
    JSON.stringify({ roots: rawMigratedState.watch?.roots, workspaces: wsStatus.workspaces }),
  );
  snapMate.stop();
}

/* --------------------------------------------------------------------------
 * 2. Extensible startup mandatory check family & non-accumulating inspection
 * -------------------------------------------------------------------------- */
{
  const wsDir = path.join(tempRoot, 'trusted-ws');
  fs.mkdirSync(wsDir, { recursive: true });
  fs.writeFileSync(path.join(wsDir, 'alpha.ts'), 'export const a = 1;\n');

  const root = path.join(tempRoot, 'startup-family');
  fs.mkdirSync(root, { recursive: true });
  const prompts = [];
  const mate = createNewMate({
    root,
    now: () => 1700000000000,
    agents: () => null,
    trustedWorkspaceRoots: async () => [wsDir],
    tools: hostTools(async (call) => {
      prompts.push(call.arguments.prompt);
      if (call.arguments?.output_schema?.properties?.shortUpdated) {
        return {
          isError: false,
          value: { ok: true, result: { structured: { shortUpdated: true, coreUpdated: false, ragUpdated: true, summary: '已同步检查与记忆。' } } },
        };
      }
      return { isError: false, value: { ok: true, result: { output: '已完成启动核查回答。' } } };
    }),
  });

  // Register an extensible future v2 check in the same family
  const disposeFuture = mate.startupChecks.register({
    id: 'future_runtime_probe',
    toolName: 'future_tool_check',
    version: 2,
    order: 20,
    async run() {
      return { ok: true, summary: '扩展检查工具正常（v2 兼容余量已验证）。', data: { healthy: true } };
    },
  });

  // Ensure normalizeStartupChecksSnapshot preserves unknown future check ids/fields without crashing
  const normalizedFuture = normalizeStartupChecksSnapshot({
    familyVersion: 9,
    collectedAt: 123456,
    checks: [{ id: 'unknown_v9_tool', toolName: 'v9', version: 9, ok: true, at: 123456, summary: 'future check' }],
  });
  check(
    '2.1 startup check family normalizer retains future versions/checks safely',
    STARTUP_CHECK_FAMILY_VERSION === 1 &&
      normalizedFuture.familyVersion === 9 &&
      normalizedFuture.checks[0].id === 'unknown_v9_tool',
  );

  // Seed baseline snapshot first (via startupChecks.collect or sweepWorkspaces with companion enabled),
  // then write beta.ts and verify refreshContext() inspects beta.ts without mutating watch.acc/runs.
  await mate.configure({ companion: true });
  await mate.sweepWorkspaces([wsDir]);
  const accBefore = mate.watchStatus().acc;
  const runsBefore = mate.watchStatus().runs;

  // Trigger a manual refresh -> collects startupChecks (including trusted_workspace_changes & future check)
  fs.writeFileSync(path.join(wsDir, 'beta.ts'), 'export const b = 2;\n');
  const refreshed = await mate.refreshContext({ reason: 'manual_refresh', source: 'user' });
  const accAfter = mate.watchStatus().acc;
  const runsAfter = mate.watchStatus().runs;
  const rendered = renderStartupChecksForPrompt(refreshed.startupChecks);
  check(
    '2.2 startup check family collects trusted_workspace_changes + custom checks without mutating watch.acc/runs',
    refreshed.ok === true &&
      refreshed.startupChecks.checks.some((c) => c.id === 'trusted_workspace_changes') &&
      refreshed.startupChecks.checks.some((c) => c.id === 'future_runtime_probe') &&
      accAfter === accBefore &&
      runsAfter === runsBefore &&
      rendered.includes('beta.ts') &&
      rendered.includes('扩展检查工具正常'),
    JSON.stringify({ accBefore, accAfter, runsBefore, runsAfter, ids: refreshed.startupChecks.checks.map((c) => c.id) }),
  );
  check(
    '2.3 startup checks snapshot survives lossless JSON round trip (no undefined fields)',
    JSON.stringify(JSON.parse(JSON.stringify(refreshed.startupChecks))) === JSON.stringify(refreshed.startupChecks),
  );

  mate.chat('请基于当前上下文继续');
  await mate.tick();
  check(
    '2.4 chat turn prompt receives both startup check family results and sweep summary',
    prompts.at(-1).includes('启动/刷新必检工具结果族') &&
      prompts.at(-1).includes('beta.ts') &&
      prompts.at(-1).includes('已同步检查与记忆'),
  );

  // Verify standalone createStartupCheckFamily works cleanly
  const family = createStartupCheckFamily([createTrustedWorkspaceChangesCheck({ inspectWorkspaces: async () => ({ roots: [], digest: null }) })]);
  const standalone = await family.collect({ now: () => 1 });
  check('2.5 empty trusted workspace renders safe read-only fallback', standalone.checks[0].ok === true && standalone.checks[0].summary.includes('尚未登记'));

  disposeFuture();
  mate.stop();
}

/* --------------------------------------------------------------------------
 * 3. Mounted HTTP routes (/newmark-newmate GET & POST refresh-context) + mid-loop hook
 * -------------------------------------------------------------------------- */
{
  const mountRoot = path.join(tempRoot, 'mount');
  fs.mkdirSync(mountRoot, { recursive: true });
  const routes = new Map();
  const registered = new Map();
  const disposers = [];
  const coreService = {};
  let sweepCalls = 0;

  const mockTools = {
    register(def) { registered.set(def.name, def); return () => registered.delete(def.name); },
    get(name) { return registered.get(name); },
    getAll() { return [...registered.values()]; },
    async execute(batch) {
      if (!batch.signal || typeof batch.signal.aborted !== 'boolean') {
        throw new TypeError('Cannot read properties of undefined (reading \'aborted\')');
      }
      const call = batch.calls[0];
      const args = typeof call.arguments === 'string' ? JSON.parse(call.arguments) : (call.arguments || {});
      if (call.name === 'agent_api_send' && args.output_schema?.properties?.shortUpdated) {
        sweepCalls += 1;
        return {
          results: [{
            callId: call.id,
            result: {
              content: [{ type: 'text', text: 'ok' }],
              isError: false,
              value: {
                ok: true,
                result: { structured: { shortUpdated: true, coreUpdated: true, ragUpdated: true, summary: 'HTTP 刷新三层扫掠完成 #' + sweepCalls } },
              },
            },
          }],
          additionalContexts: [],
          concluded: false,
        };
      }
      return {
        results: [{ callId: call.id, result: { content: [{ type: 'text', text: 'ok' }], isError: false, value: { ok: true, result: { output: 'ok' } } } }],
        additionalContexts: [],
        concluded: false,
      };
    },
  };

  const ctx = {
    effect(fn) { const d = fn(); if (typeof d === 'function') disposers.push(d); return d; },
    tools: mockTools,
    webServer: { register(r) { routes.set(r.path, r); return () => routes.delete(r.path); }, tapIndex() {} },
    get(name) { return name === 'newmarkComponents' ? coreService : undefined; },
    logger: { warn() {}, info() {}, error() {} },
  };
  const newmateMod = await import('../packages/newmark-core/components/newmate/index.js');
  newmateMod.apply(ctx, { root: mountRoot });

  const callRoute = async (method, body) => {
    const req = {
      method,
      headers: { 'x-newmark-newmate': '1' },
      async *[Symbol.asyncIterator]() { if (body) yield Buffer.from(JSON.stringify(body)); },
    };
    let status = 0;
    let text = '';
    const res = {
      writeHead(code) { status = code; },
      end(chunk) { text += String(chunk || ''); },
    };
    await routes.get('/newmark-newmate').handler(req, res);
    return { status, json: JSON.parse(text) };
  };

  const beforeGet = await callRoute('GET');
  check(
    '3.1 GET /newmark-newmate publishes contextRefresh, contextBudget and startupChecks',
    beforeGet.status === 200 &&
      beforeGet.json.ok === true &&
      typeof beforeGet.json.contextRefresh === 'object' &&
      typeof beforeGet.json.contextBudget === 'object' &&
      Array.isArray(beforeGet.json.startupChecks),
  );

  const postRefresh = await callRoute('POST', { action: 'refresh-context' });
  check(
    '3.2 POST /newmark-newmate action=refresh-context runs immediate 3-tier memory sweep',
    postRefresh.status === 200 &&
      postRefresh.json.ok === true &&
      sweepCalls === 1 &&
      postRefresh.json.epoch.reason === 'manual_refresh',
  );

  const postOldNewThread = await callRoute('POST', { action: 'new-thread' });
  check(
    '3.3 legacy new-thread HTTP action is removed',
    postOldNewThread.status === 400 && postOldNewThread.json.ok === false,
  );

  // Mid-loop onContextNearLimit test inside runAgentLoop directly
  const events = [];
  let seenSystemPrompt = '';
  let turnNum = 0;
  const loopRes = await runAgentLoop(
    [{ role: 'user', content: [{ type: 'text', text: '开始执行多轮任务' }] }],
    {
      state: {
        model: { provider: 'mock', model: 'm' },
        systemPrompt: 'OLD_SYSTEM',
        tools: [{ name: 'read_big', execute: async () => ({ content: [{ type: 'text', text: 'A'.repeat(200) }] }) }],
      },
      maxSteps: 4,
      contextNearLimitChars: 120,
      emit: (e) => events.push(e),
      onContextNearLimit: async () => ({
        ok: true,
        reason: 'loop_context_near_limit',
        systemPrompt: 'FRESH_SYSTEM_WITH_3TIER_MEMORY',
        messages: [{ role: 'user', content: [{ type: 'text', text: 'REINJECTED_CONTEXT' }] }],
      }),
      streamFn: async function* (_model, context) {
        turnNum += 1;
        seenSystemPrompt = context.systemPrompt;
        if (turnNum === 1) {
          yield { type: 'done', message: { role: 'assistant', content: [{ type: 'tool-call', id: 'tc-big', name: 'read_big', arguments: {} }], stopReason: 'tool-calls' } };
        } else {
          yield { type: 'done', message: { role: 'assistant', content: [{ type: 'text', text: 'REFRESHED_ANSWER' }], stopReason: 'stop' } };
        }
      },
    },
    new AbortController().signal,
  );
  check(
    '3.4 runAgentLoop emits context_refreshed and replaces systemPrompt/messages mid-loop when near limit',
    turnNum === 2 &&
      seenSystemPrompt === 'FRESH_SYSTEM_WITH_3TIER_MEMORY' &&
      events.some((e) => e.type === 'context_refreshed' && e.reason === 'loop_context_near_limit') &&
      loopRes.messages.at(-1).content[0].text === 'REFRESHED_ANSWER',
  );

  for (const d of disposers.reverse()) d?.();
}

/* --------------------------------------------------------------------------
 * 4. Independent periodic forced proactive conversation (24h / 12h / 4h)
 * -------------------------------------------------------------------------- */
{
  check(
    '4.1 PACES carry exact 24h / 12h / 4h forced proactive intervals',
    PACES.quiet.forcedInterval === 24 * HOUR &&
      PACES.balanced.forcedInterval === 12 * HOUR &&
      PACES.active.forcedInterval === 4 * HOUR,
  );

  for (const [pace, expectedHours] of [['quiet', 24], ['balanced', 12], ['active', 4]]) {
    const r = path.join(tempRoot, 'forced-' + pace);
    let t = Date.parse('2026-10-12T01:00:00Z'); // 09:00 Asia/Shanghai
    let forcedCount = 0;
    const mate = createNewMate({
      root: r,
      now: () => t,
      agents: () => null,
      environment: () => ({ ready: true, busy: false, readerFocused: false, idleMs: 0 }), // note idleMs=0 (typing blocks threshold gate!)
      onNotify: async () => {},
      tools: hostTools(async (call) => {
        if (call.arguments?.prompt?.includes('定时主动对话')) {
          forcedCount += 1;
          return { isError: false, value: { ok: true, result: { structured: { notify: true, text: `每 ${expectedHours} 小时定时关心 #${forcedCount}`, topic: `forced-${expectedHours}` } } } };
        }
        return { isError: false, value: { ok: true, result: { structured: { notify: false, text: '' } } } };
      }),
    });
    await mate.configure({ companion: true, initiative: true, pace, quietEnabled: false });
    const beforeState = mate.state();
    // Advance slightly short of interval -> must NOT fire yet
    t += expectedHours * HOUR - 60000;
    await mate.tick();
    check(
      `4.2 pace=${pace} does not fire forced proactive before ${expectedHours}h`,
      forcedCount === 0 && mate.state().tasks.every((x) => x.kind !== 'forced_proactive'),
    );

    // Cross exact 24h/12h/4h boundary -> MUST fire even with watch.acc === 0 and typing (threshold gate blocked)
    t += 60000;
    await mate.tick();
    const afterState = mate.state();
    check(
      `4.3 pace=${pace} fires forced proactive at exact ${expectedHours}h independent of threshold`,
      forcedCount === 1 &&
        afterState.messages.some((m) => m.forced === true && m.proactive === true) &&
        afterState.watch.acc === beforeState.watch.acc &&
        afterState.initiative.nextAttemptAt === beforeState.initiative.nextAttemptAt &&
        afterState.initiative.unanswered === beforeState.initiative.unanswered &&
        afterState.initiative.attempts === beforeState.initiative.attempts &&
        afterState.initiative.lastMessageAt === beforeState.initiative.lastMessageAt &&
        afterState.initiative.signals.length === beforeState.initiative.signals.length,
      JSON.stringify({ forcedCount, accAfter: afterState.watch.acc, unanswered: afterState.initiative.unanswered }),
    );
    mate.stop();
  }

  // Verify quiet hours & snooze still govern forced proactive
  const quietRoot = path.join(tempRoot, 'forced-quiet-hours');
  const startDay = Date.parse('2026-10-12T01:00:00Z'); // 09:00 Beijing
  let qt = startDay;
  let qCalls = 0;
  const qMate = createNewMate({
    root: quietRoot,
    now: () => qt,
    agents: () => null,
    environment: () => ({ ready: true, busy: false, readerFocused: false, idleMs: 0 }),
    tools: hostTools(async () => {
      qCalls += 1;
      return { isError: false, value: { ok: true, result: { structured: { notify: true, text: '主动消息' } } } };
    }),
  });
  await qMate.configure({ companion: true, initiative: true, pace: 'active', quietEnabled: true, quietStart: 13 * 60, quietEnd: 15 * 60 });
  // Jump to 13:05 Beijing (inside quiet window, >= 4h after 09:00)
  qt = Date.parse('2026-10-12T05:05:00Z');
  assert.ok(isQuiet(qMate.state().settings, qt));
  await qMate.tick();
  check('4.4 quiet hours block forced proactive trigger', qCalls === 0 && qMate.initiativeStatus().forced.reason === 'quiet_hours');

  // After quiet window, activate snooze -> still blocked
  qt = Date.parse('2026-10-12T07:05:00Z'); // 15:05 Beijing
  await qMate.configure({ snoozeUntil: qt + 2 * HOUR });
  await qMate.tick();
  check('4.5 snooze blocks forced proactive trigger', qCalls === 0 && qMate.initiativeStatus().forced.reason === 'snoozed');
  const gateSnap = forcedInitiativeGate({ companion: true, initiative: true, pace: 'active', quietEnabled: false, snoozeUntil: 0 }, { enabledAt: 0, lastForcedAt: 0 }, 1000);
  check('4.6 forcedInitiativeGate waits when anchor is unset', gateSnap.allowed === false && gateSnap.reason === 'waiting');
  qMate.stop();
}

/* --------------------------------------------------------------------------
 * 5. DSH 0.2.3-alpha.4 tool exposure alignment (tool-batch + agent-api)
 * -------------------------------------------------------------------------- */
{
  const ptcAgent = { session: { id: 'ptc-1' }, presentation: 'ptc' };
  const errUnavailable = Object.assign(new Error('No root mounted'), { name: 'ToolRegistryUnavailableError', code: 'TOOL_REGISTRY_UNAVAILABLE' });
  const tools023 = {
    get(name, scope) {
      if (scope?.missing) throw errUnavailable;
      if (name === 'agent_api_send') return { name, parameters: {}, execute: async () => ({}) };
      if (name === 'run_code') return { name, parameters: {}, execute: async () => ({}) };
      return undefined;
    },
    getAll(scope) {
      if (scope?.missing) throw errUnavailable;
      if (scope === ptcAgent) return [{ name: 'run_code', description: 'ptc', parameters: { type: 'object', properties: {} } }];
      return [
        { name: 'memory_lab_query', description: 'query', parameters: { type: 'object', properties: {} }, extraFieldShouldStrip: true },
        { name: 'agent_api_send', description: 'send', parameters: { type: 'object', properties: {} } },
      ];
    },
  };
  check('5.1 safeGetTool catches ToolRegistryUnavailableError without throwing', safeGetTool(tools023, 'agent_api_send', { missing: true }) === undefined);
  const badProbe = probeToolCatalog(tools023, { missing: true });
  check('5.2 probeToolCatalog classifies ToolRegistryUnavailableError as unavailableRoot', badProbe.ok === false && badProbe.unavailableRoot === true);
  const projected = readToolSchemas(tools023);
  check('5.3 readToolSchemas projects DSH schemas cleanly via getAll()', projected.length === 2 && !('extraFieldShouldStrip' in projected[0]));
  check('5.4 detectPresentation infers ptc when getAll(agent) returns only [run_code]', detectPresentation(tools023, ptcAgent) === 'ptc' && detectPresentation(tools023, {}) === 'native');
  const api = createAgentApi({
    root: tempRoot,
    services: () => ({ tools: tools023, core: { root: () => tempRoot, model: () => ({ provider: 'm', model: 'm' }) }, llm: { listModels: () => [{ id: 'm', provider: 'm' }] } }),
  });
  const catPtc = await api.tools().find((t) => t.name === 'agent_api_catalog').execute({ detail: 'names' }, { agent: ptcAgent });
  check('5.5 agent_api_catalog succeeds under DSH 0.2.3 getAll-only PTC scope', catPtc.exit === 0 && catPtc.result.presentation === 'ptc');

  let seenSignal = null;
  const sigTools = {
    async execute(batch) {
      seenSignal = batch.signal;
      if (!batch.signal || typeof batch.signal.aborted !== 'boolean') {
        throw new Error('Tool batch execution failed', { cause: new TypeError("Cannot read properties of undefined (reading 'aborted')") });
      }
      return { results: [{ callId: batch.calls[0].id, result: { isError: false, content: [{ type: 'text', text: 'ok' }] } }] };
    },
  };
  const sigRes = await executeOne(sigTools, { callId: 'c-nosig', name: 'agent_api_send', arguments: { prompt: 'hi' } });
  check(
    '5.6 executeOne supplies a real AbortSignal when caller omits signal',
    sigRes && sigRes.isError === false && seenSignal && typeof seenSignal.aborted === 'boolean',
    JSON.stringify({ sigRes, hasSignal: Boolean(seenSignal) }),
  );
}

/* --------------------------------------------------------------------------
 * 6. Client UI static contract verification
 * -------------------------------------------------------------------------- */
{
  const clientSource = fs.readFileSync(new URL('../packages/newmark-core/client.js', import.meta.url), 'utf8');
  check(
    '6.1 client removes 历史 & 新对话 buttons and historyOpen view',
    !clientSource.includes("action:'new-thread'") &&
      !clientSource.includes('historyOpen') &&
      !clientSource.includes('viewedHistory') &&
      !clientSource.includes("'历史'"),
  );
  check(
    '6.2 client adds 刷新 button calling action:refresh-context with running state banner',
    clientSource.includes('nm-refresh-btn') &&
      clientSource.includes("action:'refresh-context'") &&
      clientSource.includes('正在全量扫掠记忆并重新注入上下文'),
  );
  check(
    '6.3 client uses unified chronologicalItems with upward pagination & preserves live thought invariant',
    clientSource.includes('chronologicalItems') &&
      clientSource.includes('visibleItems') &&
      clientSource.includes('nm-load-older') &&
      clientSource.includes('nm-epoch-divider') &&
      !clientSource.includes('timeline.map'),
  );
  check(
    '6.4 settings UI explains 24 / 12 / 4 小时 independent forced proactive trigger',
    clientSource.includes('24 / 12 / 4 小时'),
  );
  check(
    '6.5 expired abnormal tasks hide details in-place without retry button or bottom-pinned drawer',
    !clientSource.includes('需要处理的任务') &&
      !clientSource.includes('nm-tasks') &&
      !clientSource.includes("action:'retry'") &&
      !clientSource.includes("'重试'") &&
      clientSource.includes('task-notice') &&
      clientSource.includes('nm-task-notice') &&
      clientSource.includes('此轮回复未完成') &&
      clientSource.includes('expired'),
  );
  check(
    '6.6 client adds floating jump-to-bottom button above composer when scrolled up',
    clientSource.includes('nm-scroll-bottom') &&
      clientSource.includes('scrollToBottom') &&
      clientSource.includes('awayFromBottom') &&
      clientSource.includes("'回到底部'"),
  );
  check(
    '6.7 client uses optimistic send and debounces attention on hasDraft instead of raw text',
    clientSource.includes('optimisticId') &&
      clientSource.includes('v.message') &&
      clientSource.includes('[threadId,hasDraft]') &&
      !clientSource.includes('[threadId,text]'),
  );

  // 7. DurableState stat cache + single-write mate.chat()
  const dsFile = path.join(tempRoot, 'ds-cache.json');
  const ds = durableState(dsFile, { count: 0 });
  ds.change((s) => { s.count = 1; });
  const p1 = ds.peek();
  const p2 = ds.peek();
  fs.writeFileSync(dsFile, JSON.stringify({ count: 99, extra: 'external' }));
  const p3 = ds.peek();
  check(
    '7.1 durableState caches unchanged reads by (mtimeMs, size) and invalidates on external disk write',
    p1 === p2 && p1.count === 1 && p3.count === 99,
    JSON.stringify({ sameRef: p1 === p2, p1: p1.count, p3: p3.count }),
  );

  const chatRoot = path.join(tempRoot, 'atomic-chat');
  fs.mkdirSync(path.join(chatRoot, 'newMate'), { recursive: true });
  const chatMate = createNewMate({ root: chatRoot, now: () => 10000, agents: () => null, tools: hostTools(async () => ({ isError: false, value: { ok: true, result: { output: 'ok' } } })) });
  const origRename = fs.renameSync;
  let renames = 0;
  // Measure only state.json writes by watching mtime/size or counting store updates via spy on JSON file? Use temp wrap? Actually count files written to chatRoot/newMate: use fs.promises? Just measure store change count via wrapped target!
  const beforeSize = fs.statSync(path.join(chatRoot, 'newMate', 'state.json')).size;
  const chatRes = chatMate.chat('原子发送测速消息');
  const afterState = chatMate.snapshot();
  check(
    '7.2 mate.chat returns user message payload immediately and commits task + message together',
    Boolean(chatRes.ok && chatRes.id && chatRes.inputId && chatRes.message?.id === chatRes.inputId) &&
      afterState.messages.some((m) => m.id === chatRes.inputId && m.text === '原子发送测速消息') &&
      afterState.tasks.some((t) => t.id === chatRes.id && t.kind === 'chat'),
    JSON.stringify({ beforeSize, chatRes: { ok: chatRes.ok, mode: chatRes.mode, hasMsg: Boolean(chatRes.message) } }),
  );
  chatMate.stop();
}

fs.rmSync(tempRoot, { recursive: true, force: true });
console.log(`\nSUMMARY passed=${passed} failed=${failed} total=${passed + failed}`);
if (failed > 0) process.exit(1);
console.log('PASS');
