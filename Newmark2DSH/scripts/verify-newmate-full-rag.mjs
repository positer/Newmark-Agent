import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { createMemoryLab } from '../packages/newmark-core/components/memorylab/component.js';
import { MemoryLabStore } from '../packages/newmark-core/components/memorylab/lib/memory-store.js';
import { createAgentApi } from '../packages/newmark-core/components/agent-api/component.js';
import { createNewMate } from '../packages/newmark-core/components/newmate/component.js';
import { executeOne } from '../packages/newmark-core/lib/tool-batch.js';
import { dshModuleUrl } from './lib/tool-output-boundary.mjs';

const { Context } = await import(dshModuleUrl('cordis/lib/index.js'));
const { ToolRuntime } = await import(dshModuleUrl('dsh-tools/lib/index.js'));
const { NativeToolRegistry } = await import(dshModuleUrl('dsh-tool-registry-native/lib/index.js'));
const { SystemPrompt } = await import(dshModuleUrl('dsh-system-prompt/lib/index.js'));
const { LocalFileSystem } = await import(dshModuleUrl('dsh-fs-local/lib/index.js'));
const hostFileTools = await import(dshModuleUrl('dsh-tool-fs/lib/index.js'));
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'newmate-full-rag-'));
const lab = createMemoryLab({ root });
const rag = lab.tools().find(({ name }) => name === 'memory_lab_query');
const shortAdd = lab.tools().find(({ name }) => name === 'shortMemory_add');
const live = new MemoryLabStore(process.argv[2] ?? path.join(os.homedir(), '.Newmark', 'Memory Lab'));
const before = fs.readFileSync(live.indexPath);
const original = JSON.parse(before);
const liveIndex = live.loadIndex();
assert.equal(liveIndex.status, 'ok');
assert.ok(liveIndex.index.components.length > 0);

const context = new Context();
new SystemPrompt(context, {});
new LocalFileSystem(context, { cwd: root, diffBasisMaxBytes: 8 * 1024 * 1024 });
const tools = new ToolRuntime(context, {});
tools.setRoot(new NativeToolRegistry());
hostFileTools.apply(context, {
  read: true, write: true, edit: true, applyPatch: true,
  readLimit: 500, readMaxLineLength: 2000, readMaxBytes: 1024 * 1024, readStreamMinSize: 4096,
});
const hostGeneralTools = tools.getAll().map(({ name, parameters }) => ({ name, parameters }))
  .sort((a, b) => a.name.localeCompare(b.name));
const hostGeneralNames = hostGeneralTools.map(({ name }) => name);
assert.ok(hostGeneralNames.length > 0, 'the installed DSH file-tool plugin must be exposed');
let store = live;
tools.register({
  ...rag,
  execute: ({ query, mode, limit, max_chars }) => store.query({ query, mode, limit, maxChars: max_chars }),
});
const dispatched = [];
const marker = 'vesperquartz-冷启动尾段';
let followup = false;
const llm = {
  async listModels(provider) { return [{ provider, id: 'rag-fixture' }]; },
  async *stream(request) {
    dispatched.push(request);
    if (followup) {
      followup = false;
      yield {
        type: 'block-end', index: 0,
        block: { type: 'tool-call', id: 'rag-followup', name: rag.name, arguments: JSON.stringify({ query: marker, mode: 'rag' }) },
      };
      yield { type: 'finish', reason: { kind: 'tool-calls' } };
      return;
    }
    yield { type: 'block-end', index: 0, block: { type: 'text', text: 'Fixture receipt.' } };
    yield { type: 'finish', reason: { kind: 'stop' } };
  },
};
const core = { model: () => ({ provider: 'deepseek', model: 'rag-fixture' }) };
const api = createAgentApi({ root, services: () => ({ tools, core, llm }) });
for (const definition of api.tools()) tools.register(definition);
// Mirror the index in an isolated persona root. RAG reads the original.
fs.mkdirSync(path.dirname(lab.store.indexPath), { recursive: true });
fs.writeFileSync(lab.store.indexPath, before);
const mate = createNewMate({ root, tools });
const report = {};
let uid = 0;
async function search(query) {
  const result = await executeOne(tools, {
    callId: `rag-${++uid}`, name: rag.name, arguments: { query, mode: 'rag' },
    signal: new AbortController().signal,
  });
  assert.equal(result.isError, false, result.error?.message);
  return result.value;
}
function assertSpans(result, labRoot) {
  for (const { source, excerpt } of result.matches) {
    const markdown = fs.readFileSync(path.join(labRoot, source.path), 'utf8');
    assert.equal(markdown.slice(source.start, source.end), excerpt);
  }
}
function userPrompt(request) {
  const message = request.messages.find(({ role }) => role === 'user');
  return message.content.filter(({ type }) => type === 'text').map(({ text }) => text).join('\n');
}
const measured = async (operation) => {
  const start = performance.now();
  const value = await operation();
  return { value, ms: Math.round((performance.now() - start) * 100) / 100 };
};

