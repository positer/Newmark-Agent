import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createNewMate } from '../packages/newmark-core/components/newmate/component.js';
import {
  formatSweepTranscript,
  formatLoopMessagesForSweep,
  extractContextAnchors,
  MEMORY_SWEEP_OUTPUT_SCHEMA,
} from '../packages/newmark-core/components/newmate/lib/memory-sweep.js';
import { createMemoryContext, retrieveLongTermMemory } from '../packages/newmark-core/components/newmate/lib/memory-context.js';
import { coreMemoryDefinition } from '../packages/newmark-core/components/newmate/lib/core-memory.js';
import { createShortMemory } from '../packages/newmark-core/components/memorylab/lib/short-memory.js';
import { createMemoryLab } from '../packages/newmark-core/components/memorylab/component.js';
import { runAgentLoop } from '../packages/newmark-core/components/agent-api/lib/loop.js';
import { newMateContext } from '../packages/newmark-core/lib/newmate-context.js';
import { hostTools } from './lib/host-call.mjs';

const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'verify-recall-gate-'));
let passed = 0;
let failed = 0;
function check(name, ok, detail = '') {
  if (ok) {
    passed += 1;
    console.log(`ok ${passed} - ${name}`);
  } else {
    failed += 1;
    console.log(`not ok ${passed + failed} - ${name}${detail ? ' :: ' + detail : ''}`);
  }
}

/* 1. Schema compatibility & Head+Mid+Tail sweep transcript */
check(
  '1. MEMORY_SWEEP_OUTPUT_SCHEMA keeps original required fields while adding openItems/keyFacts/ragHints',
  JSON.stringify(MEMORY_SWEEP_OUTPUT_SCHEMA.required) === '["shortUpdated","coreUpdated","ragUpdated","summary"]' &&
    Boolean(MEMORY_SWEEP_OUTPUT_SCHEMA.properties.openItems) &&
    Boolean(MEMORY_SWEEP_OUTPUT_SCHEMA.properties.keyFacts) &&
    Boolean(MEMORY_SWEEP_OUTPUT_SCHEMA.properties.ragHints),
);

{
  const filler = '排查微服务登录态链路与连接池日志，确认健康检查返回值与监控指标变化情况。'.repeat(30);
  const planted = [
    { turn: 0, token: '端口 6380' },
    { turn: 1, token: 'config/prod-oauth.yaml' },
    { turn: 2, token: '禁止改写主表结构' },
    { turn: 22, token: 'ERR_TOKEN_DRIFT' },
    { turn: 58, token: '先跑压测脚本再切流量' },
  ];
  const msgs = Array.from({ length: 60 }, (_, i) => {
    const t = planted.find((p) => p.turn === i)?.token;
    return { role: i % 2 ? 'assistant' : 'user', text: `第 ${i} 轮：${t ? `[锚点 ${t}] ` : ''}${filler}` };
  });
  const transcript = formatSweepTranscript(msgs);
  check(
    '2. overflowing sweep transcript preserves early head, high-signal mid, and newest tail turns within cap',
    transcript.length <= 48000 && planted.every((p) => transcript.includes(p.token)),
    `chars=${transcript.length}`,
  );
  const anchors = extractContextAnchors(msgs);
  check(
    '3. extractContextAnchors extracts paths, error codes, ports, and constraint phrases deterministically',
    ['config/prod-oauth.yaml', 'ERR_TOKEN_DRIFT', '6380', '禁止改写主表结构'].every((k) =>
      anchors.some((a) => a.includes(k)),
    ),
    JSON.stringify(anchors),
  );
}

/* 2. Loop message formatter preserves tool-call args & toolResult bodies */
{
  const formatted = formatLoopMessagesForSweep([
    { role: 'user', content: [{ type: 'text', text: 'check jwt' }] },
    { role: 'assistant', content: [{ type: 'tool-call', id: 'c1', name: 'read_file', arguments: { path: 'src/auth/jwt-handler.ts' } }] },
    { role: 'toolResult', toolCallId: 'c1', toolName: 'read_file', isError: true, content: [{ type: 'text', text: 'ERR_INVALID_AUDIENCE' }] },
  ]);
  check(
    '4. formatLoopMessagesForSweep retains tool-call arguments and toolResult errors',
    formatted.some((m) => m.text.includes('src/auth/jwt-handler.ts')) &&
      formatted.some((m) => m.text.includes('ERR_INVALID_AUDIENCE')),
  );
}

