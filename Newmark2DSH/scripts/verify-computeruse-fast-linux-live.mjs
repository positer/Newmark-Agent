// Live real-machine acceptance on Linux X11 (Xvfb) for `computer_use_fast`.
// Drives `scripts/lib/linux-desktop-fixture.py` inside an isolated private Xvfb
// via real `createComputerUse()` + `createFastComputerUseTool()` + `publicDesktopTool()`.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as pause } from 'node:timers/promises';
import { createComputerUse } from '../packages/newmark-core/components/computeruse/component.js';
import { createFastComputerUseTool } from '../packages/newmark-core/components/computeruse/lib/fast-cu.js';
import { publicDesktopTool } from '../packages/newmark-core/components/computeruse/lib/public-desktop.js';
import { stopAll } from '../packages/newmark-core/components/computeruse/lib/linux.js';

if (process.platform !== 'linux') {
  console.log('SKIP: verify-computeruse-fast-linux-live.mjs requires Linux');
  process.exit(0);
}

const here = path.dirname(fileURLToPath(import.meta.url));
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cu-fast-linux-live-'));
const stateFile = path.join(root, 'app.json');
const fixture = path.join(here, 'lib/linux-desktop-fixture.py');

let passed = 0;
const check = (name, ok, detail = '') => {
  assert.ok(ok, name + (detail ? ': ' + detail : ''));
  passed++;
  console.log(`ok ${passed} - ${name}`);
};

const core = createComputerUse({ root: path.join(root, 'cu-root'), captionDir: path.join(root, 'captures') });
const [rawTool] = core.tools(false);
const mockCtx = {
  get(key) {
    if (key === 'llm') {
      return { async resolveModelInfo(provider, id) { return { provider, id, inputModalities: ['image'] }; } };
    }
    if (key === 'attachments') {
      return {
        async saveImages(list) {
          for (const item of list) assert.equal(item.data.toString('ascii', 1, 4), 'PNG');
          return list.map((item, idx) => ({ id: 'linux-att-' + idx, size: item.data.length }));
        },
      };
    }
    return undefined;
  },
};

const fast = publicDesktopTool(createFastComputerUseTool({ desktopTool: rawTool, ctx: mockCtx }), mockCtx);
const execCtx = { agent: { session: { id: 'linux-fast-live' }, options: { provider: 'test', model: 'vision' } } };

let held = false;
try {
  const start = await fast.execute({
    op: 'takeover_start',
    desktop_mode: 'virtual',
    desktop: 'hidden',
    launch: 'python3 ' + JSON.stringify(fixture) + ' ' + JSON.stringify(stateFile),
  }, execCtx);
  check('Linux virtual hidden takeover_start starts Xvfb and launches fixture', start.ok === true, JSON.stringify(start));
  held = true;

  for (let i = 0; i < 60 && !fs.existsSync(stateFile); i++) await pause(100);
  assert.ok(fs.existsSync(stateFile), 'Linux desktop fixture did not write app.json');
  const readState = () => JSON.parse(fs.readFileSync(stateFile, 'utf8'));
  const windowHandle = String(readState().xid);

  // Wait for window manager/X11 enumeration
  let listed = null;
  for (let i = 0; i < 30; i++) {
    listed = await fast.execute({ op: 'windows', desktop_mode: 'virtual' }, execCtx);
    if (listed.ok && (listed.applications || []).some((w) => String(w.window_handle || w.handle) === windowHandle)) break;
    await pause(100);
  }
  check('Linux windows enumerates fixture XID on isolated Xvfb',
    Boolean(listed?.ok && (listed.applications || []).some((w) => Number(w.window_handle || w.handle) === Number(windowHandle))),
    JSON.stringify(listed));

  const obs1 = await fast.execute({ op: 'observe', desktop_mode: 'virtual', window_handle: windowHandle, vision: true }, execCtx);
  check('Linux observe captures live PNG + attachment',
    obs1.ok === true && Boolean(obs1.image_path) && fs.existsSync(obs1.image_path) && Boolean(obs1.image_attachment?.size),
    JSON.stringify({ ok: obs1.ok, path: obs1.image_path, att: obs1.image_attachment, err: obs1.error }));

  const obsDedup = await fast.execute({ op: 'observe', desktop_mode: 'virtual', window_handle: windowHandle, frame: obs1.frame }, execCtx);
  check('Linux observe deduplicates unchanged frame', obsDedup.ok === true && obsDedup.changed === false, JSON.stringify(obsDedup));

  const applied = await fast.execute({
    op: 'apply',
    desktop_mode: 'virtual',
    window_handle: windowHandle,
    clicks: [{ x: 0.4, y: 0.4 }],
  }, execCtx);
  await pause(150);
  check('Linux apply scaled normalized click reaches X11 fixture',
    applied.ok === true && readState().clicks === 1, JSON.stringify({ applied, state: readState() }));

  const acted = await fast.execute({
    op: 'act',
    desktop_mode: 'virtual',
    window_handle: windowHandle,
    plan: 'key a\ndone',
  }, execCtx);
  await pause(150);
  check('Linux act key reaches X11 fixture',
    acted.ok === true && readState().keys >= 1, JSON.stringify({ acted, state: readState() }));

  const statusRes = await fast.execute({ op: 'raw', desktop_mode: 'virtual', action: 'mode_report' }, execCtx);
  check('Linux raw mode_report sees active virtual lease', statusRes.ok === true, JSON.stringify(statusRes));

  const stop = await fast.execute({ op: 'takeover_stop', desktop_mode: 'virtual' }, execCtx);
  check('Linux takeover_stop cleanly tears down Xvfb and fixture', stop.ok === true, JSON.stringify(stop));
  held = false;

  console.log(`PASS ${passed} Linux Xvfb live computer_use_fast acceptance checks`);
} finally {
  if (held) await fast.execute({ op: 'takeover_stop', desktop_mode: 'virtual' }, execCtx).catch(() => {});
  stopAll();
  fs.rmSync(root, { recursive: true, force: true });
}
