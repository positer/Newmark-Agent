import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createNewMate, UNIFIED_THREAD_ID } from '../packages/newmark-core/components/newmate/component.js';
import {
  MEMORY_SWEEP_TOOLS,
  MEMORY_SWEEP_OUTPUT_SCHEMA,
  activeEpochMessages,
  contextHistorySize,
  formatSweepTranscript,
  buildMemorySweepPrompt,
} from '../packages/newmark-core/components/newmate/lib/memory-sweep.js';
import { createShortMemory } from '../packages/newmark-core/components/memorylab/lib/short-memory.js';
import { coreMemoryDefinition } from '../packages/newmark-core/components/newmate/lib/core-memory.js';
import { createMemoryLab } from '../packages/newmark-core/components/memorylab/component.js';
import { runAgentLoop } from '../packages/newmark-core/components/agent-api/lib/loop.js';
import { newMateContext } from '../packages/newmark-core/lib/newmate-context.js';
import { hostTools } from './lib/host-call.mjs';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'newmate-sweep-refresh-'));
let time = Date.parse('2026-10-12T04:00:00Z');
let checks = 0;
const check = (name, ok, detail) => {
  assert.ok(ok, name + (detail ? ' :: ' + detail : ''));
  console.log(`ok ${++checks} - ${name}`);
};

// 1. Pure memory-sweep helper invariants
check(
  'memory sweep tool list covers all three tiers without deletion or side-effect tools',
  MEMORY_SWEEP_TOOLS.includes('shortMemory_add') &&
    MEMORY_SWEEP_TOOLS.includes('newmate_core_memory') &&
    MEMORY_SWEEP_TOOLS.includes('memory_lab_update') &&
    MEMORY_SWEEP_TOOLS.includes('memory_lab_reindex') &&
    !MEMORY_SWEEP_TOOLS.some((name) => /delete|computer_use|newmate_task/.test(name)),
);

{
  const state = {
    contextEpoch: { id: 2, at: 1000 },
    messages: [
      { id: 'm1', role: 'user', text: '旧时代消息', at: 500 },
      { id: 'm2', role: 'assistant', text: '旧时代回复', at: 999 },
      { id: 'm3', role: 'user', text: '新时代消息', at: 1000 },
      { id: 'm4', role: 'assistant', text: 'y'.repeat(48000) , at: 1200 },
    ],
  };
  const epochMsgs = activeEpochMessages(state);
  check('activeEpochMessages retains only messages at/after current contextEpoch', epochMsgs.length === 2 && epochMsgs[0].id === 'm3');
  const b = contextHistorySize(state);
  check('timeline character counts remain available for display', b.messages === 2 && b.chars === 48005);
}

{
  const transcript = formatSweepTranscript([
    { role: 'user', text: '第一条需要扫掠' },
    { role: 'assistant', text: '第一条回答' },
  ]);
  const prompt = buildMemorySweepPrompt({ transcript, reason: 'manual_refresh', source: 'user', localTime: '2026-10-12 12:00:00 +08:00' });
  check('sweep prompt instructs 3-tier memory sweep in chronological order', transcript.includes('[用户] 第一条需要扫掠') && prompt.includes('shortMemory_add') && prompt.includes('newmate_core_memory') && prompt.includes('memory_lab_'));
}