/* 3. Multi-topic RAG w/ distractors & bloated single-slug doc */
{
  const root = path.join(tempRoot, 'rag');
  fs.mkdirSync(root, { recursive: true });
  const lab = createMemoryLab({ root });
  const up = lab.tools().find((t) => t.name === 'memory_lab_update');
  const q = lab.tools().find((t) => t.name === 'memory_lab_query');
  await up.execute({
    name: 'Redis 6380 迁移方案',
    tags: ['#缓存'],
    content: Array.from({ length: 4 }, (_, k) =>
      `## 第 ${k + 1} 节 Redis 6380 迁移\n我们这个方案需要整理确认 SENTINEL_QUORUM=2。\n${'冗长背景说明。'.repeat(160)}`
    ).join('\n'),
    reason: 'gate',
  });
  await up.execute({ name: 'TiSe2 4.2K STM 偏压参数', tags: ['#实验'], content: '采用偏压 BI_125mV_LOCKIN 进行观测。', reason: 'gate' });
  await up.execute({ name: '周报截止与同步对象', tags: ['#日程'], content: '每周五 17:00 前发给 WEEKLY_SYNC_LIU。', reason: 'gate' });
  for (let i = 0; i < 12; i += 1) {
    await up.execute({
      name: `对话杂项 ${i}`,
      tags: ['#杂谈'],
      content: '我们今天先整理一下这个方案的问题，顺便确认一下细节。'.repeat(10),
      reason: 'distractor',
    });
  }
  let ragCalls = 0;
  const tools = hostTools(async (call) => {
    ragCalls += 1;
    return { isError: false, value: await q.execute(call.arguments) };
  });
  const multiOut = await retrieveLongTermMemory(tools, { id: 'm1', prompt: '帮我把刚才的 Redis 6380 迁移和 TiSe2 偏压参数整理一下，顺便确认周报截止时间' }, new AbortController().signal);
  check(
    '5. multi-topic RAG with distractors & verbose doc recalls all 3 target topics',
    multiOut.includes('SENTINEL_QUORUM=2') && multiOut.includes('BI_125mV_LOCKIN') && multiOut.includes('WEEKLY_SYNC_LIU'),
    multiOut.slice(0, 300),
  );
  const callsBeforeUnrelated = ragCalls;
  const unrelatedOut = await retrieveLongTermMemory(tools, { id: 'm2', prompt: '今天中午去哪里吃牛肉拉面' }, new AbortController().signal, {
    epoch: { sweep: { ragHints: ['Redis 6380'], anchors: ['BI_125mV_LOCKIN'] } },
    shortMemory: [{ expired: false, content: 'TiSe2 4.2K STM 偏压参数' }],
  });
  check(
    '6. unrelated non-referential query makes 1 RAG call and injects zero false positives',
    ragCalls === callsBeforeUnrelated + 1 && unrelatedOut === '',
  );
}

/* 4. Active-first Tier-1 shortMemory protection under overflow */
{
  const root = path.join(tempRoot, 'short');
  fs.mkdirSync(root, { recursive: true });
  const now = Date.parse('2026-12-08T01:00:00Z');
  const short = createShortMemory(root, () => now);
  const activeTokens = [];
  for (let i = 1; i <= 10; i += 1) {
    const tok = `KEEP_ACTIVE_${i}`;
    activeTokens.push(tok);
    short.add({ content: `${tok} ` + 'A'.repeat(1100), expires_at: new Date(now + 7 * 86400000).toISOString() });
  }
  for (let i = 1; i <= 14; i += 1) {
    short.add({ content: `OLD_EXPIRED_${i} ` + 'E'.repeat(3000), expires_at: new Date(now - 1000).toISOString() });
  }
  const reader = createMemoryContext(root, () => now, { toolSchemas: () => ({ schemas: [], names: [] }) });
  const snap = reader();
  check(
    '7. buildShortMemory protects 100% of active unexpired rows ahead of expired overflow',
    activeTokens.every((tok) => snap.prefix.includes(tok)),
  );
}

