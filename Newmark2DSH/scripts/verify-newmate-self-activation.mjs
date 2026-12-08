import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { createAgentApi } from '../packages/newmark-core/components/agent-api/component.js';
import { createNewMate } from '../packages/newmark-core/components/newmate/component.js';
import {
  MAX_SELF_ACTIVATE_CHAIN,
  normalizeReply,
  normalizeSelfActivate,
} from '../packages/newmark-core/components/newmate/lib/reply-format.js';
import {
  SOURCE_CHAT_INPUT,
  SOURCE_PROACTIVE_SELF_ACTIVATION,
  SOURCE_WECHAT_CLAWBOT,
} from '../packages/newmark-core/components/newmate/lib/message-source.js';
import { hostTools } from './lib/host-call.mjs';

let passed = 0;
const check = (name, cond, detail = '') => {
  assert.ok(cond, `${name}${detail ? ': ' + detail : ''}`);
  passed += 1;
  console.log(`ok ${passed} - ${name}`);
};

/* ---------------- 1. Envelope & protocol unit checks ---------------- */
const rWithReply = normalizeReply(JSON.stringify({
  text: '我先记下来了，30 秒后复查。',
  plain: '30 秒后复查。',
  selfActivate: { enabled: true, afterSeconds: 30, prompt: '复查文件进度' },
}));
check('reply + selfActivate parses both text/plain and schedule',
  rWithReply.rich === '我先记下来了，30 秒后复查。'
  && rWithReply.plain === '30 秒后复查。'
  && rWithReply.selfActivate.action === 'schedule'
  && rWithReply.selfActivate.delayMs === 30000
  && rWithReply.selfActivate.prompt === '复查文件进度');

const rSilent = normalizeReply(JSON.stringify({
  reply: false,
  selfActivate: { enabled: true, afterMinutes: 2, prompt: '两分钟后静默检查' },
}));
check('silent reply:false + selfActivate parses orthogonally',
  rSilent.noReply === true
  && rSilent.selfActivate.action === 'schedule'
  && rSilent.selfActivate.delayMs === 120000
  && rSilent.selfActivate.prompt === '两分钟后静默检查');

const rAutoSilent = normalizeReply({
  reply: false,
  notify: false,
  text: '',
  selfActivate: { enabled: true, afterMs: 10000, prompt: '10秒后再看一眼' },
});
check('automatic silent envelope + selfActivate parses orthogonally',
  rAutoSilent.noReply === true
  && rAutoSilent.selfActivate.action === 'schedule'
  && rAutoSilent.selfActivate.delayMs === 10000);

check('explicit cancel shapes map to action=cancel',
  normalizeSelfActivate(false).action === 'cancel'
  && normalizeSelfActivate(null).action === 'cancel'
  && normalizeSelfActivate({ enabled: false }).action === 'cancel');

const rBadSa = normalizeReply(JSON.stringify({
  text: '正文依然有效',
  selfActivate: { enabled: true, afterSeconds: 1, prompt: '' },
}));
check('invalid selfActivate degrades to invalid without discarding main reply',
  rBadSa.rich === '正文依然有效' && rBadSa.selfActivate.action === 'invalid');

const rBadRange = normalizeSelfActivate({ enabled: true, afterSeconds: 9999999, prompt: 'too late' });
check('out-of-range delay returns invalid', rBadRange.action === 'invalid' && rBadRange.reason === 'delay_out_of_range');

/* ---------------- 2. Real Agent API + NewMate E2E ---------------- */
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'newmate-self-act-'));
const statePath = path.join(root, 'newMate', 'state.json');
const errorsPath = path.join(root, 'errors.jsonl');
let fakeNow = Date.parse('2026-12-08T10:00:00+08:00');
let responseQueue = [];
let streamBlocker = null;
const llmRequests = [];
const notifications = [];

function deferred() {
  let resolve;
  const promise = new Promise((r) => { resolve = r; });
  return { promise, resolve };
}

