import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import {
  createFastComputerUseTool,
  decodeFastStream,
  evaluateFastTable,
  matchFastShortcut,
  matchLocalFormGoal,
  parseFastPlan,
} from '../packages/newmark-core/components/computeruse/lib/fast-cu.js';
import { apply as applyComputerUse } from '../packages/newmark-core/components/computeruse/index.js';
import { NEWMATE_CU_TOOLS } from '../packages/newmark-core/components/newmate/lib/desktop-tools.js';
import { validateDarwinRequest } from '../packages/newmark-core/components/computeruse/lib/darwin.js';
import { createSpaceDispatch, validateSpaceRequest } from '../packages/newmark-core/components/computeruse/lib/darwin-space.js';

let passed = 0;
const check = (name, cond, detail = '') => {
  assert.ok(cond, name + (detail ? ': ' + detail : ''));
  passed++;
  console.log('ok ' + passed + ' - ' + name);
};

// 1. Pure parser, shortcut, formGoal, and BigInt table engine checks
{
  const plan = parseFastPlan('fill Title = Blue\ncheck Alerts\nfind Save\ndone');
  assert.equal(plan.length, 4);
  const arrows = parseFastPlan('key ArrowDown\narrow_left\npress up\nkey ctrl+s\ndone');
  assert.deepEqual(arrows.map((step) => step.chord), ['down', 'left', 'up', 'ctrl+s', undefined]);
  assert.equal(matchFastShortcut('按下 向下键').chord, 'down');
  assert.equal(matchFastShortcut('向下滚动 5 行').op, 'scroll');
  assert.equal(matchFastShortcut('点击“保存”').op, 'find');
  const form = matchLocalFormGoal('把名称改为北京，然后保存');
  assert.deepEqual(form, [{ op: 'fill', name: '名称', text: '北京' }, { op: 'save', name: '保存' }]);

  const tbl = evaluateFastTable(
    [
      'Order | Version | Status | Gross | Fee',
      'ORD-1 | 1 | READY | 100.50 | 10.25',
      'ORD-1 | 2 | READY | 120.75 | 10.25',
      'ORD-2 | 1 | HOLD | 80.00 | 5.00',
      'ORD-3 | 1 | READY | 250.00 | 15.50',
    ],
    {
      latest: ['Order', 'Version'],
      where: [['Status', 'READY']],
      subtract: ['Gross', 'Fee', 'Net'],
      above: ['Net', '0'],
      sort: ['Net', 'desc'],
    },
  );
  check('table evaluator runs deterministic BigInt relational pipeline', tbl.count === 2 && tbl.sums.Net === '345', JSON.stringify(tbl));
}

// 2. Public registration: virtual CU reclaimed into computer_use_fast with real + virtual desktop_mode
{
  const registered = new Map();
  const core = { model: () => ({ provider: 'deepseek', model: 'deepseek-chat' }) };
  const mockCtx = {
    logger: { info() {}, warn() {} },
    get(name) { return name === 'newmarkComponents' ? core : undefined; },
    effect(fn) { fn(); },
    tools: { register(def) { registered.set(def.name, def); return () => registered.delete(def.name); } },
    webServer: { register() {}, tapIndex() {} },
  };
  applyComputerUse(mockCtx, { root: fs.mkdtempSync(path.join(os.tmpdir(), 'nm-fast-cu-')) });
  check('public registry registers computer_use_fast instead of separate virtual computer_use',
    registered.has('computer_use_fast') && !registered.has('computer_use'));
  const fastDef = registered.get('computer_use_fast');
  check('computer_use_fast declares real and virtual desktop_mode side by side',
    JSON.stringify(fastDef.parameters.properties.desktop_mode.enum) === JSON.stringify(['real', 'virtual']));
  const schemaProps = fastDef.parameters.properties;
  check('computer_use_fast schema explains arrow plans, act key shorthand, bounded task scope, and raw key actions',
    schemaProps.plan.description.includes('key down') && schemaProps.plan.description.includes('op="act"')
    && schemaProps.key.description.includes('shorthand') && schemaProps.key.description.includes('app_key')
    && schemaProps.goal.description.includes('Not for games')
    && schemaProps.action.description.includes('app_key') && schemaProps.action.description.includes('key'));
  check('NewMate private desktop tools expose computer_use_fast alongside computer_use and screen_capture',
    Boolean(core.newMateDesktopTools?.computer_use_fast && core.newMateDesktopTools?.computer_use && core.newMateDesktopTools?.screen_capture));
  check('NEWMATE_CU_TOOLS includes computer_use_fast', NEWMATE_CU_TOOLS.includes('computer_use_fast'));
}

