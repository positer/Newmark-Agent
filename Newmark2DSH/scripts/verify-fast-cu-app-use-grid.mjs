// Goal acceptance: computer_use_fast real desktop adds non-occupying single-application use,
// switchable occupancy, and pixel-grid annotated observations usable from schema alone.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createFastComputerUseTool, FAST_OPS, FAST_OCCUPANCIES } from '../packages/newmark-core/components/computeruse/lib/fast-cu.js';
import { annotatePngBuffer, annotateScreenshotFile, decodePngToRgba, encodeRgbaPng, planPixelGrid } from '../packages/newmark-core/components/computeruse/lib/pixel-grid.js';

let passed = 0;
const check = (name, cond, detail = '') => { assert.ok(cond, name + (detail ? ': ' + detail : '')); passed++; console.log('ok ' + passed + ' - ' + name); };
const sha = buffer => crypto.createHash('sha256').update(buffer).digest('hex');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nm-fast-app-grid-'));
const rawPath = path.join(root, 'raw-window.png');
const W = 260, H = 180;
const source = Buffer.alloc(W * H * 4);
for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const i = (y * W + x) * 4; source[i] = 30 + (x % 180); source[i + 1] = 60 + (y % 100); source[i + 2] = 110; source[i + 3] = 255; }
fs.writeFileSync(rawPath, encodeRgbaPng(W, H, source));
const rawHash = sha(fs.readFileSync(rawPath));

// 1. Pixel-grid pure contract
{
  const decoded = decodePngToRgba(fs.readFileSync(rawPath));
  check('RGBA test capture decodes byte-exact', decoded.width === W && decoded.height === H && decoded.rgba.equals(source));
  const plan = planPixelGrid(1280, 757);
  check('grid plan chooses 100px ticks for a 1280x757 window', plan.step_x === 100 && plan.step_y === 100 && plan.x_ticks.join(',') === '0,100,200,300,400,500,600,700,800,900,1000,1100,1200' && plan.y_ticks.at(-1) === 700);
  const small = planPixelGrid(260, 180);
  check('small window gets adaptive fine ticks', small.step_x === 50 && small.x_ticks.length >= 6 && small.step_y === 50);
  const ann = annotatePngBuffer(fs.readFileSync(rawPath));
  const out = decodePngToRgba(ann.png);
  const px = (x, y) => [...out.rgba.subarray((y * W + x) * 4, (y * W + x) * 4 + 4)];
  check('annotated PNG keeps dimensions and valid RGBA encoding', ann.ok && out.width === W && out.height === H && ann.plan.x_ticks.length > 0);
  check('a cyan grid line is painted exactly on tick x=100', px(100, 43)[1] > source[(43 * W + 100) * 4 + 1] + 40 && px(100, 43)[2] > 180 && px(100, 43)[0] < source[(43 * W + 100) * 4] - 40);
  check('cell interior away from lines/labels keeps original pixel', JSON.stringify(px(37, 43)) === JSON.stringify([...source.subarray((43 * W + 37) * 4, (43 * W + 37) * 4 + 4)]));
  const labelPixel = px(103, 4);
  check('top label backing darkens the strip for white X numbers', labelPixel[0] < source[(4 * W + 103) * 4] && labelPixel[1] < source[(4 * W + 103) * 4 + 1] + 10);
  const noGrid = await annotateScreenshotFile(rawPath, { gridEnabled: true });
  check('screenshot file helper writes annotated copy and leaves raw intact', noGrid.ok && noGrid.path !== rawPath && sha(fs.readFileSync(rawPath)) === rawHash && noGrid.metadata.annotated === true && noGrid.metadata.image_width === W && noGrid.metadata.lines.x.includes('white'));
  const bad = path.join(root, 'not.png'); fs.writeFileSync(bad, 'not a png');
  const refused = await annotateScreenshotFile(bad);
  check('non-PNG capture is refused honestly without throwing', refused.ok === false && refused.code === 'grid_unsupported_format');
  const missing = await annotateScreenshotFile(path.join(root, 'absent.png'));
  check('missing capture reports unavailable instead of inventing a grid', missing.ok === false && missing.code === 'grid_source_unavailable');
}