try {
  const rawTags = original.tags ?? {};
  const labels = liveIndex.index.components.map(({ slug }) => slug);
  const cold = await measured(() => search(labels[0]));
  assert.equal(cold.value.budget.missingCore.length, 0);
  const hits = [];
  const warm = await measured(async () => {
    for (const slug of labels) {
      const result = await search(slug);
      assert.ok(result.matches.some((match) => match.slug === slug));
      assertSpans(result, live.root);
      hits.push(...result.matches);
    }
  });
  const liveTask = mate.chat(labels[0]);
  await mate.tick();
  const liveReceipt = mate.state().tasks.find(({ id }) => id === liveTask.id);
  assert.equal(liveReceipt.status, 'completed', liveReceipt.error);
  assert.ok(userPrompt(dispatched.at(-1)).includes('本轮长期记忆检索片段'),
    JSON.stringify(mate.memoryContext().longTermMemory));
  assert.ok(!dispatched.at(-1).system.includes('"tree":'));
  const names = Object.keys(liveIndex.index.tags).sort();
  assert.ok(dispatched.at(-1).system.includes('"tagDirectory":'+JSON.stringify({complete:true,status:'ok',count:names.length,names})),
    'the actual model request must include every normalized tag alongside active retrieval');
  const modelToolNames = dispatched.at(-1).tools.map(({ name }) => name);
  assert.deepEqual(modelToolNames.filter(name => hostGeneralNames.includes(name)).sort(), hostGeneralNames);
  assert.deepEqual(mate.memoryContext().generalTools.sort((a, b) => a.name.localeCompare(b.name)), hostGeneralTools);
  assert.deepEqual(fs.readFileSync(live.indexPath), before);
  report.live = {
    tags: Object.keys(rawTags).length, documents: labels.length,
    indexedChars: cold.value.scanned, verifiedSpans: hits.length,
    coldMs: cold.ms, warmMeanMs: Math.round(warm.ms / labels.length * 100) / 100,
    systemChars: dispatched.at(-1).system.length,
    hostGeneralNames,
  };

  // Keep a sentinel beyond the former 16-message cutoff, including across a topic change.
  shortAdd.execute({ content: 'historical-only-1970', expires_at:'1970-01-01T00:00:00Z' });
  for (let i=0;i<10;i++) {
    const turn = mate.chat(i === 0 ? 'history-start-sentinel' : '普通闲聊 '+i);
    await mate.tick();
    assert.equal(mate.state().tasks.find(t=>t.id===turn.id).status, 'completed');
    const request = dispatched.at(-1);
    const user = userPrompt(request);
    const past = JSON.parse(user.split('\n')[0].slice('近期对话：'.length));
    assert.ok(user.startsWith('近期对话：') && user.includes('\n当前时间：') && user.includes('当前任务：'));
    if (i > 0) {
      const prior = dispatched.at(-2);
      assert.equal(request.system, prior.system);
      const priorLine = userPrompt(prior).split('\n')[0];
      assert.ok(user.startsWith(priorLine.slice(0, -1)), 'history prefix stays stable before the clock');
      assert.ok(past.length > JSON.parse(priorLine.slice('近期对话：'.length)).length);
    }
    assert.equal(JSON.stringify(request.tools), JSON.stringify(dispatched[0].tools));
    assert.ok(request.system.includes(JSON.stringify(names)));
    assert.ok(request.system.includes('"expired":true,"content":"historical-only-1970"'));
  }
  assert.ok(userPrompt(dispatched.at(-1)).includes('history-start-sentinel'));
  report.continuity = { turns:10, toolSchemas:modelToolNames.length, normalizedTags:names.length, expiredHistory:true };
  store = lab.store;
  const documents = {};
  const count = 1100;
  const target = 'fixture-1099';
  for (let index = 0; index < count; index += 1) {
    const slug = `fixture-${String(index).padStart(4, '0')}`;
    const file = `components/${slug}.md`;
    const body = slug === target
      ? ('长文铺垫 zyxw. '.repeat(20000) + '\n\n' + marker)
      : `# Fixture ${index}\n\n${'Cabin volume 相邻语料。 '.repeat(40)}`;
    fs.writeFileSync(path.join(store.root, file), body, 'utf8');
    documents[slug] = { slug, name: slug, kind: 'file', path: file, coreMd: file, tags: [] };
  }
  fs.writeFileSync(store.indexPath, JSON.stringify({ version: 2, components: documents, tags: {} }));
  const stress = await measured(() => search(marker));
  assert.equal(stress.value.budget.componentsConsidered, count);
  assert.equal(stress.value.matches[0].slug, target);
  assert.ok(stress.value.matches[0].source.start > 200000);
  assertSpans(stress.value, store.root);
  const stressWarm = await measured(() => search(marker));
  assert.deepEqual(stressWarm.value, stress.value);
  for (let index = 0; index < 15; index += 1) {
    shortAdd.execute({ content: '暂'.repeat(4000) });
  }
  const prefix = mate.memoryContext();
  const query = 'x'.repeat(16000 - marker.length - 1) + '\n' + marker;
  const previousDispatches = dispatched.length;
  followup = true;
  const task = mate.chat(query);
  await mate.tick();
  const receipt = mate.state().tasks.find(({ id }) => id === task.id);
  assert.equal(receipt.status, 'completed', receipt.error);
  assert.equal(dispatched.length - previousDispatches, 2, 'the model fixture must see its RAG tool result');
  const firstTurn = dispatched[previousDispatches];
  const prompt = userPrompt(firstTurn);
  assert.ok(prompt.includes('本轮长期记忆检索片段'), '16K input must retrieve the distinctive term at its tail');
  assert.ok(prompt.includes(target));
  assert.ok(!firstTurn.system.includes(target));
  const toolReply = JSON.stringify(dispatched.at(-1).messages.filter(({ role }) => role === 'tool'));
  assert.ok(toolReply.includes(target) && toolReply.includes(marker));
  assert.equal(prefix.shortMemoryOmitted, 4); // public preview only
  assert.ok(firstTurn.system.includes('"shortMemoryOmitted":0'));
  assert.equal(firstTurn.system.split('暂'.repeat(4000)).length - 1, 15);
  assert.deepEqual(firstTurn.tools.map(t=>t.name).sort(), [...modelToolNames].sort());
  report.stress = {
    documents: count, indexedChars: stress.value.scanned,
    matchOffset: stress.value.matches[0].source.start,
    coldMs: stress.ms, warmMs: stressWarm.ms,
    inputChars: query.length, promptChars: prompt.length,
    systemChars: firstTurn.system.length, publicPreviewRowsOmitted: prefix.shortMemoryOmitted, modelRowsOmitted: 0,
    turns: dispatched.length - previousDispatches,
  };
  console.log(JSON.stringify(report, null, 2));
} finally {
  mate.stop();
  fs.rmSync(root, { recursive: true, force: true });
}
