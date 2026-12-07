import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createNewMate, UNIFIED_THREAD_ID } from '../packages/newmark-core/components/newmate/component.js';
import { hostTools } from './lib/host-call.mjs';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'newmate-chat-'));
let time = 10000000, checks = 0;
const check = (name, value) => { assert.ok(value, name); console.log(`ok ${++checks} - ${name}`); };

fs.mkdirSync(path.join(root, 'newMate'));
const legacy = {
  schema: 2,
  activeThreadId: 'thread-2',
  threads: [
    { id: 'thread-1', title: '较早一段', created: 100, updated: 200, archived: true },
    { id: 'thread-2', title: '当前这段', created: 300, updated: 400, archived: false },
  ],
  messages: [
    { id: 'old-2', threadId: 'thread-2', role: 'assistant', text: '较晚的历史', at: 350 },
    { id: 'old-1', threadId: 'thread-1', role: 'user', text: '原有历史', at: 123 },
  ],
  tasks: [],
  measurements: {},
  lastResponse: 0,
};
fs.writeFileSync(path.join(root, 'newMate/state.json'), JSON.stringify(legacy));

const notices = [], switches = [], prompts = [];
const mate = createNewMate({
  root,
  now: () => time,
  agents: () => null,
  onNotify: async m => notices.push(m),
  onCompanion: async v => switches.push(v),
  tools: hostTools(async call => {
    prompts.push(call.arguments.prompt);
    if (call.arguments.output_schema) {
      return {
        isError: false,
        value: {
          ok: true,
          result: {
            structured: {
              summary: '全量扫掠摘要：保留核心记忆与近期焦点。',
              shortMemoryActions: ['巩固临时焦点'],
              coreMemoryActions: ['保持长期原则'],
              memoryLabActions: ['归档边缘知识'],
              openThreads: [],
            },
          },
        },
      };
    }
    return { isError: false, value: { ok: true, result: { output: '独立回复' } } };
  }),
});

const migrated = mate.state();
check(
  'legacy multi-thread messages migrate losslessly into one unified chronological history',
  migrated.schema === 3 &&
    migrated.activeThreadId === UNIFIED_THREAD_ID &&
    migrated.threads.length === 1 &&
    migrated.messages.length === 2 &&
    migrated.messages[0].text === '原有历史' &&
    migrated.messages[1].text === '较晚的历史' &&
    migrated.messages.every(m => m.threadId === UNIFIED_THREAD_ID),
);
check('companion defaults off', migrated.settings.companion === false);
await assert.rejects(mate.message('主动提醒')); checks++;
check('disabled measurement spends nothing', mate.measure(root, 'test.txt') === undefined && mate.state().tasks.length === 0);

mate.chat('第一段对话');
await mate.tick();
check(
  'the prompt states the run time and the user message time as LOCAL stamps with an offset',
  /当前时间：\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2} [+-]\d{2}:\d{2}/.test(prompts[0]) &&
    /最后一条用户消息发送于：\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2} [+-]\d{2}:\d{2}/.test(prompts[0]) &&
    !/当前时间：\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d+Z/.test(prompts[0]),
);

const late = createNewMate({
  root: path.join(root, 'late'),
  now: () => time,
  agents: () => null,
  tools: hostTools(async call => {
    latePrompt = call.arguments.prompt;
    return { isError: false, value: { ok: true, result: { output: '好' } } };
  }),
});
let latePrompt = '';
late.chat('五分钟后才轮到我');
time += 5 * 60000;
await late.tick();
check(
  'a delayed run quotes the user message time, not the run time, for "你发消息时"',
  /当前时间：(\d{4}-\d{2}-\d{2} \d{2}:\d{2})/.test(latePrompt) &&
    /最后一条用户消息发送于：(\d{4}-\d{2}-\d{2} \d{2}:\d{2})/.test(latePrompt) &&
    RegExp.$1 !== '',
);
late.stop();

