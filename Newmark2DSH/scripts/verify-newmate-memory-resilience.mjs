import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createNewMate } from '../packages/newmark-core/components/newmate/component.js';
import { collectAssistant } from '../packages/newmark-core/components/agent-api/lib/llm-seam.js';
import { runAgentLoop } from '../packages/newmark-core/components/agent-api/lib/loop.js';
import { newMateContext } from '../packages/newmark-core/lib/newmate-context.js';

const prompt = { role: 'user', content: [{ type: 'text', text: '保留 C:\\Work\\fixture.json 与端口 6789' }] };
const complete = { role: 'assistant', content: [{ type: 'text', text: '完成' }], stopReason: 'stop' };
const exhausted = {
  role: 'assistant', stopReason: 'max-tokens',
  content: [{ type: 'reasoning', text: '思'.repeat(90000) },
    { type: 'tool-call', id: 'truncated', name: 'fixture_mutation', arguments: '{}' }],
  usage: { inputTokens: 40000, outputTokens: 50000, totalTokens: 90000 },
};
const structured = { summary: '保留原项目和未完成工作', shortUpdated: true, coreUpdated: false, ragUpdated: true };
const batch = (call, value) => ({ results: [{ callId: call.id, result: { isError: false, value } }] });
const reply = (call, payload) => batch(call, { ok: true, result: { structured: payload } });
const fakeNow = () => Date.UTC(2026, 11, 8, 2, 0);
const ready = () => ({ ready: true, idleMs: 120000, busy: false, readerFocused: false });
const sample = { tokens: 90000, windowTokens: 100000, thresholdTokens: 80000 };

if (process.argv[2] === '--child' || process.argv[2] === '--sweep-child') {
  const duringSweep = process.argv[2] === '--sweep-child';
  const mate = createNewMate({ root: process.argv[3], now: fakeNow, environment: ready, tools: {
    getAll: () => [],
    async execute({ calls: [call] }) {
      assert.ok(call.id.startsWith(duringSweep ? 'newmate-sweep:' : 'newmate:'));
      if (!duringSweep) newMateContext().onContextBudget(sample);
      process.send(duringSweep ? 'sweep-in-flight' : 'threshold-persisted');
      await new Promise(() => { setInterval(() => {}, 1000); });
    },
  } });
  if (!duringSweep) mate.chat(prompt.content[0].text);
  await mate.tick();
  assert.fail('The process must be killed during the unfinished turn');
}