// 2. Manual refreshContext & near-limit auto-refresh across 3 memory tiers
{
  const liveRoot = path.join(root, 'live');
  fs.mkdirSync(liveRoot, { recursive: true });
  const lab = createMemoryLab({ root: liveRoot });
  const short = createShortMemory(liveRoot, () => time);
  let mateRef = null;
  const coreDef = coreMemoryDefinition({ services: { core: () => mateRef.coreMemory } });
  const calls = [];

  const mate = createNewMate({
    root: liveRoot,
    now: () => time,
    agents: () => null,
    onNotify: async () => {},
    trustedWorkspaceRoots: async () => [liveRoot],
    tools: hostTools(async (call) => {
      calls.push(call);
      const native = newMateContext();
      if (call.arguments?.output_schema?.properties?.shortUpdated) {
        await short.add({ content: '扫掠沉淀临时焦点：完成统一上下文重构' });
        await coreDef.execute({ action: 'write', section: 'preference', content: '核心行为准则：按时间连续回答并保留长期偏好' });
        await lab.tools().find((t) => t.name === 'memory_lab_update').execute({
          name: '统一历史档案',
          content: '用户取消分类历史并改用刷新按钮与全量三层扫掠。',
          tags: ['#架构'],
          reason: 'memory sweep test',
        });
        return {
          isError: false,
          value: {
            ok: true,
            result: {
              structured: {
                shortUpdated: true,
                coreUpdated: true,
                ragUpdated: true,
                summary: '三层记忆已完成扫掠更新并注入新上下文。',
              },
            },
          },
        };
      }
      if (call.arguments?.prompt?.includes('消息 #19')) native.onContextBudget({ tokens: 80100, thresholdTokens: 80000, windowTokens: 100000 });
      // Also verify mid-loop onContextNearLimit hook if triggered during runAgentLoop
      if (call.arguments?.prompt?.includes('触发单轮上限')) {
        const events = [];
        let loopTurn = 0;
        const loopRes = await runAgentLoop(
          [{ role: 'user', content: [{ type: 'text', text: '触发多轮上限扫掠' }] }],
          {
            state: {
              model: { provider: 'mock', model: 'm' },
              tools: [{ name: 'big_read', execute: async () => ({ content: [{ type: 'text', text: 'X'.repeat(260) }] }) }],
            },
            maxSteps: 4,
            contextNearLimitChars: 120,
            onContextNearLimit: native.onContextNearLimit,
            onEvent: (ev) => events.push(ev),
            streamFn: async function* () {
              loopTurn += 1;
              if (loopTurn === 1) {
                yield { type: 'done', message: { role: 'assistant', content: [{ type: 'tool-call', id: 'tc-1', name: 'big_read', arguments: {} }], stopReason: 'tool-calls' } };
              } else {
                yield { type: 'done', message: { role: 'assistant', content: [{ type: 'text', text: '基于刷新后上下文作答' }], stopReason: 'stop' } };
              }
            },
          },
          call.signal,
        );
        return {
          isError: false,
          value: {
            ok: true,
            result: {
              output: loopRes.messages.at(-1).content[0].text,
              events,
            },
          },
        };
      }
      return {
        isError: false,
        value: { ok: true, result: { output: '收到：' + (native?.prefix?.includes('统一时间线') ? 'unified' : 'ok') } },
      };
    }),
  });
  mateRef = mate;

  // The final foreground model turn reports usage greater than 80%.
  const preAt = time;
  const turnsToReachBudget = 20;
  for (let i = 0; i < turnsToReachBudget; i += 1) {
    mate.chat('消息 #' + i);
    await mate.tick();
    time += 1000;
  }
  const callsBeforeAuto = calls.length;
  time += 60 * 1000;
  await mate.tick(); // idle -> maybeAutoRefreshContext() triggers automatic memory sweep!
  const afterAuto = mate.state();
  check(
    'crossing 80% of the model window triggers automatic 3-tier memory sweep on idle tick',
    calls.length === callsBeforeAuto + 1 &&
      afterAuto.contextEpoch.id >= 2 &&
      afterAuto.contextEpoch.reason === 'context_near_limit' &&
      afterAuto.messages.length >= turnsToReachBudget * 2 &&
      afterAuto.messages.every((m) => m.threadId === UNIFIED_THREAD_ID),
  );
  const smLen = mate.memoryContext().shortMemory.length;
  const cmHas = JSON.stringify(mate.coreMemory.snapshot()).includes('按时间连续回答');
  const mlRes = await lab.tools().find((t) => t.name === 'memory_lab_query').execute({ query: '统一历史档案' });
  check(
    '3-tier memory sweep writes persist to shortMemory, coreMemory, and MemoryLab',
    smLen >= 1 && cmHas && (mlRes.matches?.length || 0) >= 1,
    JSON.stringify({ smLen, cmHas, cmSnap: mate.coreMemory.snapshot(), mlMatches: mlRes.matches?.length }),
  );

  // Trigger manual refresh after another chat turn
  mate.chat('下一段新上文');
  await mate.tick();
  const manual = await mate.refreshContext({ reason: 'manual_refresh', source: 'user' });
  check(
    'manual refresh advances epoch, preserves all history chronologically, and updates startupChecks',
    manual.ok === true &&
      manual.epoch.reason === 'manual_refresh' &&
      manual.epoch.source === 'user' &&
      Array.isArray(manual.startupChecks?.checks) &&
      mate.state().messages[0].at >= preAt &&
      mate.state().contextEpochs.length >= 2,
  );

  // Trigger mid-loop onContextNearLimit hook inside a chat run
  const epochsBeforeLoop = mate.state().contextEpochs.length;
  mate.chat('请触发单轮上限');
  await mate.tick();
  check(
    'approaching limit inside runAgentLoop invokes onContextNearLimit and advances context epoch mid-run',
    mate.state().contextEpochs.length === epochsBeforeLoop + 1 &&
      mate.state().contextEpoch.reason === 'loop_context_near_limit' &&
      mate.state().messages.at(-1).text === '基于刷新后上下文作答',
  );

  mate.stop();
}

fs.rmSync(root, { recursive: true, force: true });
console.log(`PASS ${checks} NewMate 3-tier memory sweep and context refresh checks`);
