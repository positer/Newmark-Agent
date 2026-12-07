import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { createNewMate } from '../packages/newmark-core/components/newmate/component.js';
import { formatSweepTranscript } from '../packages/newmark-core/components/newmate/lib/memory-sweep.js';
import { createMemoryContext, retrieveLongTermMemory, MAX_SHORT_CHARS } from '../packages/newmark-core/components/newmate/lib/memory-context.js';
import { coreMemoryDefinition } from '../packages/newmark-core/components/newmate/lib/core-memory.js';
import { createShortMemory } from '../packages/newmark-core/components/memorylab/lib/short-memory.js';
import { createMemoryLab } from '../packages/newmark-core/components/memorylab/component.js';
import { runAgentLoop } from '../packages/newmark-core/components/agent-api/lib/loop.js';
import { newMateContext } from '../packages/newmark-core/lib/newmate-context.js';
import { hostTools } from './lib/host-call.mjs';

const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mem-recall-bench-'));
const results = [];

function recordScenario(id, title, hits, total, ms, details = {}) {
  const recallPct = total > 0 ? Math.round((hits / total) * 1000) / 10 : 100;
  results.push({ id, title, hits, total, recallPct, ms: Math.round(ms * 10) / 10, details });
}

/* --------------------------------------------------------------------------
 * Scenario 1: Long-Epoch Head / Mid / Tail Sweep Coverage
 * -------------------------------------------------------------------------- */
{
  const t0 = performance.now();
  const planted = [
    { where: 'early-1', token: '6380', turn: 0 },
    { where: 'early-2', token: 'config/prod-oauth.yaml', turn: 1 },
    { where: 'early-3', token: '禁止改写主表结构', turn: 2 },
    { where: 'early-4', token: '2026-12-20 18:00', turn: 3 },
    { where: 'mid-1', token: 'ERR_TOKEN_DRIFT', turn: 22 },
    { where: 'mid-2', token: 'p99 < 45ms', turn: 25 },
    { where: 'tail-1', token: '先跑压测脚本再切流量', turn: 58 },
  ];
  const filler = '排查微服务登录态链路与连接池日志，确认健康检查返回值与监控指标变化情况。'.repeat(30);
  const messages = [];
  for (let i = 0; i < 60; i += 1) {
    const facts = planted.filter((p) => p.turn === i).map((p) => p.token).join('；');
    messages.push({
      role: i % 2 === 0 ? 'user' : 'assistant',
      text: `第 ${i} 轮记录：${facts ? `[关键锚点: ${facts}] ` : ''}${filler}`,
    });
  }
  const transcript = formatSweepTranscript(messages);
  let hits = 0;
  const missed = [];
  for (const item of planted) {
    if (transcript.includes(item.token)) hits += 1;
    else missed.push(`${item.where}:${item.token}`);
  }
  recordScenario('S1', 'Long-Epoch Sweep Coverage (Head/Mid/Tail)', hits, planted.length, performance.now() - t0, {
    transcriptChars: transcript.length,
    missed,
  });
}