let passed = 0;
const check = (name, fn) => Promise.resolve().then(fn).then(() => console.log(`ok ${++passed} - ${name}`));
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'newmate-resilience-'));
async function terminateAfter(marker, arg) {
  const child = spawn(process.execPath, [fileURLToPath(import.meta.url), arg, root], {
    stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
  });
  try {
    const message = await Promise.race([
      once(child, 'message', { signal: AbortSignal.timeout(10000) }), once(child, 'exit').then(() => []),
    ]);
    assert.equal(message[0], marker);
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      const exited = once(child, 'exit');
      child.kill('SIGKILL');
      await exited;
    }
  }
}
try {
  await check('EOF after reasoning, partial text or a tool delta is not a reply or a tool call', async () => {
    for (const chunk of [
      { type: 'reasoning-delta', index: 0, text: '思'.repeat(90000) },
      { type: 'text-delta', index: 0, text: '半截答案' },
      { type: 'tool-call-delta', index: 0, id: 'risky', name: 'fixture_mutation', argumentsDelta: '{}' },
    ]) {
      const result = await collectAssistant((async function* () { yield chunk; })(), {});
      assert.equal(result.stopReason, 'error');
      assert.equal(result.failureCode, 'STREAM_EOF');
      assert.deepEqual(result.content, []);
    }
  });
  await check('output limit sweeps once, excludes truncated tool execution, and resumes the task', async () => {
    let requests = 0;
    let sweeps = 0;
    const events = [];
    const result = await runAgentLoop([prompt], {
      state: { model: {}, tools: [{ name: 'fixture_mutation', execute: () => assert.fail('truncated tool ran') }] },
      contextWindowTokens: 100000,
      async *streamFn(_model, request) {
        if (++requests === 2) {
          assert.equal(request.messages.length, 1);
          assert.match(request.messages[0].content[0].text, /6789/);
        }
        yield { type: 'done', message: requests === 1 ? exhausted : complete };
      },
      async onContextNearLimit({ trigger, tokens }) {
        sweeps++;
        assert.equal(trigger, 'model_output_limit');
        assert.ok(tokens >= 90000);
        return { ok: true, messages: [prompt] };
      },
      emit: (event) => events.push(event),
    });
    assert.equal(result.stopReason, 'stop');
    assert.equal(sweeps, 1);
    assert.equal(requests, 2);
    assert.equal(events.filter(({ type }) => type === 'context_refreshed').length, 1);
  });
  await check('a failed sweep stops; repeated output limits never loop indefinitely', async () => {
    for (const ok of [false, true]) {
      let requests = 0;
      let sweeps = 0;
      const result = await runAgentLoop([prompt], {
        state: { model: {}, tools: [] }, contextWindowTokens: 100000,
        async *streamFn() { requests++; yield { type: 'done', message: exhausted }; },
        onContextNearLimit() { sweeps++; return { ok, messages: [prompt] }; },
      });
      assert.equal(sweeps, 1);
      assert.equal(requests, ok ? 2 : 1);
      assert.equal(result.stopReason, 'max-tokens');
    }
  });
  await check('a hard process exit preserves the task and threshold without replaying it', async () => {
    await terminateAfter('threshold-persisted', '--child');
    const mate = createNewMate({ root, now: fakeNow, environment: ready, tools: { getAll: () => [] } });
    try {
      assert.deepEqual(mate.state().tasks.map(task => task.status), ['interrupted']);
      assert.equal(mate.contextBudgetStatus().nearLimit, true);
    } finally { mate.stop(); }
  });
  await check('a hard process exit during the sweep keeps the old epoch and resweeps once after boot', async () => {
    await terminateAfter('sweep-in-flight', '--sweep-child');
    let sweeps = 0;
    const mate = createNewMate({ root, now: fakeNow, environment: ready, tools: {
      getAll: () => [],
      async execute({ calls: [call] }) {
        assert.ok(call.id.startsWith('newmate-sweep:'));
        assert.match(JSON.parse(call.arguments).prompt, /6789/);
        sweeps++;
        return reply(call, structured);
      },
    } });
    try {
      assert.equal(mate.state().contextEpoch.id, 1);
      assert.equal(mate.contextBudgetStatus().nearLimit, true);
      await mate.tick();
      assert.equal(sweeps, 1);
      assert.equal(mate.state().contextEpoch.id, 2);
      assert.equal(mate.contextBudgetStatus().nearLimit, false);
      assert.equal(mate.state().messages.length, 1);
      assert.equal(mate.state().contextEpoch.sweep.summary, structured.summary);
    } finally { mate.stop(); }
  });
  await check('foreground input cancels an idle sweep and a late success cannot rotate the epoch', async () => {
    let start, finish;
    const started = new Promise(resolve => { start = resolve; });
    const idleRoot = path.join(root, 'abort-idle');
    const stateFile = path.join(idleRoot, 'newMate', 'state.json');
    fs.mkdirSync(path.dirname(stateFile), { recursive: true });
    const state = JSON.parse(fs.readFileSync(path.join(root, 'newMate', 'state.json'), 'utf8'));
    state.contextBudgetSample = { ...sample, epoch: state.contextEpoch.id };
    state.initiative.autoSweepAt = 0;
    fs.writeFileSync(stateFile, JSON.stringify(state));
    const mate = createNewMate({ root: idleRoot, now: fakeNow, environment: ready, tools: {
      getAll: () => [],
      async execute({ calls: [call], signal }) {
        if (!call.id.startsWith('newmate-sweep:')) return reply(call, { notify: true, text: '已回复前台', topic: 'test' });
        const result = new Promise(resolve => { finish = () => resolve(reply(call, structured)); });
        start(signal);
        return result;
      },
    } });
    try {
      const tick = mate.tick();
      const signal = await started;
      mate.chat('现在优先处理这条输入');
      assert.equal(signal.aborted, true);
      finish();
      await tick;
      assert.equal(mate.state().contextEpoch.id, state.contextEpoch.id);
      assert.ok(mate.state().messages.some(message => message.text === '已回复前台'));
    } finally { mate.stop(); }
  });
} finally {
  fs.rmSync(root, { force: true, recursive: true });
}
console.log(`PASS ${passed} NewMate interruption and context budget checks`);