const llm = {
  async listModels(provider) { return [{ provider, id: 'fixture' }]; },
  async *stream(request) {
    llmRequests.push(request);
    const next = responseQueue.length ? responseQueue.shift() : '{"reply":false}';
    if (streamBlocker) {
      const blocker = streamBlocker;
      streamBlocker = null;
      await new Promise((resolve) => {
        const onAbort = () => resolve();
        request?.signal?.addEventListener?.('abort', onAbort, { once: true });
        blocker.promise.then(resolve);
      });
      if (request?.signal?.aborted) {
        const err = new Error('aborted');
        err.name = 'AbortError';
        throw err;
      }
    }
    yield { type: 'block-end', index: 0, block: { type: 'text', text: next } };
    yield { type: 'finish', reason: { kind: 'stop' } };
  },
};
const core = { model: () => ({ provider: 'fixture', model: 'fixture' }) };
let sendTool;
const tools = {
  ...hostTools(async (call) => ({
    isError: false,
    value: await sendTool.execute(call.arguments, { signal: call.signal }),
  })),
  getAll: () => [],
};
sendTool = createAgentApi({ root, services: () => ({ tools, core, llm }) })
  .tools()
  .find((t) => t.name === 'agent_api_send');

const mount = () => createNewMate({
  root,
  tools,
  now: () => fakeNow,
  agents: () => null,
  environment: () => ({ ready: true, idleMs: 2 * 60 * 1000, busy: false, readerFocused: false }),
  onNotify: async (m) => { notifications.push(m); },
  extraSources: [{ id: 'feishu_bot', label: '飞书', promptLabel: '飞书消息' }],
});

let mate = mount();
const waitIdle = async () => {
  await mate.tick();
  for (let i = 0; i < 60 && mate.interaction().running; i += 1) {
    await sleep(15);
  }
};
const promptText = (req) => JSON.stringify(req?.messages || []);