/* --------------------------------------------------------------------------
 * Scenario 2: Post-Sweep Anaphoric / Short Follow-up Recall
 * -------------------------------------------------------------------------- */
{
  const t0 = performance.now();
  const root = path.join(tempRoot, 's2');
  fs.mkdirSync(root, { recursive: true });
  let time = Date.parse('2026-12-08T01:00:00Z');
  const lab = createMemoryLab({ root });
  const ragTool = lab.tools().find((t) => t.name === 'memory_lab_query');
  const short = createShortMemory(root, () => time);
  let mateRef = null;
  const seenRequests = [];

  const s2Tools = {
    getAll: () => [ragTool],
    ...hostTools(async (call) => {
      if (call.name === ragTool.name) {
        return { isError: false, value: await ragTool.execute(call.arguments) };
      }
      if (call.arguments?.output_schema?.properties?.shortUpdated) {
        short.add({ content: '临时焦点：正在排查 prod-oauth 配置与网关 6380 端口超时，下一步执行 verify-oauth.mjs' });
        const coreDef = coreMemoryDefinition({ services: { core: () => mateRef.coreMemory } });
        await coreDef.execute({ action: 'write', section: 'focus', content: '当前核心行为：严格遵循只读检查与禁止改写主表结构' });
        await lab.tools().find((t) => t.name === 'memory_lab_update').execute({
          name: 'OAuth 网关灰度迁移方案',
          tags: ['#鉴权', '#迁移'],
          content: '灰度迁移必须保留 JWT_ISSUER_V2 并验证 callback 端口 6380，报错 ERR_TOKEN_DRIFT 时先核对时钟偏移。',
          reason: 'bench-s2',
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
                summary: '已沉淀 OAuth 迁移临时焦点、核心原则与网关迁移细节。',
                openItems: ['执行 verify-oauth.mjs 并核对 ERR_TOKEN_DRIFT'],
                keyFacts: ['callback 端口 6380', '禁止改写主表结构'],
                ragHints: ['OAuth 网关灰度迁移方案 JWT_ISSUER_V2'],
              },
            },
          },
        };
      }
      const ctx = newMateContext();
      seenRequests.push({ system: ctx?.prefix || '', prompt: call.arguments?.prompt || '' });
      return { isError: false, value: { ok: true, result: { output: '收到。' } } };
    }),
  };
  const mate = createNewMate({ root, now: () => time, agents: () => null, tools: s2Tools });
  mateRef = mate;
  await mate.refreshContext({ reason: 'manual_refresh', source: 'user' });

  const followUps = ['继续', '刚才那个方案怎么推进？', '按之前定的核对一下参数'];
  const expected = [
    ['verify-oauth.mjs', '禁止改写主表结构', 'JWT_ISSUER_V2'],
    ['verify-oauth.mjs', '禁止改写主表结构', 'JWT_ISSUER_V2'],
    ['6380', '禁止改写主表结构', 'ERR_TOKEN_DRIFT'],
  ];
  let hits = 0;
  let total = 0;
  const missed = [];
  for (let i = 0; i < followUps.length; i += 1) {
    time += 2000;
    mate.chat(followUps[i]);
    await mate.tick();
    const req = seenRequests.at(-1);
    const full = `${req.system}\n${req.prompt}`;
    for (const token of expected[i]) {
      total += 1;
      if (full.includes(token)) hits += 1;
      else missed.push(`q${i + 1}:${token}`);
    }
  }
  mate.stop();
  recordScenario('S2', 'Post-Sweep Anaphoric Follow-up Recall (T1+T2+T3)', hits, total, performance.now() - t0, { missed });
}

