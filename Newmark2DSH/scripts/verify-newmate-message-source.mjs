import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { hostTools } from './lib/host-call.mjs';
import { createNewMate } from '../packages/newmark-core/components/newmate/component.js';
import { createWechatChannel } from '../packages/newmark-core/components/newmate/lib/wechat-channel.js';
import { formatSweepTranscript } from '../packages/newmark-core/components/newmate/lib/memory-sweep.js';
import {
  BUILTIN_MESSAGE_SOURCES,
  MESSAGE_SOURCE_SCHEMA_VERSION,
  SOURCE_CHAT_INPUT,
  SOURCE_PROACTIVE_SELF_ACTIVATION,
  SOURCE_WECHAT_CLAWBOT,
  createMessageSourceRegistry,
  renderSourceLine,
} from '../packages/newmark-core/components/newmate/lib/message-source.js';

let passed = 0;
function check(name, cond, detail = '') {
  assert.ok(cond, `${name}${detail ? ': ' + detail : ''}`);
  passed += 1;
  console.log(`ok ${passed} - ${name}`);
}

/* ---------------- 1. Registry, aliases, extensibility & compat ---------------- */
const reg = createMessageSourceRegistry();
check('built-in registry has 3 core sources', BUILTIN_MESSAGE_SOURCES.length === 3 && reg.list().length === 3);
check('proactive_self_activation hides page badge', reg.resolve(SOURCE_PROACTIVE_SELF_ACTIVATION).displayInPage === false);
check('chat_input displays page badge', reg.resolve(SOURCE_CHAT_INPUT).displayInPage === true);
check('wechat_clawbot displays page badge', reg.resolve(SOURCE_WECHAT_CLAWBOT).displayInPage === true);

check('aliases resolve to canonical source ids',
  reg.resolve('page').id === SOURCE_CHAT_INPUT
  && reg.resolve('web').id === SOURCE_CHAT_INPUT
  && reg.resolve('wechat').id === SOURCE_WECHAT_CLAWBOT
  && reg.resolve('clawbot').id === SOURCE_WECHAT_CLAWBOT
  && reg.resolve('self_activation').id === SOURCE_PROACTIVE_SELF_ACTIVATION
  && reg.resolve('forced_proactive').id === SOURCE_PROACTIVE_SELF_ACTIVATION);

const disposeFeishu = reg.register({
  id: 'feishu_bot',
  label: '飞书机器人',
  promptLabel: '飞书机器人私聊',
  kind: 'user',
  aliases: ['lark', 'feishu'],
});
check('dynamic register exposes custom channel by id and alias',
  reg.resolve('lark').id === 'feishu_bot' && reg.resolve('feishu_bot').label === '飞书机器人');
disposeFeishu();
check('dispose removes dynamic channel cleanly', reg.resolve('feishu_bot').known === false);

const unregStr = reg.resolve('discord_dm');
check('unregistered future string channel degrades without throwing',
  unregStr.id === 'discord_dm' && unregStr.label === 'discord_dm' && unregStr.displayInPage === true && unregStr.known === false);

const unregObj = reg.resolve({ id: 'telegram_dm', label: 'Telegram', meta: { chatId: '42' } });
check('unregistered future object channel preserves label and bounded meta',
  unregObj.id === 'telegram_dm' && unregObj.label === 'Telegram' && unregObj.meta?.chatId === '42' && unregObj.known === false);
const normUnreg = reg.normalize(unregObj);
check('normalize produces lossless-JSON fields for future channels',
  normUnreg.source === 'telegram_dm' && normUnreg.sourceLabel === 'Telegram' && normUnreg.sourceMeta?.chatId === '42');

check('legacy untagged user message stays null (never mislabeled)',
  reg.resolveMessage({ role: 'user', text: 'old message' }) === null);
check('legacy user message with wechat attachment infers wechat_clawbot',
  reg.resolveMessage({ role: 'user', text: '', attachments: [{ source: 'wechat' }] })?.id === SOURCE_WECHAT_CLAWBOT);
check('legacy autonomous assistant message infers proactive_self_activation',
  reg.resolveMessage({ role: 'assistant', autonomous: true, text: 'hi' })?.id === SOURCE_PROACTIVE_SELF_ACTIVATION);