try {
  // 2.1 Reply + selfActivate
  responseQueue.push(JSON.stringify({
    text: '好的，我 30 秒后再确认一次进度。',
    plain: '30 秒后复查进度。',
    selfActivate: { enabled: true, afterSeconds: 30, prompt: '检查构建产物是否生成' },
  }));
  const firstChat = mate.chat('帮我盯一下构建');
  await waitIdle();
  const sa1 = mate.selfActivationStatus();
  check('reply + selfActivate publishes reply and persists pending self-activation',
    mate.state().messages.some((m) => m.id === firstChat.id && m.role === 'assistant' && m.text.includes('30 秒后再确认'))
    && sa1?.status === 'pending'
    && sa1.delayMs === 30000
    && sa1.prompt === '检查构建产物是否生成'
    && sa1.chainDepth === 1);

  // Before activateAt, tick must NOT fire it
  fakeNow += 20 * 1000;
  const reqCountBeforeDue = llmRequests.length;
  await waitIdle();
  check('self-activation does not fire before activateAt',
    llmRequests.length === reqCountBeforeDue && mate.selfActivationStatus()?.status === 'pending');

  // After activateAt, tick fires model_self_activation with proactive_self_activation source
  fakeNow += 15 * 1000;
  const userMsgsBefore = mate.state().messages.filter((m) => m.role === 'user').length;
  responseQueue.push(JSON.stringify({
    text: '已复查：构建产物已生成。',
    plain: '构建产物已生成。',
  }));
  await waitIdle();
  const saTask1 = mate.state().tasks.find((t) => t.kind === 'model_self_activation');
  check('due self-activation runs model_self_activation with custom prompt and proactive source',
    saTask1?.status === 'completed'
    && saTask1.source === SOURCE_PROACTIVE_SELF_ACTIVATION
    && promptText(llmRequests.at(-1)).includes('检查构建产物是否生成')
    && promptText(llmRequests.at(-1)).includes('本轮消息来源：主动自激活')
    && mate.state().messages.filter((m) => m.role === 'user').length === userMsgsBefore
    && mate.state().messages.some((m) => m.id === saTask1.id && m.proactive === true && m.autonomous === true)
    && mate.selfActivationStatus()?.status === 'completed');

  // 2.2 Silent (reply: false) + selfActivate -> chained self-activation
  const msgCountBeforeSilent = mate.state().messages.length;
  const notifyCountBeforeSilent = notifications.length;
  responseQueue.push(JSON.stringify({
    reply: false,
    selfActivate: { enabled: true, afterSeconds: 15, prompt: '第一轮静默预约的检查' },
  }));
  const silentChat = mate.chat('收到，先不用回我');
  await waitIdle();
  check('silent reply:false still schedules selfActivate without assistant reply or bubble',
    mate.state().tasks.find((t) => t.id === silentChat.id)?.noReply === true
    && mate.state().messages.length === msgCountBeforeSilent + 1 // only the user message
    && notifications.length === notifyCountBeforeSilent
    && mate.selfActivationStatus()?.status === 'pending'
    && mate.selfActivationStatus()?.prompt === '第一轮静默预约的检查');

  // 2.3 Chained self-activation: silent chain step 1 -> schedules step 2 -> outputs reply at step 2
  fakeNow += 16 * 1000;
  responseQueue.push(JSON.stringify({
    reply: false,
    selfActivate: { enabled: true, afterSeconds: 10, prompt: '链式第二轮检查' },
  }));
  await waitIdle();
  check('model_self_activation can silently chain to chainDepth=2',
    mate.selfActivationStatus()?.status === 'pending'
    && mate.selfActivationStatus()?.chainDepth === 2
    && mate.selfActivationStatus()?.prompt === '链式第二轮检查');

  fakeNow += 12 * 1000;
  responseQueue.push(JSON.stringify({
    text: '链式检查完成，一切正常。',
    plain: '链式检查完成。',
  }));
  await waitIdle();
  check('chained self-activation executes and can emit final reply',
    mate.state().messages.some((m) => m.text === '链式检查完成，一切正常。')
    && mate.selfActivationStatus()?.status === 'completed');

  // 2.3b Chain depth cap enforcement
  const rawStateForCap = JSON.parse(fs.readFileSync(statePath, 'utf8'));
  rawStateForCap.scheduledSelfActivation = {
    id: 'cap-sa',
    status: 'pending',
    prompt: '已达最大链深的一轮',
    delayMs: 10000,
    scheduledAt: fakeNow,
    activateAt: fakeNow + 1000,
    sourceTaskId: 'cap-prev',
    sourceKind: 'model_self_activation',
    chainDepth: MAX_SELF_ACTIVATE_CHAIN,
    taskId: null,
  };
  fs.writeFileSync(statePath, JSON.stringify(rawStateForCap));
  mate.stop();
  mate = mount();
  fakeNow += 2000;
  responseQueue.push(JSON.stringify({
    reply: false,
    selfActivate: { enabled: true, afterSeconds: 10, prompt: '超出上限不应生效' },
  }));
  await waitIdle();
  const capTask = mate.state().tasks.find((t) => t.selfActivationId === 'cap-sa');
  check('chain depth cap suppresses scheduling beyond MAX_SELF_ACTIVATE_CHAIN',
    capTask?.selfActivate?.action === 'suppressed'
    && capTask?.selfActivate?.reason === 'chain_limit'
    && mate.selfActivationStatus()?.status === 'completed');

  // 2.4 Restart durability
  responseQueue.push(JSON.stringify({
    text: '先安排一次重启测试检查。',
    selfActivate: { enabled: true, afterSeconds: 20, prompt: '重启后仍应触发' },
  }));
  mate.chat('测试重启持久化');
  await waitIdle();
  mate.stop();
  mate = mount();
  fakeNow += 25 * 1000;
  responseQueue.push(JSON.stringify({ text: '重启后自激活成功触发。' }));
  await waitIdle();
  check('scheduled self-activation survives restart and fires after activateAt',
    mate.state().messages.some((m) => m.text === '重启后自激活成功触发。'));

  // 2.5 User interruption from chat_input (pending)
  responseQueue.push(JSON.stringify({
    text: '30 秒后复查。',
    selfActivate: { enabled: true, afterSeconds: 30, prompt: '将被页面输入打断的任务' },
  }));
  mate.chat('预约一个待打断任务');
  await waitIdle();
  check('pending self-activation exists before chat_input interruption',
    mate.selfActivationStatus()?.status === 'pending');

  responseQueue.push(JSON.stringify({ text: '已优先响应你的新消息。' }));
  mate.chat('等一下，我有新问题');
  check('chat_input immediately interrupts pending self-activation',
    mate.selfActivationStatus()?.status === 'interrupted'
    && mate.selfActivationStatus()?.interruptedBy?.source === SOURCE_CHAT_INPUT);
  await waitIdle();
  fakeNow += 60 * 1000;
  const reqBeforeNoOp = llmRequests.length;
  await waitIdle();
  check('interrupted self-activation never fires even after original activateAt passes',
    llmRequests.length === reqBeforeNoOp
    && !promptText(llmRequests.at(-1)).includes('将被页面输入打断的任务'));

  // 2.6 User interruption from wechat_clawbot (pending & queued)
  responseQueue.push(JSON.stringify({
    text: '40 秒后再检查。',
    selfActivate: { enabled: true, afterSeconds: 40, prompt: '将被微信打断的任务' },
  }));
  mate.chat('再预约一次');
  await waitIdle();
  responseQueue.push(JSON.stringify({ text: '微信消息已优先回复。' }));
  mate.chat('微信发来的打断消息', undefined, undefined, undefined, { source: SOURCE_WECHAT_CLAWBOT });
  check('wechat_clawbot immediately interrupts pending self-activation',
    mate.selfActivationStatus()?.status === 'interrupted'
    && mate.selfActivationStatus()?.interruptedBy?.source === SOURCE_WECHAT_CLAWBOT);
  await waitIdle();

  // 2.7 In-flight interruption by future custom user channel (feishu_bot)
  responseQueue.push(JSON.stringify({
    reply: false,
    selfActivate: { enabled: true, afterSeconds: 10, prompt: '正在运行中将被飞书打断的指令' },
  }));
  mate.chat('预约一个运行中打断测试');
  await waitIdle();
  fakeNow += 15 * 1000;
  streamBlocker = deferred();
  // Stale response with its own selfActivate if it hadn't been aborted
  responseQueue.push(JSON.stringify({
    text: '陈旧的自激活回复绝不能落盘',
    selfActivate: { enabled: true, afterSeconds: 20, prompt: '陈旧预约绝不能生效' },
  }));
  const runningTick = mate.tick();
  for (let i = 0; i < 40 && !mate.interaction().running; i += 1) {
    await sleep(10);
  }
  check('model_self_activation entered running state',
    mate.interaction().running === true && mate.selfActivationStatus()?.status === 'running');

  const errsBeforePreempt = fs.existsSync(errorsPath) ? fs.readFileSync(errorsPath, 'utf8').trim().split('\n').filter(Boolean).length : 0;
  responseQueue.push(JSON.stringify({ text: '飞书渠道优先处理完毕。' }));
  const preemptChat = mate.chat('飞书来的紧急消息', undefined, undefined, undefined, { source: 'feishu_bot' });
  await runningTick;
  await waitIdle();
  const errsAfterPreempt = fs.existsSync(errorsPath) ? fs.readFileSync(errorsPath, 'utf8').trim().split('\n').filter(Boolean).length : 0;
  const interruptedTask = mate.state().tasks.find((t) => t.prompt === '正在运行中将被飞书打断的指令');
  check('in-flight model_self_activation is aborted cleanly by user channel without error log or stale reply',
    interruptedTask?.status === 'interrupted'
    && interruptedTask.interruptedBy === 'feishu_bot'
    && !mate.state().messages.some((m) => m.text === '陈旧的自激活回复绝不能落盘')
    && mate.selfActivationStatus()?.status === 'interrupted'
    && mate.selfActivationStatus()?.interruptedBy?.source === 'feishu_bot'
    && mate.state().messages.some((m) => m.id === preemptChat.id && m.text === '飞书渠道优先处理完毕。')
    && errsAfterPreempt === errsBeforePreempt);

  // 2.8 Ambient automatic self_activation output_schema supports optional selfActivate
  await mate.configure({ companion: true, initiative: true, quietEnabled: false });
  const st = JSON.parse(fs.readFileSync(statePath, 'utf8'));
  st.tasks.push({
    id: 'ambient-sa-with-model-sa',
    status: 'pending',
    kind: 'self_activation',
    source: SOURCE_PROACTIVE_SELF_ACTIVATION,
    destination: 'newmate',
    threadId: 'default',
    prompt: '主动陪伴检查',
    created: fakeNow,
  });
  fs.writeFileSync(statePath, JSON.stringify(st));
  mate.stop();
  mate = mount();
  responseQueue.push(JSON.stringify({
    reply: false,
    notify: false,
    text: '',
    selfActivate: { enabled: true, afterSeconds: 45, prompt: '主动轮预约的 45 秒后复查' },
  }));
  await waitIdle();
  check('ambient automatic turn passes output_schema with silent reply + selfActivate',
    mate.state().tasks.find((t) => t.id === 'ambient-sa-with-model-sa')?.status === 'completed'
    && mate.state().tasks.find((t) => t.id === 'ambient-sa-with-model-sa')?.noReply === true
    && mate.selfActivationStatus()?.status === 'pending'
    && mate.selfActivationStatus()?.prompt === '主动轮预约的 45 秒后复查');
} finally {
  mate.stop();
  fs.rmSync(root, { recursive: true, force: true });
}

console.log(`PASS ${passed} NewMate autonomous self-activation & interruption checks`);