/* --------------------------------------------------------------------------
 * Scenario 3: Multi-Topic Peripheral MemoryLab RAG Recall with Distractors
 * -------------------------------------------------------------------------- */
{
  const t0 = performance.now();
  const root = path.join(tempRoot, 's3');
  fs.mkdirSync(root, { recursive: true });
  const lab = createMemoryLab({ root });
  const updateTool = lab.tools().find((t) => t.name === 'memory_lab_update');
  const ragTool = lab.tools().find((t) => t.name === 'memory_lab_query');

  const targets = [
    { name: 'Redis 6380 迁移方案', fact: 'SENTINEL_QUORUM=2', tags: ['#缓存'], content: 'Redis 从 6379 迁移到 6380 时必须设置 SENTINEL_QUORUM=2 并关闭持久化快照以防阻塞。' },
    { name: 'TiSe2 4.2K STM 偏压参数', fact: 'BI_125mV_LOCKIN', tags: ['#实验'], content: 'TiSe2 在 4.2K 下测 CDW 态密度采用偏压 BI_125mV_LOCKIN 与 0.2nA 设定电流。' },
    { name: '前端 Vite 打包缓存问题', fact: 'VITE_CHUNK_HASH_V4', tags: ['#前端'], content: '解决客户端白屏需清理 node_modules/.vite 并启用 VITE_CHUNK_HASH_V4。' },
    { name: '周报截止与同步对象', fact: 'WEEKLY_SYNC_LIU', tags: ['#日程'], content: '每周五 17:00 之前将周报同步给 WEEKLY_SYNC_LIU。' },
  ];
  for (const t of targets) {
    await updateTool.execute({ name: t.name, tags: t.tags, content: t.content, reason: 'bench-target' });
  }
  // Make Redis doc bloated with extra sections (testing per-slug dominance)
  await updateTool.execute({
    name: 'Redis 6380 迁移方案',
    append: false,
    mode: 'replace',
    content: Array.from({ length: 5 }, (_, k) =>
      `## 第 ${k + 1} 节 Redis 6380 迁移检查\n我们这个方案需要整理一下 Redis 6380 参数确认 SENTINEL_QUORUM=2。\n${'补充说明。'.repeat(180)}\n`
    ).join('\n'),
    reason: 'bench-multi-passage',
  });
  // 15 conversational distractor docs
  for (let i = 1; i <= 15; i += 1) {
    await updateTool.execute({
      name: `日常讨论记录 ${i}`,
      tags: ['#杂谈'],
      content: `我们今天先讨论一下这个方案的问题，看看还有哪些地方需要继续整理和确认。${'我们这个可以一下方案问题需要整理确认顺便帮我看看。'.repeat(12)}`,
      reason: 'bench-distractor',
    });
  }

  const tools = hostTools(async (call) => {
    if (call.name === ragTool.name) return { isError: false, value: await ragTool.execute(call.arguments) };
    return { isError: true };
  });

  const queries = [
    {
      prompt: '帮我把刚才的 Redis 6380 迁移和 TiSe2 偏压参数整理一下，顺便确认周报截止时间',
      expects: ['SENTINEL_QUORUM=2', 'BI_125mV_LOCKIN', 'WEEKLY_SYNC_LIU'],
    },
    {
      prompt: '处理前端 Vite 打包缓存问题的时候顺便看看周报截止时间',
      expects: ['VITE_CHUNK_HASH_V4', 'WEEKLY_SYNC_LIU'],
    },
  ];
  let hits = 0;
  let total = 0;
  const missed = [];
  for (let i = 0; i < queries.length; i += 1) {
    const out = await retrieveLongTermMemory(tools, { id: 's3-' + i, prompt: queries[i].prompt }, new AbortController().signal);
    for (const token of queries[i].expects) {
      total += 1;
      if (out.includes(token)) hits += 1;
      else missed.push(`q${i + 1}:${token}`);
    }
  }
  recordScenario('S3', 'Multi-Topic Tier-3 RAG Recall w/ Distractors', hits, total, performance.now() - t0, { missed });
}