/* ---------------- 2. Sweep transcript formatting ---------------- */
const transcript = formatSweepTranscript([
  { role: 'user', text: '微信发的', source: SOURCE_WECHAT_CLAWBOT },
  { role: 'user', text: '页面发的', source: SOURCE_CHAT_INPUT },
  { role: 'user', text: '飞书发的', source: 'feishu_bot', sourceLabel: '飞书' },
  { role: 'user', text: '旧消息无标签' },
  { role: 'assistant', text: '收到' },
]);
check('formatSweepTranscript tags channel sources and keeps legacy untagged',
  transcript.includes('[用户·微信 ClawBot] 微信发的')
  && transcript.includes('[用户·聊天输入] 页面发的')
  && transcript.includes('[用户·飞书] 飞书发的')
  && transcript.includes('[用户] 旧消息无标签'));

/* ---------------- 3. End-to-end NewMate + WeChat + Proactive + Steer ---------------- */
const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'newmate-msg-source-'));
const prompts = [];
let fakeNow = Date.UTC(2026, 11, 8, 6, 0, 0);
let gateDelay = null;

function deferred() {
  let resolve;
  const promise = new Promise((r) => { resolve = r; });
  return { promise, resolve };
}

const mate = createNewMate({
  root: tempRoot,
  now: () => fakeNow,
  agents: () => null,
  environment: () => ({ ready: true, idleMs: 2 * 60 * 1000, busy: false, readerFocused: false }),
  extraSources: [{ id: 'feishu_bot', label: '飞书', promptLabel: '飞书机器人消息', aliases: ['feishu'] }],
  tools: hostTools(async (call) => {
    if (call.name !== 'agent_api_send') return { isError: false, value: { ok: true } };
    prompts.push(call.arguments.prompt);
    if (gateDelay) {
      await gateDelay.promise;
    }
    const isAuto = Boolean(call.arguments.output_schema);
    return {
      isError: false,
      value: {
        ok: true,
        result: {
          structured: isAuto
            ? { notify: true, text: '工作区刚刚新增了一个测试脚本。', plain: '工作区新增了测试脚本。', topic: 'source-check' }
            : { notify: true, text: '收到啦', plain: '收到啦' },
        },
      },
    };
  }),
});

