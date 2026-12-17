// Live real-machine acceptance on Windows for `computer_use_fast` across BOTH modes:
//   1. desktop_mode: "real"    (physical Windows GUI + real witness events + sweep + cursor restore)
//   2. desktop_mode: "virtual" (isolated hidden desktop + launch_windows[0].handle + PNG vision attachment + frame dedup + clean teardown)
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createComputerUse } from '../packages/newmark-core/components/computeruse/component.js';
import { createFastComputerUseTool } from '../packages/newmark-core/components/computeruse/lib/fast-cu.js';
import { publicDesktopTool } from '../packages/newmark-core/components/computeruse/lib/public-desktop.js';
import { stopAll } from '../packages/newmark-core/components/computeruse/lib/win32.js';

if (process.platform !== 'win32') {
  console.log('SKIP: verify-computeruse-fast-win32-live.mjs requires Windows');
  process.exit(0);
}

const here = path.dirname(fileURLToPath(import.meta.url));
const session = fs.mkdtempSync(path.join(os.tmpdir(), 'cu-fast-win32-live-'));
const hiddenSession = path.join(session, 'hidden-witness');
fs.mkdirSync(hiddenSession, { recursive: true });

let passed = 0;
const check = (name, ok, detail = '') => {
  assert.ok(ok, name + (detail ? ': ' + detail : ''));
  passed++;
  console.log(`ok ${passed} - ${name}`);
};

function buildWitness() {
  const binDir = path.join(session, 'bin');
  fs.mkdirSync(binDir, { recursive: true });
  const exe = path.join(binDir, 'cu-witness.exe');
  const csc = path.join(process.env.WINDIR || 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe');
  const compiler = spawnSync(csc, [
    '/nologo', '/target:winexe', '/platform:x64',
    '/r:System.Windows.Forms.dll', '/r:System.Drawing.dll', '/r:System.Web.Extensions.dll',
    '/out:' + exe, path.join(here, 'lib/cu-witness.cs'),
  ], { encoding: 'utf8' });
  if (compiler.status !== 0) {
    throw new Error('Witness compile failed: ' + (compiler.stdout || compiler.stderr || '').slice(0, 400));
  }
  return exe;
}

const readEvents = (dir) => {
  const p = path.join(dir, 'events.jsonl');
  if (!fs.existsSync(p)) return [];
  return fs.readFileSync(p, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line));
};

const exe = buildWitness();
const hybridOnly = process.argv.includes('--hybrid-only');
const witness = spawn(exe, [session], { stdio: 'ignore',
  env: { ...process.env, NEWMARK_WITNESS_FORM: hybridOnly ? '1' : '0' } });
const statusPath = path.join(session, 'status.json');
for (let i = 0; i < 80 && !fs.existsSync(statusPath); i++) {
  await new Promise((r) => setTimeout(r, 150));
}
assert.ok(fs.existsSync(statusPath), 'Real witness did not start');
const status = JSON.parse(fs.readFileSync(statusPath, 'utf8'));
const realHwnd = '0x' + Number(status.hwnd).toString(16).toUpperCase();
const editorHwnd = '0x' + Number(status.editor_hwnd).toString(16).toUpperCase();

const core = createComputerUse({ root: path.join(session, 'cu-root'), captionDir: path.join(session, 'captures') });
const [rawDesktopTool] = core.tools(false);
const savedAttachments = [];
const mockCtx = {
  get(key) {
    if (key === 'llm') {
      return { async resolveModelInfo(provider, id) { return { provider, id, inputModalities: ['image'] }; } };
    }
    if (key === 'attachments') {
      return {
        async saveImages(list) {
          for (const item of list) {
            assert.equal(item.data.toString('ascii', 1, 4), 'PNG');
            savedAttachments.push(item.data.length);
          }
          return list.map((item, idx) => ({ id: 'att-' + idx, size: item.data.length }));
        },
      };
    }
    return undefined;
  },
};

const fast = publicDesktopTool(createFastComputerUseTool({ desktopTool: rawDesktopTool, ctx: mockCtx }), mockCtx);
const execCtx = { agent: { session: { id: 'win32-fast-live' }, options: { provider: 'test', model: 'vision' } } };