// 3. End-to-end accelerated CU ops: real + virtual side-by-side, apply, task streaming, zero-LLM, observe dedup/query, watch, reuse_ms, repeat-blocked, raw
{
  const calls = [];
  const state = {
    virtual: { title: 'Draft', alerts: false, saved: false, lease: false, launched: false },
    real: { title: 'RealDoc', alerts: true, saved: false, lease: false, popupOpen: true },
  };
  let llmCalls = 0;
  const mockDesktopTool = {
    name: 'computer_use',
    async execute(args) {
      calls.push(args);
      const mode = args.mouse_mode || 'virtual';
      const st = state[mode];
      if (args.action === 'mode_report') return { ok: true, mode, lease: st.lease };
      if (args.action === 'takeover_start') {
        st.lease = true;
        if (args.launch) st.launched = true;
        return {
          ok: true,
          takeover: true,
          mouse_mode: mode,
          ...(args.launch ? { launch_windows: [{ handle: '0xBEEF', title: 'FormApp' }] } : {}),
        };
      }
      if (args.action === 'takeover_stop') { st.lease = false; return { ok: true, mouse_mode: mode }; }
      if (args.action === 'app_list') return { ok: true, applications: [{ handle: '0xBEEF', title: 'FormApp' }] };
      if (args.action === 'observe' || args.action === 'app_observe') {
        if (args.window_handle === '0xPOPUP' && !st.popupOpen) {
          return { ok: false, code: 'flat_color', error: 'The capture was a single flat colour, so it is not a real desktop presentation.' };
        }
        return {
          ok: true,
          window: { handle: args.window_handle || '0xBEEF', title: 'FormApp', client_rect: { left: 0, top: 0, width: 800, height: 600 } },
          image_path: 'C:\\fake\\shot.png',
          image_mime: 'image/png',
          image_width: 800,
          image_height: 600,
          controls: [
            { target_id: 't-title', name: 'Title', control_type: 'Edit', value: st.title, rect: { x: 50, y: 50, width: 200, height: 30 } },
            { target_id: 't-alerts', name: 'Alerts', control_type: 'CheckBox', checked: st.alerts, rect: { x: 50, y: 100, width: 120, height: 24 } },
            { target_id: 't-pw', name: 'Password', control_type: 'Edit', value: 'hunter2', rect: { x: 50, y: 140, width: 200, height: 30 } },
            { target_id: 't-save', name: 'Save', control_type: 'Button', rect: { x: 50, y: 200, width: 80, height: 30 } },
            ...(st.saved ? [{ target_id: 't-saved', name: 'Saved ok', control_type: 'Text', rect: { x: 50, y: 250, width: 120, height: 24 } }] : []),
          ],
        };
      }
      if (args.action === 'app_click' || args.action === 'click') {
        if (args.target_id === 't-alerts') st.alerts = !st.alerts;
        if (args.target_id === 't-save') st.saved = true;
        return { ok: true, action_applied: true, queued: true };
      }
      if (args.action === 'app_key' || args.action === 'key') {
        if (args.window_handle === '0xPOPUP' && args.key === 'esc') st.popupOpen = false;
        return {
          ok: true, action_applied: true, queued: true,
          ...(['up', 'down', 'left', 'right'].includes(args.key) || (args.window_handle === '0xPOPUP' && args.key === 'esc') ? {
            auto_screen_context: { pairs: [{ action: args.action, before: { ok: true, phase: 'before', image_path: 'C:\\fake\\before.png' }, after: { ok: true, phase: 'after', image_path: 'C:\\fake\\after.png' } }] },
          } : {}),
        };
      }
      if (args.action === 'app_type' || args.action === 'type') {
        st.title = args.text;
        return { ok: true, action_applied: true, queued: true };
      }
      if (args.action === 'sweep') {
        return { ok: true, action_applied: true, cursor_restored: true };
      }
      return { ok: true };
    },
  };

  const mockCtx = {
    get(name) {
      if (name === 'llm') {
        return {
          async *stream() {
            llmCalls++;
            await delay(15);
            yield { type: 'text-delta', index: 0, text: 'fill Title = Streamed\n' };
            await delay(15);
            yield { type: 'text-delta', index: 0, text: 'find Save\ndone\n' };
            yield { type: 'finish', reason: { kind: 'stop' } };
          },
        };
      }
      return undefined;
    },
  };

  const fast = createFastComputerUseTool({
    desktopTool: mockDesktopTool,
    ctx: mockCtx,
    getModel: () => ({ provider: 'deepseek', model: 'deepseek-chat' }),
  });

  // Hybrid native observation, using the same fast tool and its normal schema.
  {
    const beforeHybrid = calls.length;
    const args = { op: 'observe', desktop_mode: 'virtual', window_handle: '0xBEEF', hybrid: true, grid: false };
    const sparse = await fast.execute(args);
    check('sparse UIA keeps pixels and excludes sensitive controls', sparse.image_path && sparse.perception.actionable_count === 3);
    let shift = 0;
    const rich = createFastComputerUseTool({ ctx: mockCtx, desktopTool: {
      async execute(a) {
        const r = await mockDesktopTool.execute(a);
        if (r.controls) for (let i = 0; i < 3; i++) r.controls.push({
          target_id: 'extra' + i, control_type: 'Button', name: 'extra' + i,
          rect: { x: shift, y: i * 32, width: 50, height: 24 },
        });
        return r;
      },
    } });
    const form = await rich.execute(args);
    check('rich UIA skips pixels', !form.image_path && form.perception.reason === 'structured');
    check('missing target requires visual fallback', (await rich.execute({ ...args, query: 'missing-target' })).image_path);
    check('explicit vision takes precedence', (await rich.execute({ ...args, vision: true })).image_path && !(await fast.execute({ ...args, vision: false })).image_path);
    shift = 30;
    const start = calls.length;
    const stale = await rich.execute({ ...args, op: 'act', frame: form.frame, plan: 'click 12 13' });
    check('geometry change prevents stale pixel dispatch', stale.status === 'stale' && !calls.slice(start).some(a => a.action.includes('click')));
    calls.splice(beforeHybrid);
  }

  // A. observe defaults vision off, strips screenshot, redacts password, filters by query, and deduplicates unchanged frame
  const obs1 = await fast.execute({ op: 'observe', desktop_mode: 'virtual', window_handle: '0xBEEF' });
  check('observe hides vision pixels by default when controls exist', obs1.ok && !obs1.image_path && obs1.tree.includes('Title'));
  check('observe redacts password field value', !obs1.tree.includes('hunter2') && obs1.tree.includes('[REDACTED]'));
  const obsQuery = await fast.execute({ op: 'observe', desktop_mode: 'virtual', window_handle: '0xBEEF', query: 'CheckBox' });
  check('observe query filters control tree', obsQuery.tree.includes('Alerts') && !obsQuery.tree.includes('Save'));
  const obsDedup = await fast.execute({ op: 'observe', desktop_mode: 'virtual', window_handle: '0xBEEF', frame: obs1.frame });
  check('observe frame dedup omits tree when unchanged', obsDedup.changed === false && obsDedup.tree === undefined);

  // B. reuse_ms snapshot reuse on single invoke
  const actReuse = await fast.execute({ op: 'act', desktop_mode: 'virtual', window_handle: '0xBEEF', frame: obs1.frame, reuse_ms: 500, plan: 'invoke t-alerts' });
  check('act with reuse_ms reuses prior clean snapshot without pre-read', actReuse.ok && actReuse.metrics.reused === 1 && actReuse.metrics.reads === 1);

  // C. apply with auto_takeover + launch on virtual desktop
  state.virtual.saved = false;
  const appliedVirtual = await fast.execute({
    op: 'apply',
    desktop_mode: 'virtual',
    auto_takeover: true,
    launch: 'C:\\Tools\\app.exe',
    fields: [['Title', 'BatchTitle']],
    enable: ['Alerts'],
    submit: 'Save',
    until: 'Saved ok',
  });
  check('virtual apply with auto_takeover + launch completes and releases lease',
    appliedVirtual.ok && appliedVirtual.status === 'matched' && state.virtual.title === 'BatchTitle' && state.virtual.alerts === true && !state.virtual.lease);

  // D. real desktop mode side-by-side via desktop_mode: "real"
  const appliedReal = await fast.execute({
    op: 'apply',
    desktop_mode: 'real',
    auto_takeover: true,
    window_handle: '0xBEEF',
    fields: [['Title', 'RealUpdated']],
    submit: 'Save',
    until: 'Saved ok',
  });
  check('real desktop_mode works side by side with virtual mode',
    appliedReal.ok && appliedReal.desktop_mode === 'real' && state.real.title === 'RealUpdated' && state.real.saved && !state.real.lease);

  // E. zero-LLM shortcut in task
  const beforeShortcutLlm = llmCalls;
  const shortcutRes = await fast.execute({ op: 'task', desktop_mode: 'virtual', window_handle: '0xBEEF', goal: '按下 ctrl+s' });
  check('task local shortcut runs with zero LLM calls', shortcutRes.ok && llmCalls === beforeShortcutLlm && shortcutRes.metrics.localFastPath === 1);

  // F. streaming LLM task
  state.virtual.saved = false;
  const streamRes = await fast.execute({ op: 'task', desktop_mode: 'virtual', window_handle: '0xBEEF', goal: 'Change title and save', until: 'Saved ok' });
  check('task streaming planner executes streamed lines and matches until',
    streamRes.ok && streamRes.status === 'matched' && state.virtual.title === 'Streamed' && llmCalls === beforeShortcutLlm + 1);

  // G. repeat-blocked guard when invoking same button on unchanged frame
  const obsBeforeRepeat = await fast.execute({ op: 'observe', desktop_mode: 'virtual', window_handle: '0xBEEF' });
  const r1 = await fast.execute({ op: 'act', desktop_mode: 'virtual', window_handle: '0xBEEF', plan: 'find Save' });
  const r2 = await fast.execute({ op: 'act', desktop_mode: 'virtual', window_handle: '0xBEEF', plan: 'find Save' });
  check('repeat-blocked guard prevents duplicate button click on unchanged frame',
    obsBeforeRepeat.ok && r1.ok && r2.status === 'repeat-blocked');

  // H. raw passthrough for sweep on real desktop
  const rawSweep = await fast.execute({
    op: 'raw',
    desktop_mode: 'real',
    action: 'sweep',
    x: 100, y: 100, direction: 'up', speed: 500, duration_ms: 100, button: 'left',
  });
  check('raw passthrough delegates sweep to real backend', rawSweep.ok && rawSweep.cursor_restored === true);

  // H2. Arrow keys through act: actual backend payload, act shorthand, and automatic BEFORE/AFTER receipt
  const arrowFrom = calls.length;
  const arrowAct = await fast.execute({ op: 'act', desktop_mode: 'real', window_handle: '0xBEEF', plan: 'key down\nkey right\ndone' });
  const arrowKeysSent = calls.slice(arrowFrom).filter((c) => c.action === 'app_key').map((c) => c.key);
  check('act plan key down/key right sends real app_key payloads with arrow chords',
    arrowAct.ok && arrowAct.metrics.dispatched === 2 && JSON.stringify(arrowKeysSent) === JSON.stringify(['down', 'right']),
    JSON.stringify({ ok: arrowAct.ok, sent: arrowKeysSent, error: arrowAct.error }));
  check('act returns the delivered arrow input automatic BEFORE/AFTER context even with vision off',
    arrowAct.auto_screen_context?.pairs?.length === 1 && arrowAct.auto_screen_context.pairs[0].action === 'app_key'
    && String(arrowAct.auto_screen_context.pairs[0].after?.image_path || '').endsWith('after.png'));
  const shorthandFrom = calls.length;
  const shorthandKey = await fast.execute({ op: 'act', desktop_mode: 'real', window_handle: '0xBEEF', key: 'left' });
  const shorthandSent = calls.slice(shorthandFrom).filter((c) => c.action === 'app_key').map((c) => c.key);
  check('act accepts top-level key as single-chord shorthand instead of silently doing nothing',
    shorthandKey.ok && shorthandKey.metrics.dispatched === 1 && JSON.stringify(shorthandSent) === JSON.stringify(['left']),
    JSON.stringify({ ok: shorthandKey.ok, sent: shorthandSent, error: shorthandKey.error }));
  const rawArrow = await fast.execute({ op: 'raw', desktop_mode: 'real', action: 'app_key', window_handle: '0xBEEF', key: 'down' });
  check('raw app_key keeps automatic BEFORE/AFTER receipt when screenshot pixels are not requested',
    rawArrow.ok && calls.at(-1).action === 'app_key' && rawArrow.auto_screen_context?.pairs?.length === 1);
  const popupEsc = await fast.execute({ op: 'act', desktop_mode: 'real', window_handle: '0xPOPUP', vision: true, plan: 'key esc' });
  check('key esc that closes its own popup stays dispatched and returns auto context despite failed post-observation',
    popupEsc.ok === true && popupEsc.status === 'dispatched' && popupEsc.metrics.dispatched === 1
    && popupEsc.auto_screen_context?.pairs?.length === 1 && popupEsc.post_observe_error?.code === 'flat_color'
    && popupEsc.image_path === undefined && calls.some((c) => c.action === 'app_key' && c.key === 'esc' && c.window_handle === '0xPOPUP'),
    JSON.stringify({ ok: popupEsc.ok, status: popupEsc.status, error: popupEsc.error, post: popupEsc.post_observe_error }));

  // I. history returns recorded runs
  const hist = await fast.execute({ op: 'history' });
  check('history records fast CU executions', hist.ok && Array.isArray(hist.runs) && hist.runs.length >= 6);
}