/* --------------------------------------------------------------------------
 * Scenario 4: Mid-Loop onContextNearLimit (Tool Calls + Tool Results + RAG)
 * -------------------------------------------------------------------------- */
{
  const t0 = performance.now();
  const root = path.join(tempRoot, 's4');
  fs.mkdirSync(root, { recursive: true });
  const time = Date.parse('2026-12-08T01:00:00Z');
  const lab = createMemoryLab({ root });
  await lab.tools().find((t) => t.name === 'memory_lab_update').execute({
    name: 'JWT Audience 白名单约定',
    tags: ['#鉴权'],
    content: '当触发 ERR_INVALID_AUDIENCE 时，必须把 aud_allowlist=["api://dsh-prod"] 写入网关配置。',
    reason: 'bench-s4',
  });
  const short = createShortMemory(root, () => time);
  short.add({ content: '短期备忘：本次只修改 JWT 校验配置' });
  const ragTool = lab.tools().find((t) => t.name === 'memory_lab_query');
  let mateRef = null;
  let sweepTranscriptSeen = '';
  let reinjectedContext = { system: '', prompt: '' };

  const s4Tools = {
    getAll: () => [ragTool],
    ...hostTools(async (call) => {
      if (call.name === ragTool.name) {
        return { isError: false, value: await ragTool.execute(call.arguments) };
      }
      if (call.arguments?.output_schema?.properties?.shortUpdated) {
        sweepTranscriptSeen = call.arguments.prompt || '';
        return {
          isError: false,
          value: {
            ok: true,
            result: {
              structured: {
                shortUpdated: true,
                coreUpdated: false,
                ragUpdated: false,
                summary: '已扫掠 mid-loop 鉴权排障过程。',
                ragHints: ['JWT Audience 白名单'],
              },
            },
          },
        };
      }
      const native = newMateContext();
      const coreDef = coreMemoryDefinition({ services: { core: () => mateRef.coreMemory } });
      await coreDef.execute({ action: 'write', section: 'preference', content: '核心行为：修改前先核对报错行号' });
      let turn = 0;
      const loopOut = await runAgentLoop(
        [{ role: 'user', content: [{ type: 'text', text: '排查 JWT 登录失败原因并确认 aud 配置' }] }],
        {
          state: {
            model: { provider: 'mock', model: 'm' },
            tools: [{
              name: 'read_file',
              execute: async () => ({ content: [{ type: 'text', text: 'ERR_INVALID_AUDIENCE at line 142\n' + 'x'.repeat(240) }] }),
            }],
          },
          maxSteps: 4,
          contextNearLimitChars: 140,
          onContextNearLimit: native.onContextNearLimit,
          streamFn: async function* (_m, ctx) {
            turn += 1;
            if (turn === 1) {
              yield {
                type: 'done',
                message: {
                  role: 'assistant',
                  content: [{ type: 'tool-call', id: 'tc1', name: 'read_file', arguments: { path: 'src/auth/jwt-handler.ts', line: 142 } }],
                  stopReason: 'tool-calls',
                },
              };
            } else {
              reinjectedContext = {
                system: ctx.systemPrompt || '',
                prompt: (ctx.messages || []).map((m) => (Array.isArray(m.content) ? m.content.map((b) => b.text || '').join('\n') : '')).join('\n'),
              };
              yield { type: 'done', message: { role: 'assistant', content: [{ type: 'text', text: '完成' }], stopReason: 'stop' } };
            }
          },
        },
        call.signal,
      );
      return { isError: false, value: { ok: true, result: { output: loopOut.messages.at(-1).content[0].text } } };
    }),
  };
  const mate = createNewMate({ root, now: () => time, agents: () => null, tools: s4Tools });
  mateRef = mate;
  mate.chat('排查 JWT 登录失败原因并确认 aud 配置');
  await mate.tick();
  mate.stop();

  const s4Expected = [
    { name: 'sweep-toolCall-arg', haystack: sweepTranscriptSeen, needle: 'src/auth/jwt-handler.ts' },
    { name: 'sweep-toolResult', haystack: sweepTranscriptSeen, needle: 'ERR_INVALID_AUDIENCE' },
    { name: 'reinject-tier1-short', haystack: reinjectedContext.system, needle: '本次只修改 JWT 校验配置' },
    { name: 'reinject-tier2-core', haystack: reinjectedContext.system, needle: '修改前先核对报错行号' },
    { name: 'reinject-tier3-rag', haystack: reinjectedContext.system + '\n' + reinjectedContext.prompt, needle: 'api://dsh-prod' },
  ];
  let hits = 0;
  const missed = [];
  for (const item of s4Expected) {
    if (item.haystack.includes(item.needle)) hits += 1;
    else missed.push(item.name);
  }
  recordScenario('S4', 'Mid-Loop onContextNearLimit Recall (Tool+T1+T2+T3)', hits, s4Expected.length, performance.now() - t0, { missed });
}

/* --------------------------------------------------------------------------
 * Scenario 5: Active vs Expired Tier-1 shortMemory Budget Protection
 * -------------------------------------------------------------------------- */
{
  const t0 = performance.now();
  const root = path.join(tempRoot, 's5');
  fs.mkdirSync(root, { recursive: true });
  const time = Date.parse('2026-12-08T01:00:00Z');
  const short = createShortMemory(root, () => time);

  // Older active (unexpired) long-running items pushed first
  const activeTokens = [];
  for (let i = 1; i <= 10; i += 1) {
    const tok = `ACTIVE_CTX_${i}`;
    activeTokens.push(tok);
    short.add({
      content: `${tok}: 当前进行中任务详情 ` + 'A'.repeat(1100),
      expires_at: new Date(time + 7 * 86400000).toISOString(),
    });
  }
  // Then 14 newer expired/stale items (~42,000 chars) push total over MAX_SHORT_CHARS (48,000)
  for (let i = 1; i <= 14; i += 1) {
    short.add({
      content: `EXPIRED_NOISE_${i}: ` + 'E'.repeat(3000),
      expires_at: new Date(time - 1000).toISOString(),
    });
  }
  const reader = createMemoryContext(root, () => time, { toolSchemas: () => ({ schemas: [], names: [] }) });
  const mem = reader();
  let hits = 0;
  const missed = [];
  for (const tok of activeTokens) {
    if (mem.prefix.includes(tok)) hits += 1;
    else missed.push(tok);
  }
  recordScenario('S5', 'Active ShortMemory Retention Under Expiry Overflow', hits, activeTokens.length, performance.now() - t0, {
    totalRows: mem.shortMemoryTotal,
    keptRows: mem.shortMemory.length,
    omittedRows: mem.shortMemoryOmitted,
    maxShortChars: MAX_SHORT_CHARS,
    missed,
  });
}

