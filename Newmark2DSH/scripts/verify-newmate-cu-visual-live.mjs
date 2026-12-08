// Run explicitly against a local desktop startup log. Sends two read-only test
// prompts through NewMate's normal user-facing entry and leaves their timeline receipts.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const logFile = process.argv[2];
assert.ok(logFile, 'Provide the DSH desktop stdout log from this boot');
const launch = fs.readFileSync(logFile, 'utf8').match(/dsh web: (http:\/\/127\.0\.0\.1:\d+\/\?token=[A-Za-z0-9_-]+)/);
assert.ok(launch, 'The desktop did not publish a loopback startup URL');
const origin = new URL(launch[1]).origin;
const session = await fetch(launch[1], { redirect: 'manual' });
const cookie = session.headers.getSetCookie().map(line => line.split(';', 1)[0]).join('; ');
assert.ok(cookie, 'The desktop did not issue a session cookie');
await session.body?.cancel();
const endpoint = '/newmark-newmate';
async function request(route, body) {
  const res = await fetch(origin + route, {
    headers: { cookie, ...(body ? { 'content-type': 'application/json', 'x-newmark-newmate': '1' } : {}) },
    ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(6000),
  });
  assert.ok(res.ok, `${route} HTTP ${res.status}`);
  return res.json();
}

const overlayDir = path.join(os.tmpdir(), 'newmark2dsh-computer-use', 'overlay');
function overlayWindows() {
  try {
    return fs.readdirSync(overlayDir).filter(name => /^newmark-cu-takeover-status-.*\.json$/.test(name)).flatMap(name => {
      try {
        const status = JSON.parse(fs.readFileSync(path.join(overlayDir, name), 'utf8').replace(/^\uFEFF/, ''));
        if (!status.hwnd || !status.pid || !status.ws_ex_topmost) return [];
        process.kill(status.pid, 0);
        return [{ pid: status.pid, hwnd: status.hwnd, clickThrough: status.ws_ex_transparent === true }];
      } catch { return []; }
    });
  } catch { return []; }
}

async function run(text, expected) {
  const existing = new Set(overlayWindows().map(({ hwnd }) => hwnd));
  const chat = await request(endpoint, { action: 'chat', text });
  assert.ok(chat.id && chat.mode === 'start', 'Live probe requires an idle NewMate');
  const visible = new Map();
  let petDuring = null;
  let loop;
  let result;
  const deadline = Date.now() + 150000;
  while (Date.now() < deadline) {
    const [panel, pet] = await Promise.all([request(endpoint + '/loop'), request(endpoint + '/events')]);
    loop = panel.agentLoop;
    if (loop.runId === chat.id) {
      for (const window of overlayWindows()) {
        if (existing.has(window.hwnd)) continue;
        const prior = visible.get(window.hwnd);
        visible.set(window.hwnd, { ...window, duringTool: prior?.duringTool === true || loop.currentTool === expected });
      }
      if (pet.running && pet.window?.cu && pet.window.outline_active) {
        petDuring = { pid: pet.pid, hwnd: pet.window.hwnd, targetDesktop: pet.window.desktop, outline: true };
      }
      if (!loop.running && ['done', 'failed', 'interrupted'].includes(loop.phase)) {
        result = (await request(endpoint)).tasks.find(task => task.id === chat.id);
        break;
      }
    }
    await sleep(100);
  }
  const lateDeadline = Date.now() + 6000;
  let after;
  do {
    const pet = await request(endpoint + '/events');
    after = { ringGone: !overlayWindows().some(({ hwnd }) => visible.has(hwnd)), outlineGone: pet.window?.outline_active !== true };
    if (after.ringGone && after.outlineGone) break;
    await sleep(125);
  } while (Date.now() < lateDeadline);
  const events = loop?.events.filter(event => /^tool_execution_/.test(event.type))
    .map(event => ({ type: event.type, tool: event.tool, isError: Boolean(event.isError ?? event.is_error), code: event.error?.code }));
  const evidence = { expected, taskId: chat.id, result: result?.status, error: result?.error, events, overlay: [...visible.values()], petDuring, after };
  console.log(JSON.stringify(evidence));
  assert.equal(result?.status, 'completed');
  assert.ok(events?.some(event => event.type === 'tool_execution_end' && event.tool === expected && !event.isError));
  assert.ok(expected === 'cua_run_code'
    ? evidence.overlay.some(window => window.clickThrough && window.duringTool) : petDuring?.outline);
  assert.ok(after.ringGone && after.outlineGone);
}

const state = await request(endpoint);
assert.ok(!state.tasks.some(task => ['pending', 'running'].includes(task.status)), 'Wait for existing NewMate work to finish');
const only = process.argv[3];
if (!only || only === 'official') await run('【本机CU回归·官方】用户明确请求执行官方桌面CU的一次只读验证。必须实际调用 cua_run_code，参数 code 为 const apps = await cua.listApps(); inspect(apps.length);。只读取数量，不列出应用名称，不截图，不发送输入。若工具拒绝，请如实报告。完成后回复官方只读检查结果。', 'cua_run_code');
if (!only || only === 'builtin') await run('【本机CU回归·内置】用户明确请求验证内置 computer_use 的独立空桌面。请调用 computer_use action=takeover_start、mouse_mode=virtual、desktop=hidden，不填 launch。然后用 computer_use action=app_list 查看空桌面，不启动程序、不使用官方CU、不发送输入。最后调用 computer_use action=takeover_stop、mouse_mode=virtual 并报告结果。', 'computer_use');