// 2. Fast CU schema: zero-context recipes, names, defaults and labels must all be in the published schema.
let fast;
{
  const calls = [];
  const held = { real: false, virtual: false };
  const desktopTool = { async execute(args) {
    calls.push(JSON.parse(JSON.stringify(args)));
    if (args.action === 'takeover_start') { held[args.mouse_mode] = true; return { ok: true, takeover: true, mouse_mode: args.mouse_mode, lease: { owner_id: 'test', mouse_mode: args.mouse_mode, acquired_at: 1 } }; }
    if (args.action === 'takeover_stop') { held[args.mouse_mode] = false; return { ok: true, mouse_mode: args.mouse_mode, released_mode: args.mouse_mode, lease: { held: false, mouse_mode: args.mouse_mode } }; }
    if (args.action === 'app_list') return { ok: true, applications: [{ handle: '0xA1B2C3', title: 'Sample Note' }] };
    if (args.action === 'app_observe' || args.action === 'observe') return { ok: true, mouse_mode: args.mouse_mode, window: { handle: args.window_handle || '0xA1B2C3', title: 'Sample Note', client_rect: { left: 0, top: 0, width: W, height: H } }, image_path: rawPath, image_mime: 'image/png', image_width: W, image_height: H, controls: [{ target_id: 't-name', name: 'Name', control_type: 'Edit', value: '', rect: { x: 20, y: 20, width: 100, height: 20 } }] };
    if (args.action === 'app_click' || args.action === 'click') return { ok: true, action_applied: true, queued: true, mouse_mode: args.mouse_mode, delivery: args.background_app ? 'posted-window-messages' : 'physical-desktop', ...(args.background_app ? { occupancy: 'app', foreground_activated: false, physical_delivery_used: false, system_cursor_moved: false } : {}) };
    if (args.action === 'app_key' || args.action === 'key' || args.action === 'app_type' || args.action === 'type') return { ok: true, action_applied: true, queued: true, action: args.action, key: args.key, text: args.text, mouse_mode: args.mouse_mode, delivery: args.background_app ? 'posted-window-messages' : 'physical-desktop', ...(args.background_app ? { occupancy: 'app', foreground_activated: false, physical_delivery_used: false, system_cursor_moved: false } : {}) };
    return { ok: true, mouse_mode: args.mouse_mode };
  } };
  fast = createFastComputerUseTool({ desktopTool, ctx: { get() { return undefined; } }, platform: 'win32' });
  const props = fast.parameters.properties;
  check('fast schema publishes op use, occupancy desktop|app and grid flag', FAST_OPS.includes('use') && FAST_OCCUPANCIES.join(',') === 'desktop,app' && props.op.enum.includes('use') && props.occupancy.enum.join(',') === 'desktop,app' && props.grid.type === 'boolean');
  const text = fast.description;
  for (const needle of ['REAL DESKTOP HAS TWO SCOPES AND YOU CAN SWITCH AT ANY TIME','occupancy:\"desktop\"','occupancy:\"app\"','op:\"use\"','takeover_start','takeover_stop','does NOT activate, restore or minimize','does NOT move the real cursor','NO physical keyboard/mouse','remains available while a full-desktop real lease is held','ZERO-CONTEXT QUICKSTART','occupancy:"app"} lists handles/titles including occluded','white numbers along the top are X','yellow numbers along the left are Y','pixel_grid metadata','grid:false']) check('schema recipe contains ' + needle, text.includes(needle));
  check('schema field descriptions close the loop for a zero-context caller', props.op.description.includes('for zero-boilerplate non-occupying single-app interaction'));
  check('schema field descriptions agree on window, plan, pixel coords, grid, vision and default mode',
    props.window_handle.description.includes('Required for occupancy:\"app\"') && props.plan.description.includes('op=\"use\"') && props.x.description.includes('pixel') && props.grid.description.includes('pixel_grid metadata') && props.vision.description.includes('op:\"use\" defaults to true') && props.desktop_mode.description.includes('op:\"use\" defaults to \"real\"'));

  // 3. op:"use" observation only — no takeover, no physical binding, annotated target screenshot.
  let before = calls.length;
  const seen = await fast.execute({ op: 'use', window_handle: '0xA1B2C3' });
  const oc = calls.slice(before);
  check('op use defaults real + app, observes via posted background route without takeover', seen.ok && seen.status === 'observed' && seen.desktop_mode === 'real' && seen.occupancy === 'app' && seen.window_handle === '0xA1B2C3' && oc.length === 1 && oc[0].action === 'app_observe' && oc[0].mouse_mode === 'virtual' && oc[0].background_app === true && oc[0].window_handle === '0xA1B2C3');
  check('op use observe returns annotated screenshot by default and grid metadata', seen.pixel_grid?.annotated === true && seen.pixel_grid.image_width === W && seen.pixel_grid.image_height === H && seen.pixel_grid.tick_step_x === 50 && seen.pixel_grid.x_ticks[0] === 0 && seen.image_path && seen.image_path !== rawPath && fs.existsSync(seen.image_path) && sha(fs.readFileSync(rawPath)) === rawHash);
  const decodedAnnotated = decodePngToRgba(fs.readFileSync(seen.image_path));
  check('model-visible image is the gridded copy, readable as valid PNG', decodedAnnotated.width === W && decodedAnnotated.height === H && fs.statSync(seen.image_path).size < 8 * 1024 * 1024);
  check('background observation receipt states non-occupying facts and real desktop scope', seen.foreground_activated === false && seen.physical_delivery_used === false && seen.system_cursor_moved === false && seen.backend_mouse_mode === 'virtual' && seen.mouse_mode === 'real' && JSON.stringify(held) === JSON.stringify({ real: false, virtual: false }));

  // 4. op:"use" plan: posted click/type/key, no physical activation/lease, annotated after-shot.
  before = calls.length;
  const acted = await fast.execute({ op: 'use', window_handle: '0xA1B2C3', plan: 'click 120 73\ntype hello\nkey ctrl+s\ndone' });
  const ac = calls.slice(before);
  const dataCalls = ac.filter(c => ['app_click', 'app_type', 'app_key'].includes(c.action));
  check('use plan sends app_click/app_type/app_key as posted virtual-background calls to the same window', acted.ok && acted.status === 'dispatched' && acted.metrics.dispatched === 3 && dataCalls.length === 3 && dataCalls[0].action === 'app_click' && Math.abs(dataCalls[0].x - 120 / W) < 1e-9 && Math.abs(dataCalls[0].y - 73 / H) < 1e-9 && dataCalls[1].action === 'app_type' && dataCalls[1].text === 'hello' && dataCalls[2].action === 'app_key' && dataCalls[2].key === 'ctrl+s' && ac.every(c => c.mouse_mode === 'virtual' && c.background_app === true && c.window_handle === '0xA1B2C3'), JSON.stringify(ac.map(c => ({ a: c.action, x: c.x, y: c.y, k: c.key, t: c.text, m: c.mouse_mode, bg: c.background_app }))));
  check('use plan performs zero takeover calls and reports posted delivery/non-occupation', !ac.some(c => c.action.startsWith('takeover_')) && !held.real && !held.virtual && acted.occupancy === 'app' && acted.delivery === 'posted-window-messages' && acted.foreground_activated === false && acted.physical_delivery_used === false && acted.system_cursor_moved === false && acted.mouse_mode === 'real' && acted.backend_mouse_mode === 'virtual' && acted.trace.map(t => t.op).join(',').includes('key'));
  check('use plan returns annotated after-shot and grid metadata', acted.image_path && acted.image_path !== rawPath && acted.pixel_grid?.annotated === true && acted.pixel_grid.image_width === W && fs.existsSync(acted.image_path));
  check('use key shorthand is accepted and routed as app_key', await (async () => { const from = calls.length; const r = await fast.execute({ op: 'use', window_handle: '0xA1B2C3', key: 'down' }); const sent = calls.slice(from).filter(c => c.action === 'app_key'); return r.ok && r.status === 'dispatched' && sent.length === 1 && sent[0].key === 'down' && sent[0].background_app === true; })());

  // 5. Existing ops with occupancy:"app" + normalized coordinates.
  before = calls.length;
  const norm = await fast.execute({ op: 'act', desktop_mode: 'real', occupancy: 'app', window_handle: '0xA1B2C3', plan: 'click 0.5 0.25' });
  const nc = calls.slice(before);
  check('act real occupancy app uses same background route with normalized click coordinates', norm.ok && norm.status === 'dispatched' && norm.desktop_mode === 'real' && norm.occupancy === 'app' && nc.filter(c => c.action === 'app_click').length === 1 && nc.filter(c => c.action === 'app_click')[0].x === 0.5 && nc.filter(c => c.action === 'app_click')[0].y === 0.25 && nc.every(c => c.background_app === true && c.mouse_mode === 'virtual'));
  const obsBg = await fast.execute({ op: 'observe', desktop_mode: 'real', occupancy: 'app', window_handle: '0xA1B2C3', vision: true });
  check('observe real occupancy app returns annotated screenshot', obsBg.ok && obsBg.occupancy === 'app' && obsBg.pixel_grid?.annotated === true && obsBg.image_path !== rawPath);

  // 6. Switching occupation: full-desktop lease held while app-background calls run, then physical remains possible.
  const started = await fast.execute({ op: 'takeover_start', desktop_mode: 'real' });
  check('full-desktop takeover_start real still acquires the physical lease', started.ok && started.status === 'started' && held.real === true && started.desktop_mode === 'real' && started.occupancy === 'desktop');
  before = calls.length;
  const whileHeld = await fast.execute({ op: 'use', window_handle: '0xA1B2C3', plan: 'key left' });
  const wh = calls.slice(before);
  check('op use works without releasing real lease and still posts virtual-background messages', whileHeld.ok && whileHeld.status === 'dispatched' && held.real === true && wh.some(c => c.action === 'app_key' && c.mouse_mode === 'virtual' && c.background_app === true) && !wh.some(c => c.action.startsWith('takeover_')));
  before = calls.length;
  const full = await fast.execute({ op: 'act', desktop_mode: 'real', window_handle: '0xA1B2C3', plan: 'key down' });
  const fc = calls.slice(before);
  check('full-desktop act remains physical real while lease held → immediate switch back and forth', full.ok && full.desktop_mode === 'real' && full.occupancy === 'desktop' && fc.some(c => c.action === 'app_key' && c.mouse_mode === 'real' && c.background_app !== true) && !fc.some(c => c.background_app === true) && held.real === true);
  const obsFull = await fast.execute({ op: 'observe', desktop_mode: 'real', window_handle: '0xA1B2C3', vision: true });
  check('full-desktop observe stays real and still gets pixel-grid screenshot', obsFull.ok && obsFull.occupancy === 'desktop' && obsFull.pixel_grid?.annotated === true && obsFull.desktop_mode === 'real');
  const stopped = await fast.execute({ op: 'takeover_stop', desktop_mode: 'real' });
  check('takeover_stop releases full-desktop lease without affecting background use capability', stopped.ok && held.real === false && (await fast.execute({ op: 'use', window_handle: '0xA1B2C3', plan: 'key esc' })).occupancy === 'app');
  before = calls.length;
  const useDesktop = await fast.execute({ op: 'use', occupancy: 'desktop', window_handle: '0xA1B2C3', plan: 'key down' });
  const ud = calls.slice(before);
  check('op use can explicitly select full-desktop occupancy:"desktop" (not app)', useDesktop.ok && useDesktop.occupancy === 'desktop' && useDesktop.desktop_mode === 'real' && ud.some(c => c.action === 'app_key' && c.mouse_mode === 'real' && c.background_app !== true) && useDesktop.physical_delivery_used !== false);

  // 7. Grid opt-out and strict validation messages (discoverable errors, never silent fallback).
  const rawGrid = await fast.execute({ op: 'use', window_handle: '0xA1B2C3', grid: false });
  check('grid:false returns original raw image_path and explicit annotated:false metadata', rawGrid.ok && rawGrid.image_path === rawPath && rawGrid.pixel_grid?.annotated === false && rawGrid.pixel_grid.reason === 'disabled_by_grid_false' && sha(fs.readFileSync(rawPath)) === rawHash);
  const auto = await fast.execute({ op: 'use', window_handle: '0xA1B2C3', auto_takeover: true, plan: 'key down' });
  check('auto_takeover is refused for non-occupying use with actionable code', auto.ok === false && auto.code === 'auto_takeover_not_applicable' && auto.error.includes('occupancy:\"desktop\"'));
  const missing = await fast.execute({ op: 'use', plan: 'key down' });
  check('app occupancy never silently falls back to foreground/desktop when handle missing', missing.ok === false && missing.code === 'app_target_required' && missing.error.includes('op:\"windows\"'));
  const badMode = await fast.execute({ op: 'use', desktop_mode: 'virtual', window_handle: '0xA1B2C3' });
  const badOcc = await fast.execute({ op: 'observe', desktop_mode: 'virtual', occupancy: 'app', window_handle: '0xA1B2C3' });
  const badName = await fast.execute({ op: 'use', occupancy: 'hijack', window_handle: '0xA1B2C3' });
  const badOp = await fast.execute({ op: 'takeover_start', desktop_mode: 'real', occupancy: 'app' });
  check('invalid mode/occupancy combinations return named refusals', badMode.code === 'use_requires_real' && badOcc.code === 'occupancy_requires_real' && badName.code === 'invalid_occupancy' && badOp.code === 'occupancy_op_unsupported');
  const rawObs = await fast.execute({ op: 'raw', desktop_mode: 'real', occupancy: 'app', window_handle: '0xA1B2C3', action: 'app_observe', vision: true });
  check('raw app_observe real occupancy app returns annotated pixels and metadata', rawObs.ok && rawObs.desktop_mode === 'real' && rawObs.occupancy === 'app' && rawObs.pixel_grid?.annotated === true && rawObs.image_path !== rawPath);
}
try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); } catch {}
console.log('PASS ' + passed + ' fast CU app-use and pixel-grid checks');