/* --------------------------------------------------------------------------
 * Scenario 6: Degraded / Terse Sweep Anchor Resilience Across Epoch
 * -------------------------------------------------------------------------- */
{
  const t0 = performance.now();
  const root = path.join(tempRoot, 's6');
  fs.mkdirSync(root, { recursive: true });
  let time = Date.parse('2026-12-08T01:00:00Z');
  const prompts = [];
  const mate = createNewMate({
    root,
    now: () => time,
    agents: () => null,
    tools: hostTools(async (call) => {
      if (call.arguments?.output_schema?.properties?.shortUpdated) {
        // Model returns degraded terse summary omitting anchors!
        return {
          isError: false,
          value: { ok: true, result: { structured: { shortUpdated: false, coreUpdated: false, ragUpdated: false, summary: '已整理完毕。' } } },
        };
      }
      prompts.push(call.arguments?.prompt || '');
      return { isError: false, value: { ok: true, result: { output: 'ok' } } };
    }),
  });
  mate.chat('请检查 src/gateway/rate-limit.ts 报 ERR_QUOTA_BURST，截止 2026-12-20 且端口 6380');
  await mate.tick();
  time += 5000;
  await mate.refreshContext({ reason: 'manual_refresh', source: 'user' });
  time += 5000;
  mate.chat('现在怎么改？');
  await mate.tick();
  const promptAfter = prompts.at(-1) || '';
  const anchors = ['src/gateway/rate-limit.ts', 'ERR_QUOTA_BURST', '2026-12-20', '6380'];
  let hits = 0;
  const missed = [];
  for (const tok of anchors) {
    if (promptAfter.includes(tok)) hits += 1;
    else missed.push(tok);
  }
  mate.stop();
  recordScenario('S6', 'Degraded/Terse Sweep Anchor Resilience', hits, anchors.length, performance.now() - t0, { missed });
}

/* --------------------------------------------------------------------------
 * Scenario 7: Precision / Zero False-Positive Guard on Unrelated Queries
 * -------------------------------------------------------------------------- */
{
  const t0 = performance.now();
  const root = path.join(tempRoot, 's7');
  fs.mkdirSync(root, { recursive: true });
  const lab = createMemoryLab({ root });
  await lab.tools().find((t) => t.name === 'memory_lab_update').execute({
    name: '量子纠缠测试文档',
    tags: ['#物理'],
    content: '这是蓝色消磁开关的详细实验配置。',
    reason: 'bench-s7',
  });
  const ragTool = lab.tools().find((t) => t.name === 'memory_lab_query');
  const tools = hostTools(async (call) => ({ isError: false, value: await ragTool.execute(call.arguments) }));
  const unrelated = ['quartzunmatched', '今天中午去哪里吃牛肉拉面'];
  let clean = 0;
  const polluted = [];
  for (const q of unrelated) {
    const res = await retrieveLongTermMemory(tools, { id: 's7', prompt: q }, new AbortController().signal, {
      epoch: { sweep: { ragHints: ['蓝色消磁开关'], anchors: ['蓝色消磁开关'] } },
      shortMemory: [{ expired: false, content: '蓝色消磁开关测试' }],
    });
    if (!res) clean += 1;
    else polluted.push(q);
  }
  recordScenario('S7', 'Non-Pollution Precision on Unrelated Queries', clean, unrelated.length, performance.now() - t0, { polluted });
}

let sumHits = 0;
let sumTotal = 0;
console.log('=== NewMate 3-Tier Memory Context Recall Benchmark ===');
for (const r of results) {
  sumHits += r.hits;
  sumTotal += r.total;
  console.log(`${r.id} | ${r.title.padEnd(50, ' ')} | ${String(r.hits).padStart(2)}/${String(r.total).padEnd(2)} (${String(r.recallPct).padStart(5)}%) | ${r.ms}ms | ${JSON.stringify(r.details)}`);
}
const overallPct = sumTotal > 0 ? Math.round((sumHits / sumTotal) * 1000) / 10 : 100;
console.log(`OVERALL_RECALL=${sumHits}/${sumTotal} (${overallPct}%)`);

fs.rmSync(tempRoot, { recursive: true, force: true });