// 4. macOS dsh-skydive parity + darwin.js / darwin-space.js contract validation
{
  const toCamel = (args) => {
    const map = {
      owner_id: 'ownerId', mouse_mode: 'mouseMode', app_target: 'appTarget', window_handle: 'windowHandle',
      target_id: 'targetId', input_channel: 'inputChannel', observation_channel: 'observationChannel',
      activate_for_observation: 'activateForObservation', cross_check: 'crossCheck',
      scroll_x: 'scrollX', scroll_y: 'scrollY', dry_run: 'dryRun',
    };
    const out = { ...args };
    for (const [k, v] of Object.entries(map)) {
      if (out[k] !== undefined) { out[v] = out[k]; delete out[k]; }
    }
    return out;
  };
  const spaceHandle = 'mac:42:999';
  const axId = (n) => `ax:12345678-1234-1234-1234-123456789abc:${n}`;
  const macCalls = [];
  const docState = { paragraphs: ['Status: Pending', 'Owner: Unassigned'], saved: false, renamed: 'Alpha' };
  let dialogOpen = false;
  let activeMenu = '';
  const spaceDispatch = createSpaceDispatch(async (req) => {
    const validatedDarwin = validateDarwinRequest(req);
    assert.equal(validatedDarwin, null, 'darwin.js rejected payload: ' + JSON.stringify({ req, err: validatedDarwin }));
    const validatedSpace = validateSpaceRequest(req);
    assert.equal(validatedSpace, null, 'darwin-space.js rejected payload: ' + JSON.stringify({ req, err: validatedSpace }));
    macCalls.push(req);
    if (req.action === 'takeover_start' || req.action === 'takeover_stop') return { ok: true };
    if (req.action === 'app_observe') {
      const elements = [
        { target_id: axId(0), role: 'AXWindow', title: 'DocWindow', enabled: true, bounds: { x: 100, y: 100, width: 600, height: 400 } },
        { target_id: axId(1), role: 'AXTextField', title: 'Name', value: docState.renamed, value_writable: true, enabled: true, bounds: { x: 120, y: 140, width: 200, height: 24 } },
        { target_id: axId(2), role: 'AXCheckBox', title: 'Notify', value: '1', enabled: true, bounds: { x: 120, y: 180, width: 100, height: 20 } },
        { target_id: axId(3), role: 'AXMenuItem', title: 'Edit (E)', enabled: true, bounds: { x: 130, y: 210, width: 120, height: 22 } },
        { target_id: axId(4), role: 'AXMenuItem', title: 'ItemA', enabled: true, bounds: { x: 130, y: 235, width: 120, height: 22 } },
        { target_id: axId(5), role: 'AXMenuItem', title: 'ItemB', enabled: true, bounds: { x: 130, y: 260, width: 120, height: 22 } },
        { target_id: axId(6), role: 'AXTextArea', value: docState.paragraphs[0], value_writable: true, selected: true, selection: [0, docState.paragraphs[0].length], selected_text: docState.paragraphs[0], enabled: true, bounds: { x: 120, y: 300, width: 400, height: 30 } },
        { target_id: axId(7), role: 'AXTextArea', value: docState.paragraphs[1], value_writable: true, selected: true, selection: [0, docState.paragraphs[1].length], selected_text: docState.paragraphs[1], enabled: true, bounds: { x: 120, y: 335, width: 400, height: 30 } },
        { target_id: axId(8), role: 'AXButton', title: 'Save', enabled: true, bounds: { x: 520, y: 420, width: 80, height: 28 } },
        ...(dialogOpen ? [
          { target_id: axId(9), role: 'AXTextField', title: 'Label', value: activeMenu + '-val', value_writable: true, enabled: true, bounds: { x: 200, y: 200, width: 160, height: 24 } },
          { target_id: axId(10), role: 'AXButton', title: 'Cancel', enabled: true, bounds: { x: 280, y: 240, width: 80, height: 28 } },
        ] : []),
      ];
      return { ok: true, window: { handle: spaceHandle, title: 'DocWindow', bounds: { X: 100, Y: 100, Width: 600, Height: 400 } }, accessibility: { available: true, window_handle: spaceHandle, elements } };
    }
    if (req.action === 'app_click') {
      if (req.targetId === axId(4)) { activeMenu = 'ItemA'; }
      else if (req.targetId === axId(5)) { activeMenu = 'ItemB'; }
      else if (req.targetId === axId(3)) { dialogOpen = true; }
      else if (req.targetId === axId(10)) { dialogOpen = false; }
      return { ok: true, action_applied: true };
    }
    if (req.action === 'app_type') {
      if (req.targetId === axId(1)) docState.renamed = req.text;
      else docState.paragraphs = String(req.text || '').split('\n');
      return { ok: true, action_applied: true };
    }
    if (req.action === 'app_key') {
      if (req.key === 'cmd+s') docState.saved = true;
      return { ok: true, action_applied: true };
    }
    return { ok: true };
  });

  const macFast = createFastComputerUseTool({
    platform: 'darwin',
    desktopTool: {
      async execute(args) {
        return spaceDispatch.run({ ownerId: 'mac-owner', ...toCamel(args) });
      },
    },
  });

  const noHandleStart = await macFast.execute({ op: 'takeover_start', desktop_mode: 'virtual' });
  check('macOS Space takeover_start without window_handle is rejected locally', !noHandleStart.ok && noHandleStart.code === 'space_target_required');

  const macFill = await macFast.execute({
    op: 'apply',
    desktop_mode: 'virtual',
    auto_takeover: true,
    window_handle: spaceHandle,
    menu: 'Edit',
    fields: [['Name', 'Beta']],
    expect: undefined,
  });
  const actCheck = await macFast.execute({
    op: 'act',
    desktop_mode: 'virtual',
    window_handle: spaceHandle,
    plan: 'expect Notify = 1\ndone',
  });
  check('macOS AX format, menu mnemonic, accessibility fill + cmd+a (no input_channel on app_key), and narrow checkbox predicate pass darwin validation',
    macFill.ok && actCheck.ok
    && macCalls.some((c) => c.action === 'app_observe' && c.observationChannel === 'accessibility')
    && macCalls.some((c) => c.action === 'app_click' && c.inputChannel === 'accessibility' && c.x === undefined && c.targetId === axId(1))
    && macCalls.some((c) => c.action === 'app_key' && c.key === 'cmd+a' && c.inputChannel === undefined)
    && macCalls.some((c) => c.action === 'app_type' && c.inputChannel === 'accessibility' && c.targetId === axId(1))
    && docState.renamed === 'Beta');

  const macRepl = await macFast.execute({
    op: 'apply',
    desktop_mode: 'virtual',
    window_handle: spaceHandle,
    replacements: [['Status: Pending', 'Status: Reviewed']],
  });
  check('macOS plain-text paragraph replacements rewrite uniquely and save with cmd+s',
    macRepl.ok && docState.paragraphs[0] === 'Status: Reviewed' && docState.paragraphs[1] === 'Owner: Unassigned' && docState.saved);

  const macItems = await macFast.execute({
    op: 'apply',
    desktop_mode: 'virtual',
    window_handle: spaceHandle,
    path: ['Edit'],
    items: [{ menu: 'ItemA' }, { menu: 'ItemB' }],
    read: ['Label'],
    submit: 'Cancel',
  });
  check('macOS repeated dialog apply.items + read collects per-item values cleanly',
    macItems.ok && macItems.items?.length === 2 && macItems.items[0].values.Label === 'ItemA-val' && macItems.items[1].values.Label === 'ItemB-val');

  const macCross = await macFast.execute({
    op: 'act',
    desktop_mode: 'virtual',
    window_handle: spaceHandle,
    cross_check: true,
    plan: 'find Save\ndone',
  });
  check('macOS cross_check passes pixel coordinates alongside AX target_id',
    macCross.ok && macCalls.some((c) => c.action === 'app_click' && c.crossCheck === true && c.targetId === axId(8) && Number.isFinite(c.x) && Number.isFinite(c.y)));
}