/* 5. End-to-end Anaphoric recall + Terse Anchor Resilience + Mid-Loop RAG re-injection */
{
  const root = path.join(tempRoot, 'e2e');
  fs.mkdirSync(root, { recursive: true });
  let now = Date.parse('2026-12-08T01:00:00Z');
  const lab = createMemoryLab({ root });
  const ragTool = lab.tools().find((t) => t.name === 'memory_lab_query');
  await lab.tools().find((t) => t.name === 'memory_lab_update').execute({
    name: 'OAuth 网关灰度迁移方案',
    tags: ['#鉴权'],
    content: '必须保留 JWT_ISSUER_V2，并在 ERR_TOKEN_DRIFT 时校对 NTP。',
    reason: 'gate-e2e',
  });
  let mateRef = null;
  const requests = [];
  const tools = {
    getAll: () => [ragTool],
    ...hostTools(async (call) => {
      if (call.name === ragTool.name) return { isError: false, value: await ragTool.execute(call.arguments) };
      if (call.arguments?.output_schema?.properties?.shortUpdated) {
        return {
          isError: false,
          value: {
            ok: true,
            result: {
              structured: {
                shortUpdated: false,
                coreUpdated: false,
                ragUpdated: false,
                summary: '已整理。',
                ragHints: ['OAuth 网关灰度迁移方案 JWT_ISSUER_V2'],
              },
            },
          },
        };
      }
      const native = newMateContext();
      if (call.arguments?.prompt?.includes('进入单轮限流循环')) {
        let step = 0;
        const loopRes = await runAgentLoop(
          [{ role: 'user', content: [{ type: 'text', text: '排查 OAuth 网关 JWT_ISSUER_V2 问题' }] }],
          {
            state: {
              model: { provider: 'mock', model: 'm' },
              tools: [{ name: 'inspect', execute: async () => ({ content: [{ type: 'text', text: 'ERR_TOKEN_DRIFT_LOOP\n' + 'z'.repeat(240) }] }) }],
            },
            maxSteps: 4,
            contextNearLimitChars: 120,
            onContextNearLimit: native.onContextNearLimit,
            streamFn: async function* (_m, ctx) {
              step += 1;
              if (step === 1) {
                yield { type: 'done', message: { role: 'assistant', content: [{ type: 'tool-call', id: 'l1', name: 'inspect', arguments: { file: 'src/oauth/verify.ts' } }], stopReason: 'tool-calls' } };
              } else {
                const body = (ctx.messages || []).map((m) => (Array.isArray(m.content) ? m.content.map((b) => b.text || '').join('\n') : '')).join('\n');
                requests.push({ system: ctx.systemPrompt || '', prompt: body });
                yield { type: 'done', message: { role: 'assistant', content: [{ type: 'text', text: '循环已完成' }], stopReason: 'stop' } };
              }
            },
          },
          call.signal,
        );
        return { isError: false, value: { ok: true, result: { output: loopRes.messages.at(-1).content[0].text } } };
      }
      requests.push({ system: native?.prefix || '', prompt: call.arguments?.prompt || '' });
      return { isError: false, value: { ok: true, result: { output: '收到。' } } };
    }),
  };

  const mate = createNewMate({ root, now: () => now, agents: () => null, tools });
  mateRef = mate;
  mate.chat('请核对 src/oauth/verify.ts 的 6380 端口，禁止删表');
  await mate.tick();
  now += 2000;
  await mate.refreshContext({ reason: 'manual_refresh', source: 'user' });
  now += 2000;
  mate.chat('继续');
  await mate.tick();
  const afterAnaphoric = requests.at(-1);
  check(
    '8. anaphoric "继续" post terse sweep recovers concrete anchors AND Tier-3 RAG JWT_ISSUER_V2',
    afterAnaphoric.prompt.includes('src/oauth/verify.ts') &&
      afterAnaphoric.prompt.includes('6380') &&
      afterAnaphoric.prompt.includes('JWT_ISSUER_V2'),
  );

  now += 2000;
  mate.chat('请进入单轮限流循环');
  await mate.tick();
  const afterMidLoop = requests.at(-1);
  check(
    '9. mid-loop onContextNearLimit re-injects loop tool anchors AND Tier-3 RAG memory',
    afterMidLoop.prompt.includes('src/oauth/verify.ts') &&
      afterMidLoop.prompt.includes('ERR_TOKEN_DRIFT_LOOP') &&
      afterMidLoop.prompt.includes('JWT_ISSUER_V2'),
  );
  mate.stop();
}

fs.rmSync(tempRoot, { recursive: true, force: true });
console.log(`\nSUMMARY passed=${passed} failed=${failed} total=${passed + failed}`);
if (failed > 0) process.exit(1);
console.log('PASS');