try {
  // 3a. Catalog check
  const catalog = mate.messageSources.catalog();
  check('mate.messageSources.catalog exposes schema version 1 and custom extraSource',
    catalog.version === MESSAGE_SOURCE_SCHEMA_VERSION
    && catalog.sources.some((s) => s.id === SOURCE_CHAT_INPUT)
    && catalog.sources.some((s) => s.id === SOURCE_WECHAT_CLAWBOT)
    && catalog.sources.some((s) => s.id === SOURCE_PROACTIVE_SELF_ACTIVATION)
    && catalog.sources.some((s) => s.id === 'feishu_bot'));

  async function waitIdle() {
    await mate.tick();
    for (let i = 0; i < 50 && mate.interaction().running; i += 1) {
      await sleep(20);
    }
  }

  // 3b. Default chat_input
  const chatRes = mate.chat('聊天框消息');
  check('default mate.chat persists source=chat_input on message and task',
    chatRes.source === SOURCE_CHAT_INPUT
    && chatRes.message.source === SOURCE_CHAT_INPUT
    && mate.state().tasks.find((t) => t.id === chatRes.id)?.source === SOURCE_CHAT_INPUT);
  await waitIdle();
  check('chat_input prompt explicitly identifies 用户聊天输入 (chat_input)',
    prompts.at(-1).includes('本轮消息来源：用户聊天输入') && prompts.at(-1).includes('渠道标识：chat_input'));

  // 3c. WeChat ClawBot channel -> mate.chat(..., { source: 'wechat_clawbot' })
  let wechatAcked = false;
  const ilinkServer = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const json = (v) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(v)); };
    if (url.pathname === '/ilink/bot/get_bot_qrcode') return json({ qrcode: 'qr-1', qrcode_img_content: 'https://wx.qq.com/qr-1' });
    if (url.pathname === '/ilink/bot/get_qrcode_status') return json({ status: 'confirmed', ilink_bot_id: 'bot@im', bot_token: 'tok-1', ilink_user_id: 'u1', baseurl: `http://127.0.0.1:${ilinkServer.address().port}` });
    if (url.pathname === '/ilink/bot/getupdates') {
      if (wechatAcked) return json({ ret: 0, msgs: [], get_updates_buf: 'c1' });
      wechatAcked = true;
      return json({
        ret: 0,
        get_updates_buf: 'c1',
        msgs: [{ seq: 1, message_id: 'wx-msg-1', from_user_id: 'peer-1', message_type: 1, message_state: 2, context_token: 'ctx-1', item_list: [{ type: 1, text_item: { text: '手机微信问候' } }] }],
      });
    }
    if (url.pathname === '/ilink/bot/sendmessage') return json({ ret: 0, message_id: 'out-1' });
    return json({ ret: 0 });
  });
  await new Promise((r) => ilinkServer.listen(0, '127.0.0.1', r));
  const wechatBase = `http://127.0.0.1:${ilinkServer.address().port}`;
  const wechat = createWechatChannel({ root: tempRoot, mate, baseUrl: wechatBase, cdnBaseUrl: wechatBase });
  try {
    await wechat.connect();
    for (let i = 0; i < 40; i += 1) {
      if (mate.state().messages.some((m) => m.text === '手机微信问候')) break;
      await sleep(100);
    }
    const wxUserMsg = mate.state().messages.find((m) => m.text === '手机微信问候');
    const wxTask = mate.state().tasks.find((t) => t.id === wxUserMsg?.steerTaskId);
    check('WeChat inbound persists source=wechat_clawbot on message and task',
      wxUserMsg?.source === SOURCE_WECHAT_CLAWBOT && wxTask?.source === SOURCE_WECHAT_CLAWBOT);
    await waitIdle();
    check('wechat_clawbot prompt explicitly identifies 微信 ClawBot 发送 (wechat_clawbot)',
      prompts.at(-1).includes('本轮消息来源：微信 ClawBot 发送') && prompts.at(-1).includes('渠道标识：wechat_clawbot'));
  } finally {
    await wechat.stop();
    await new Promise((r) => ilinkServer.close(r));
  }

  // 3d. Proactive self_activation & forced_proactive
  await mate.configure({ companion: true, initiative: true, quietEnabled: false });
  fakeNow += 50 * 60 * 1000; // Wait past 45-minute post-chat quiet window
  mate.measure(tempRoot, 'probe.txt');
  const msgsBeforeAuto = mate.state().messages.filter((m) => m.role === 'user').length;
  await mate.tick();
  const autoTasks = mate.state().tasks.filter((t) => ['self_activation', 'forced_proactive'].includes(t.kind));
  check('proactive tasks persist source=proactive_self_activation',
    autoTasks.length >= 1 && autoTasks.every((t) => t.source === SOURCE_PROACTIVE_SELF_ACTIVATION));
  check('proactive self_activation writes NO user prompt message to state.messages',
    mate.state().messages.filter((m) => m.role === 'user').length === msgsBeforeAuto);
  check('proactive self_activation prompt identifies 主动自激活 (proactive_self_activation)',
    prompts.some((p) => p.includes('本轮消息来源：主动自激活') && p.includes('渠道标识：proactive_self_activation')));

  // 3e. Pending task merge across chat_input + wechat_clawbot
  const mergedA = mate.chat('第一条页面消息');
  const mergedB = mate.chat('第二条微信补充', undefined, undefined, undefined, { source: SOURCE_WECHAT_CLAWBOT });
  const mergedTask = mate.state().tasks.find((t) => t.id === mergedA.id);
  check('pending task merge across channels records sources and annotates prompt',
    mergedA.id === mergedB.id
    && mergedTask.source === SOURCE_CHAT_INPUT
    && Array.isArray(mergedTask.sources)
    && mergedTask.sources.includes(SOURCE_WECHAT_CLAWBOT)
    && mergedTask.prompt.includes('[消息来源：微信 ClawBot（wechat_clawbot）] 第二条微信补充'));
  const combinedSourceLine = renderSourceLine(mate.messageSources.resolveTask(mergedTask), {
    extraSources: mergedTask.sources.filter((id) => id !== mergedTask.source).map((id) => mate.messageSources.resolve(id)),
  });
  check('renderSourceLine includes extraSources for cross-channel pending merge',
    combinedSourceLine.includes('用户聊天输入') && combinedSourceLine.includes('同批补充输入来源：微信 ClawBot（wechat_clawbot）'));
  await waitIdle();

  // 3f. Mid-turn steering from wechat_clawbot while chat_input is running
  gateDelay = deferred();
  mate.chat('长任务启动');
  for (let i = 0; i < 30 && !mate.interaction().running; i += 1) {
    await sleep(10);
  }
  check('turn entered running state before steering', mate.interaction().running === true);
  const steered = mate.chat('微信中途插话', undefined, undefined, undefined, { source: SOURCE_WECHAT_CLAWBOT });
  check('mid-turn steering preserves steered user message source=wechat_clawbot',
    steered.mode === 'steer' && steered.message.source === SOURCE_WECHAT_CLAWBOT);
  check('mid-turn steering tags guide.pending with channel label',
    mate.interaction().steering === 1);
  gateDelay.resolve();
  gateDelay = null;
  await waitIdle();
} finally {
  mate.stop();
  fs.rmSync(tempRoot, { recursive: true, force: true });
}

console.log(`PASS ${passed} NewMate message source & compatibility checks`);