// 5. Linux coordinate scaling check: [0,1) fractions scale to window-relative pixels while pixel values stay untouched
{
  const linuxCalls = [];
  const linuxFast = createFastComputerUseTool({
    platform: 'linux',
    desktopTool: {
      async execute(args) {
        linuxCalls.push(args);
        if (args.action === 'app_observe' || args.action === 'observe') {
          return {
            ok: true,
            window: { handle: '0x1234', title: 'LinuxWin', client_rect: { left: 0, top: 0, width: 800, height: 600 } },
            image_width: 800,
            image_height: 600,
            controls: [],
          };
        }
        return { ok: true, action_applied: true };
      },
    },
  });
  const resFrac = await linuxFast.execute({ op: 'apply', desktop_mode: 'virtual', window_handle: '0x1234', clicks: [{ x: 0.25, y: 0.5 }] });
  const resPx = await linuxFast.execute({ op: 'act', desktop_mode: 'virtual', window_handle: '0x1234', plan: 'click 120 100\ndone' });
  const c1 = linuxCalls.find((c) => c.action === 'app_click' && c.x === 200);
  const c2 = linuxCalls.find((c) => c.action === 'app_click' && c.x === 120);
  check('Linux scales [0,1) fractions to X11 pixels and preserves explicit pixel coords >= 1',
    resFrac.ok && resPx.ok && c1?.y === 300 && c2?.y === 100);
}

console.log('PASS ' + passed + ' computer_use_fast verification checks');