// Unified timeline refreshContext replaces thread creation/selection
check('thread-splitting APIs are removed in unified history mode', mate.createThread === undefined && mate.selectThread === undefined && mate.archiveThread === undefined);
const refreshRes = await mate.refreshContext({ reason: 'manual_refresh', source: 'user' });
check('manual refresh sweeps memory and opens a new context epoch without deleting visible history', refreshRes.ok === true && mate.state().messages.some(m => m.text === '第一段对话') && mate.state().contextEpoch.id >= 2 && mate.state().contextEpochs.length >= 1);
prompts.length = 0;
mate.chat('第二段对话');
await mate.tick();
check('fresh epoch excludes pre-refresh chat turns from model history while carrying sweep summary and keeping full timeline readable', !prompts[0].includes('第一段对话') && prompts[0].includes('全量扫掠摘要') && mate.state().messages.some(m => m.text === '第一段对话') && mate.state().messages.some(m => m.text === '第二段对话'));

await mate.configure({ companion: true });
await mate.message('主动通知', { id: 'notice-one' });
await mate.message('主动通知', { id: 'notice-one' });
check('proactive message and notification deduplicate together', notices.length === 1 && mate.state().messages.filter(m => m.id === 'notice-one').length === 1);
check('proactive message is marked unread in the unified timeline', mate.state().messages.at(-1).proactive && mate.state().messages.at(-1).unread && mate.state().messages.at(-1).threadId === UNIFIED_THREAD_ID);

time += 31 * 60000;
mate.markRead(UNIFIED_THREAD_ID, true);
await mate.message('正在阅读时发消息', { id: 'notice-two' });
check('focused page declaration reaches the native notification gate', notices.length === 2 && notices.at(-1).readerUntil > time && mate.state().messages.at(-1).text === '正在阅读时发消息');

time += 31 * 60000;
await mate.configure({ notifications: false });
await mate.message('通知关闭仍收消息', { id: 'notice-three' });
check('system notification switch preserves desktop bubbles and messages', notices.length === 3 && notices.at(-1).system === false && mate.state().messages.at(-1).text === '通知关闭仍收消息');

time += 31 * 60000;
mate.presence(true, 'active-window', 1);
mate.presence(false, 'background-window', 1);
await mate.message('多窗口焦点检查', { id: 'notice-four' });
check('background windows cannot clear the active NewMate page declaration', notices.at(-1).readerUntil > time);

time += 31 * 60000;
mate.presence(false, 'active-window', 3);
mate.presence(true, 'active-window', 2);
await mate.message('过时请求检查', { id: 'notice-five' });
check('stale focus requests cannot re-enable a page after blur', notices.at(-1).readerUntil <= time);

await mate.configure({ companion: false });
await assert.rejects(mate.message('关闭后主动提醒')); checks++;
check('companion lifecycle receives both switch states', switches.join(',') === 'true,false');

const pending = mate.chat('待完成');
mate.stop();
const restored = createNewMate({ root, agents: () => null, tools: { execute() { throw Error('no model call expected'); } } });
check('unified timeline, context epochs, preferences, messages and pending task survive restart', restored.state().threads.length === 1 && restored.state().messages.some(m => m.text === '原有历史') && restored.state().contextEpochs.length >= 1 && restored.state().contextEpoch.id >= 2 && restored.state().settings.companion === false && restored.state().tasks.some(t => t.id === pending.id));
restored.stop();

const bubbleNotices = [];
const bubbleOnly = createNewMate({ root: path.join(root, 'bubble-only'), now: () => time, tools: {}, agents: () => null, onNotify: async m => bubbleNotices.push(m) });
await bubbleOnly.configure({ companion: true, notifications: true });
check('legacy notifications=true cannot re-enable NewMate Windows notifications', bubbleOnly.state().settings.notifications === false);
await bubbleOnly.message('完整消息仍会保存');
check('bubble-only delivery retains full messages and forces system=false', bubbleNotices[0].system === false && bubbleOnly.state().messages.at(-1).text === '完整消息仍会保存');
bubbleOnly.stop();
console.log(`PASS ${checks} NewMate unified history, preferences and proactive message checks`);