let realHeld = false;
let virtualHeld = false;
try {
  if (hybridOnly) {
    const opts = { op: 'use', window_handle: realHwnd, hybrid: true };
    const read = await fast.execute(opts, execCtx);
    check('rich form omits image attachments', read.ok && read.perception?.reason === 'structured'
      && !read.image_path && !savedAttachments.length, JSON.stringify([read.perception, read.tree, read.error]));
    const miss = await fast.execute({ ...opts, query: 'never-in-this-form-119022' }, execCtx);
    check('missing target restores grid and public PNG attachment',
      miss.perception?.reason === 'query_miss' && miss.image_attachment && miss.pixel_grid, JSON.stringify(miss.perception));
    const stale = await fast.execute({ ...opts, plan: 'click 10 10', frame: 'obsolete' }, execCtx);
    check('obsolete coordinates never dispatch', stale.status === 'stale' && stale.metrics.dispatched === 0);
  } else {
  // === Phase 1: desktop_mode: "real" against live WinForms witness ===
  const rStart = await fast.execute({ op: 'takeover_start', desktop_mode: 'real' }, execCtx);
  check('real takeover_start grants physical lease', rStart.ok === true && rStart.takeover === true, JSON.stringify(rStart));
  realHeld = true;

  const rWin = await fast.execute({ op: 'windows', desktop_mode: 'real' }, execCtx);
  check('real windows lists live witness window',
    rWin.ok === true && (rWin.applications || []).some((w) => /Newmark CU Witness/.test(w.title || '')));

  const rObs1 = await fast.execute({ op: 'observe', desktop_mode: 'real', window_handle: realHwnd, vision: true }, execCtx);
  check('real observe (vision:true) returns frame, controls and PNG attachment',
    rObs1.ok === true && Boolean(rObs1.frame) && Boolean(rObs1.image_path) && fs.existsSync(rObs1.image_path) && Boolean(rObs1.image_attachment?.size),
    JSON.stringify({ ok: rObs1.ok, frame: rObs1.frame, att: rObs1.image_attachment, err: rObs1.error }));

  const rObsDedup = await fast.execute({ op: 'observe', desktop_mode: 'real', window_handle: realHwnd, frame: rObs1.frame }, execCtx);
  check('real observe with identical frame deduplicates unchanged tree',
    rObsDedup.ok === true && rObsDedup.changed === false && rObsDedup.tree === undefined, JSON.stringify(rObsDedup));

  const beforeClicks = readEvents(session).length;
  const rApply = await fast.execute({
    op: 'apply',
    desktop_mode: 'real',
    window_handle: realHwnd,
    clicks: [{ x: 0.5, y: 0.5 }],
  }, execCtx);
  const rAct = await fast.execute({
    op: 'act',
    desktop_mode: 'real',
    window_handle: realHwnd,
    plan: 'key ctrl+a\ntype fast-real-ok\nkey esc\ndone',
  }, execCtx);
  await new Promise((r) => setTimeout(r, 300));
  const realEvents = readEvents(session).slice(beforeClicks);
  const packetDownCount = realEvents.filter((e) => e.kind === 'keydown' && e.key === 'Packet').length;
  check('real apply batched clicks + act key/type physically land on witness events.jsonl',
    rApply.ok === true && rAct.ok === true
    && realEvents.some((e) => e.kind === 'canvas_click')
    && realEvents.some((e) => e.kind === 'keydown' && e.key === 'A')
    && realEvents.some((e) => e.kind === 'keydown' && e.key === 'Escape')
    && (packetDownCount === 'fast-real-ok'.length || realEvents.some((e) => e.kind === 'editor' && String(e.text || '').includes('fast-real-ok'))),
    JSON.stringify({ applyOk: rApply.ok, actOk: rAct.ok, err: rApply.error || rAct.error, packetDownCount, sampleEvents: realEvents.slice(0, 8) }));

  const rSweep = await fast.execute({
    op: 'raw',
    desktop_mode: 'real',
    action: 'sweep',
    x: status.form.split(',').map(Number)[0] + 400,
    y: status.form.split(',').map(Number)[1] + 300,
    direction: 'up',
    speed: 600,
    duration_ms: 200,
    button: 'left',
  }, execCtx);
  check('real raw sweep succeeds and restores cursor', rSweep.ok === true && rSweep.cursor_restored === true, JSON.stringify(rSweep));

  const rStop = await fast.execute({ op: 'takeover_stop', desktop_mode: 'real' }, execCtx);
  check('real takeover_stop releases physical lease cleanly', rStop.ok === true, JSON.stringify(rStop));
  realHeld = false;

  // === Phase 2: desktop_mode: "virtual" (hidden desktop + launch + auto_takeover + manual lifecycle) ===
  const launchCmd = `${exe} ${hiddenSession}`;
  const vStart = await fast.execute({
    op: 'takeover_start',
    desktop_mode: 'virtual',
    desktop: 'hidden',
    launch: launchCmd,
  }, execCtx);
  check('virtual hidden desktop takeover_start launches isolated witness cleanly',
    vStart.ok === true && vStart.takeover === true && Boolean(vStart.hidden_desktop?.desktop_name), JSON.stringify(vStart));
  virtualHeld = true;

  const hiddenStatusPath = path.join(hiddenSession, 'status.json');
  for (let i = 0; i < 80 && !fs.existsSync(hiddenStatusPath); i++) {
    await new Promise((r) => setTimeout(r, 150));
  }
  assert.ok(fs.existsSync(hiddenStatusPath), 'Hidden witness did not become ready');
  const hiddenStatus = JSON.parse(fs.readFileSync(hiddenStatusPath, 'utf8'));
  const hiddenHwnd = '0x' + Number(hiddenStatus.hwnd).toString(16).toUpperCase();

  const vObs = await fast.execute({ op: 'observe', desktop_mode: 'virtual', window_handle: hiddenHwnd, vision: true }, execCtx);
  check('virtual hidden observe captures isolated window as PNG with attachment',
    vObs.ok === true && Boolean(vObs.frame) && Boolean(vObs.image_path) && fs.existsSync(vObs.image_path) && Boolean(vObs.image_attachment?.size),
    JSON.stringify({ ok: vObs.ok, path: vObs.image_path, att: vObs.image_attachment, err: vObs.error }));

  const beforeHidden = readEvents(hiddenSession).length;
  const vBatch = await fast.execute({
    op: 'apply',
    desktop_mode: 'virtual',
    window_handle: hiddenHwnd,
    clicks: [{ x: 0.5, y: 0.5 }],
  }, execCtx);
  const vKey = await fast.execute({
    op: 'act',
    desktop_mode: 'virtual',
    window_handle: hiddenHwnd,
    plan: 'type fast-hidden-ok\nkey esc\ndone',
  }, execCtx);
  await new Promise((r) => setTimeout(r, 300));
  const hiddenEvents = readEvents(hiddenSession).slice(beforeHidden);
  check('virtual hidden apply clicks + act type/key arrive inside isolated witness events.jsonl',
    vBatch.ok === true && vKey.ok === true
    && hiddenEvents.some((e) => e.kind === 'keydown' && e.key === 'Escape')
    && hiddenEvents.some((e) => e.kind === 'editor' && String(e.text || '').includes('fast-hidden-ok')),
    JSON.stringify({ batchOk: vBatch.ok, batchErr: vBatch.error, keyOk: vKey.ok, keyErr: vKey.error, events: hiddenEvents.slice(0, 8) }));

  const vStop = await fast.execute({ op: 'takeover_stop', desktop_mode: 'virtual' }, execCtx);
  check('virtual hidden takeover_stop tears down desktop and spawned processes cleanly',
    vStop.ok === true && vStop.hidden_desktop?.all_processes_gone !== false, JSON.stringify(vStop));
  virtualHeld = false;

  // Phase 3: auto_takeover one-shot virtual hidden batch
  const autoRes = await fast.execute({
    op: 'apply',
    desktop_mode: 'virtual',
    auto_takeover: true,
    launch: launchCmd,
    clicks: [{ x: 0.5, y: 0.5 }],
    observe_after: true,
    vision: true,
  }, execCtx);
  check('virtual apply with auto_takeover + launch_windows[0].handle + observe_after cleans up automatically',
    autoRes.ok === true && autoRes.observation_ok === true && !core.leaseView().held, JSON.stringify({ ok: autoRes.ok, err: autoRes.error, held: core.leaseView().held }));

  console.log(`PASS ${passed} Windows real + virtual hidden live computer_use_fast acceptance checks`);
  }
} finally {
  if (realHeld) await fast.execute({ op: 'takeover_stop', desktop_mode: 'real' }, execCtx).catch(() => {});
  if (virtualHeld) await fast.execute({ op: 'takeover_stop', desktop_mode: 'virtual' }, execCtx).catch(() => {});
  try { witness.kill(); } catch {}
  try { stopAll(); } catch {}
  await new Promise((r) => setTimeout(r, 500));
  fs.rmSync(session, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
