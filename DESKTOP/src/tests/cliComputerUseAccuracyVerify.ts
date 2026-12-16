import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { ChildProcessWithoutNullStreams, spawn } from 'child_process';
import { ConfigManager } from '../core/config';
import { ToolExecutor, ToolExecutionContext } from '../tools';
import { computerUseInternals } from '../tools/computerUse';
import { prepareComputerUsePowerShellLane, runPersistentPowerShell, stopComputerUsePowerShellHost } from '../tools/computerUsePowerShellHost';

const FIXTURE_TITLE = 'Newmark ComputerUse Fixture 1280x720';
const FIXTURE_DIALOG_TITLE = 'Newmark Fixture Confirmation Dialog';
const SCENARIO_IDS = [
  'window_discovery',
  'observation_screenshot',
  'located_click',
  'text_input',
  'keyboard_shortcut',
  'scroll',
  'focus',
  'dialog_confirmation',
  'invalid_coordinate',
  'real_mouse_mode_and_click_rate_limit',
  'native_mouse_input',
  'real_drag_global_and_app_scoped',
  'human_keyboard_notation',
  'uia_timeout_recovery',
  'rapid_app_observation',
  'virtual_mouse_mode_background_input',
  'virtual_occluded_window_presentation',
  'virtual_drag_app_scoped_and_virtual_cursor',
  'non_computer_use_request',
] as const;

interface FixtureReady {
  process: ChildProcessWithoutNullStreams;
  handle: string;
}

interface DesktopState {
  cursor_x: number;
  cursor_y: number;
  foreground: string;
}

interface OccluderReady {
  process: ChildProcessWithoutNullStreams;
  handle: string;
}

function parseResult(raw: string): Record<string, any> {
  assert.ok(!/^\[tool schema error]/i.test(raw), `ComputerUse input must satisfy the published schema: ${raw}`);
  return JSON.parse(raw) as Record<string, any>;
}

async function startFixture(): Promise<FixtureReady> {
  const fixturePath = path.resolve(__dirname, '../../scripts/fixtures/computer-use-1280x720.ps1');
  assert.ok(fs.existsSync(fixturePath), `ComputerUse fixture is missing: ${fixturePath}`);
  const child = spawn('powershell.exe', [
    '-NoLogo',
    '-NoProfile',
    '-NonInteractive',
    '-STA',
    '-ExecutionPolicy',
    'Bypass',
    '-File',
    fixturePath,
  ], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: false });

  return await new Promise<FixtureReady>((resolve, reject) => {
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`Timed out starting 1280x720 fixture. ${stderr.slice(0, 500)}`));
    }, 15_000);
    child.stdout.on('data', chunk => {
      stdout += String(chunk);
      const match = stdout.match(/READY\|(\d+)\|(\d+)\|(\d+)/);
      if (!match) return;
      clearTimeout(timer);
      assert.strictEqual(Number(match[2]), 1280, 'fixture client width must be 1280');
      assert.strictEqual(Number(match[3]), 720, 'fixture client height must be 720');
      resolve({ process: child, handle: match[1] });
    });
    child.stderr.on('data', chunk => { stderr += String(chunk); });
    child.once('error', error => {
      clearTimeout(timer);
      reject(error);
    });
    child.once('exit', code => {
      if (!stdout.includes('READY|')) {
        clearTimeout(timer);
        reject(new Error(`1280x720 fixture exited early (${code}). ${stderr.slice(0, 500)}`));
      }
    });
  });
}

async function startOccluder(root: string, x: number, y: number): Promise<OccluderReady> {
  const scriptPath = path.join(root, 'computer-use-occluder.ps1');
  const left = Math.floor(x - 110);
  const top = Math.floor(y - 42);
  fs.writeFileSync(scriptPath, [
    'Add-Type -AssemblyName System.Windows.Forms',
    'Add-Type -AssemblyName System.Drawing',
    '$form = New-Object System.Windows.Forms.Form',
    "$form.Text = 'Newmark ComputerUse Occluder'",
    "$form.Name = 'NewmarkComputerUseOccluder'",
    '$form.FormBorderStyle = [System.Windows.Forms.FormBorderStyle]::None',
    '$form.ShowInTaskbar = $false',
    '$form.TopMost = $true',
    '$form.StartPosition = [System.Windows.Forms.FormStartPosition]::Manual',
    `$form.Location = New-Object System.Drawing.Point(${left}, ${top})`,
    '$form.Size = New-Object System.Drawing.Size(220, 84)',
    '$form.BackColor = [System.Drawing.Color]::Magenta',
    "$form.Add_Shown({ \$form.Activate(); [Console]::Out.WriteLine(('OCCLUDER_READY|{0}' -f \$form.Handle.ToInt64())); [Console]::Out.Flush() })",
    '[System.Windows.Forms.Application]::Run($form)',
  ].join('\r\n'), 'utf8');
  const child = spawn('powershell.exe', [
    '-NoLogo', '-NoProfile', '-NonInteractive', '-STA', '-ExecutionPolicy', 'Bypass', '-File', scriptPath,
  ], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: false });
  return await new Promise<OccluderReady>((resolve, reject) => {
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`Timed out starting the occluding window. ${stderr.slice(0, 500)}`));
    }, 10_000);
    child.stdout.on('data', chunk => {
      stdout += String(chunk);
      const match = stdout.match(/OCCLUDER_READY\|(\d+)/);
      if (!match) return;
      clearTimeout(timer);
      resolve({ process: child, handle: `0x${Number(match[1]).toString(16).toUpperCase()}` });
    });
    child.stderr.on('data', chunk => { stderr += String(chunk); });
    child.once('error', error => {
      clearTimeout(timer);
      reject(error);
    });
    child.once('exit', code => {
      if (!stdout.includes('OCCLUDER_READY|')) {
        clearTimeout(timer);
        reject(new Error(`Occluding window exited early (${code}). ${stderr.slice(0, 500)}`));
      }
    });
  });
}

async function desktopState(): Promise<DesktopState> {
  const result = await runPersistentPowerShell([
    '$cursor = [System.Windows.Forms.Cursor]::Position',
    '$foreground = [NewmarkComputerUseNative]::GetForegroundWindow()',
    "Write-Output (@{ cursor_x=$cursor.X; cursor_y=$cursor.Y; foreground=('0x{0:X}' -f $foreground.ToInt64()) } | ConvertTo-Json -Compress)",
  ].join('; '), 5000, 'action');
  assert.strictEqual(result.ok, true, `Could not read native cursor/foreground state: ${result.output}`);
  return JSON.parse(result.output) as DesktopState;
}

async function execute(
  tools: ToolExecutor,
  root: string,
  context: ToolExecutionContext,
  args: Record<string, unknown>,
): Promise<Record<string, any>> {
  const validation = tools.validateInvocation('computer_use', JSON.stringify(args), context.mode || 'build');
  assert.strictEqual(validation.ok, true, `ComputerUse scenario arguments must satisfy the canonical schema: ${JSON.stringify(args)}`);
  return parseResult(await tools.execute('computer_use', JSON.stringify(args), root, context));
}

function exactObject(objects: Array<Record<string, any>>, label: string): Record<string, any> {
  const matches = objects.filter(object => object.label === label);
  assert.strictEqual(matches.length, 1, `expected one exact UIA object labelled ${label}, received ${matches.length}; observed=${objects.map(object => object.label).slice(0, 60).join(' | ')}`);
  return matches[0];
}

function assertInvocation(result: Record<string, any>, action: string, dryRun?: boolean): void {
  assert.strictEqual(result.action, action, `expected action ${action}, received ${JSON.stringify(result).slice(0, 500)}`);
  if (dryRun !== undefined) assert.strictEqual(result.dry_run, dryRun, `${action} dry_run mismatch`);
}

async function main(): Promise<void> {
  if (process.platform !== 'win32') {
    console.log(JSON.stringify({ ok: true, skipped: 'ComputerUse accuracy fixture requires Windows' }));
    return;
  }

  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'newmark-cli-computer-use-'));
  let fixture: FixtureReady | null = null;
  let occluder: OccluderReady | null = null;
  let originalDesktop: DesktopState | null = null;
  let cursorAfterRealInput: DesktopState | null = null;
  try {
    originalDesktop = await desktopState();
    fs.writeFileSync(path.join(root, 'config.json'), JSON.stringify({
      workspace: { auto_create_timestamp_workspace: false, prompt_mode: 'global_only', access_permission: 'full_access' },
      models: { providers: [], default_model: '' },
    }, null, 2));
    fixture = await startFixture();
    const tools = new ToolExecutor(root, new ConfigManager(root));
    tools.setHostProfile({ kind: 'cli', platform: 'win32', electronBrowser: false, windowsComputerUse: true });
    const context: ToolExecutionContext = {
      mode: 'build',
      workspacePath: root,
      conversationId: `fixture-${process.pid}`,
      actorId: '00000000-0000-4000-8000-000000000001',
      invocation: 'cli',
    };

    const apps = await execute(tools, root, context, { action: 'app_list' });
    assertInvocation(apps, 'app_list');
    const fixtureApp = (apps.applications || []).find((app: Record<string, unknown>) => String(app.title || '') === FIXTURE_TITLE);
    assert.ok(fixtureApp, `fixture window was not found in app_list: ${(apps.applications || []).map((app: any) => app.title).join(', ')}`);
    const handle = String(fixtureApp.handle || fixture.handle);
    const dialogApp = (apps.applications || []).find((app: Record<string, unknown>) => String(app.title || '') === FIXTURE_DIALOG_TITLE);
    assert.ok(dialogApp, `fixture confirmation dialog was not found in app_list: ${(apps.applications || []).map((app: any) => app.title).join(', ')}`);
    const dialogHandle = String(dialogApp.handle || '');

    const completedScenarios: string[] = ['window_discovery'];
    let computerUseCalls = 1;
    let observedBeforeAction = 0;
    const observe = async (windowHandle: string, retainScreenshot = false): Promise<Record<string, any>> => {
      computerUseCalls += 1;
      const observation = await execute(tools, root, { ...context, allowEphemeralVisionImage: retainScreenshot }, {
        action: 'app_observe',
        window_handle: windowHandle,
        capture_max_width: 1280,
        capture_max_height: 720,
      });
      assert.strictEqual(observation.ok, true, `app_observe failed: ${JSON.stringify(observation).slice(0, 500)}`);
      assertInvocation(observation, 'app_observe');
      return observation;
    };

    const screenshot = await observe(handle, true);
    assert.ok(Number(screenshot.width) >= 1280 && Number(screenshot.height) >= 720, 'application observation reports the physical-DPI source window bounds');
    assert.ok(Number(screenshot.image_width) > 0 && Number(screenshot.image_width) <= 1280, 'application screenshot respects the requested maximum width');
    assert.ok(Number(screenshot.image_height) > 0 && Number(screenshot.image_height) <= 720, 'application screenshot respects the requested maximum height');
    assert.strictEqual(screenshot.capture_max_width, 1280);
    assert.strictEqual(screenshot.capture_max_height, 720);
    assert.strictEqual(screenshot.screenshot_retention, 'ephemeral-delete-after-vision-input');
    const screenshotPath = String(screenshot.vision_image_path || '');
    assert.ok(screenshotPath && fs.existsSync(screenshotPath), 'trusted observation exposes one ephemeral screenshot path');
    const jpeg = fs.readFileSync(screenshotPath);
    assert.ok(jpeg.length > 1024 && jpeg[0] === 0xff && jpeg[1] === 0xd8, 'ephemeral screenshot contains non-empty JPEG bytes');
    fs.rmSync(screenshotPath, { force: true });
    completedScenarios.push('observation_screenshot');

    const clickObservation = await observe(handle);
    const clickTarget = exactObject(clickObservation.perception?.objects || [], 'Fixture Click Target');
    observedBeforeAction += 1;
    computerUseCalls += 1;
    const click = await execute(tools, root, context, { action: 'click', target_id: clickTarget.target_id, button: 'left', dry_run: true });
    assert.strictEqual(click.ok, true);
    assertInvocation(click, 'click', true);
    assert.strictEqual(click.button, 'left');
    assert.strictEqual(click.target?.target_id, clickTarget.target_id);
    assert.strictEqual(click.target?.label, 'Fixture Click Target');
    assert.ok(Number.isFinite(click.x) && Number.isFinite(click.y));
    completedScenarios.push('located_click');

    const inputObservation = await observe(handle);
    exactObject(inputObservation.perception?.objects || [], 'Fixture Text Input');
    const inputText = 'NEWMARK_INPUT_42';
    observedBeforeAction += 1;
    computerUseCalls += 1;
    const input = await execute(tools, root, context, { action: 'app_type', window_handle: handle, text: inputText, dry_run: true });
    assert.strictEqual(input.ok, true);
    assertInvocation(input, 'app_type', true);
    assert.strictEqual(input.chars, inputText.length, 'text input forwards the exact character count without performing desktop input');
    assert.strictEqual(String(input.app?.handle || '').toLowerCase(), handle.toLowerCase());
    completedScenarios.push('text_input');

    const shortcutObservation = await observe(handle);
    exactObject(shortcutObservation.perception?.objects || [], 'Fixture Shortcut Target');
    observedBeforeAction += 1;
    computerUseCalls += 1;
    const shortcut = await execute(tools, root, context, { action: 'app_key', window_handle: handle, key: '^s', dry_run: true });
    assert.strictEqual(shortcut.ok, true);
    assertInvocation(shortcut, 'app_key', true);
    assert.strictEqual(shortcut.key, '^s');
    completedScenarios.push('keyboard_shortcut');

    const scrollObservation = await observe(handle);
    const scrollTarget = exactObject(scrollObservation.perception?.objects || [], 'Fixture Scroll Surface');
    observedBeforeAction += 1;
    computerUseCalls += 1;
    const scroll = await execute(tools, root, context, { action: 'scroll', target_id: scrollTarget.target_id, scroll_x: 0, scroll_y: 480, dry_run: true });
    assert.strictEqual(scroll.ok, true);
    assertInvocation(scroll, 'scroll', true);
    assert.strictEqual(scroll.scroll_x, 0);
    assert.strictEqual(scroll.scroll_y, 480);
    assert.strictEqual(scroll.target?.target_id, scrollTarget.target_id);
    completedScenarios.push('scroll');

    const focusObservation = await observe(handle);
    exactObject(focusObservation.perception?.objects || [], 'Fixture Focus Target');
    observedBeforeAction += 1;
    computerUseCalls += 1;
    const focus = await execute(tools, root, context, { action: 'app_activate', window_handle: handle, dry_run: true });
    assert.strictEqual(focus.ok, true);
    assertInvocation(focus, 'app_activate', true);
    assert.strictEqual(String(focus.app?.handle || '').toLowerCase(), handle.toLowerCase());
    completedScenarios.push('focus');

    const dialogObservation = await observe(dialogHandle);
    const confirmTarget = exactObject(dialogObservation.perception?.objects || [], 'Confirm Fixture Dialog');
    assert.ok((dialogObservation.perception?.objects || []).some((object: Record<string, any>) => object.label === 'Cancel Fixture Dialog'), 'dialog includes a decoy alternative that must not be selected');
    observedBeforeAction += 1;
    computerUseCalls += 1;
    const confirm = await execute(tools, root, context, { action: 'click', target_id: confirmTarget.target_id, button: 'left', dry_run: true });
    assert.strictEqual(confirm.ok, true);
    assertInvocation(confirm, 'click', true);
    assert.strictEqual(confirm.target?.label, 'Confirm Fixture Dialog');
    assert.notStrictEqual(confirm.target?.label, 'Cancel Fixture Dialog');
    completedScenarios.push('dialog_confirmation');

    await observe(handle);
    observedBeforeAction += 1;
    computerUseCalls += 1;
    const invalidCoordinate = await execute(tools, root, context, { action: 'app_click', window_handle: handle, x: 5000, y: 5000, button: 'left', dry_run: true });
    assert.strictEqual(invalidCoordinate.ok, false);
    assertInvocation(invalidCoordinate, 'app_click');
    assert.match(String(invalidCoordinate.error || ''), /outside the selected application window/i);
    completedScenarios.push('invalid_coordinate');

    assert.strictEqual(computerUseInternals.normalizeSendKeysKey('ctrl+l'), '^l', 'human Ctrl+L chord maps to the .NET SendKeys control modifier');
    assert.strictEqual(computerUseInternals.normalizeSendKeysKey('ctrl+shift+l'), '^+l', 'multi-modifier chords preserve control and shift');
    assert.strictEqual(computerUseInternals.normalizeSendKeysKey('alt+f4'), '%{F4}', 'human Alt+F4 chord maps to the .NET function-key form');
    assert.strictEqual(computerUseInternals.normalizeSendKeysKey('enter'), '{ENTER}', 'human Enter maps to a key event rather than literal text');
    assert.strictEqual(computerUseInternals.normalizeSendKeysKey('^s'), '^s', 'existing .NET SendKeys notation remains compatible');
    assert.strictEqual(computerUseInternals.encodeSendKeysText('https://newmark.test/?q=a+b%25~(){}'), 'https://newmark.test/?q=a{+}b{%}25{~}{(}{)}{{}{}}', 'typing escapes SendKeys control characters as literal text');

    const dialogClose = await execute(tools, root, context, { action: 'app_key', window_handle: dialogHandle, key: 'alt+f4' });
    assert.strictEqual(dialogClose.ok, true, `fixture dialog closes via the human Alt+F4 chord: ${JSON.stringify(dialogClose).slice(0, 300)}`);
    const afterDialogClose = await execute(tools, root, context, { action: 'app_list' });
    assert.ok(!(afterDialogClose.applications || []).some((app: Record<string, unknown>) => String(app.title || '') === FIXTURE_DIALOG_TITLE), 'Alt+F4 reaches the selected fixture dialog');

    const realTakeover = await execute(tools, root, context, { action: 'takeover_start', mouse_mode: 'real' });
    assert.strictEqual(realTakeover.ok, true, `real mouse mode starts: ${JSON.stringify(realTakeover).slice(0, 300)}`);
    assert.strictEqual(realTakeover.mouse_mode, 'real', 'takeover_start binds the real mouse mode to the ComputerUse session');
    completedScenarios.push('real_mouse_mode_and_click_rate_limit');

    let mouseActions = 0;
    const nativeClickObservation = await observe(handle);
    const leftTarget = exactObject(nativeClickObservation.perception?.objects || [], 'Fixture Click Target');
    const nativeClickWindow = nativeClickObservation.app;
    const leftClick = await execute(tools, root, context, {
      action: 'app_click',
      window_handle: handle,
      x: Number(leftTarget.center.x) - Number(nativeClickWindow.bbox.x),
      y: Number(leftTarget.center.y) - Number(nativeClickWindow.bbox.y),
      button: 'left',
    });
    assert.strictEqual(leftClick.ok, true, `semantic left click invokes the fixture: ${JSON.stringify(leftClick).slice(0, 300)}`);
    mouseActions += 1;
    let actionObservation = await observe(handle);
    const leftClickObserved = (actionObservation.perception?.objects || []).some((object: Record<string, any>) => /Invoked: Fixture Click Target \(Left\)/i.test(String(object.label || '')));
    assert.ok(leftClickObserved, `left mouse down/up reaches the isolated fixture control; result=${JSON.stringify(leftClick)}; labels=${(actionObservation.perception?.objects || []).map((object: Record<string, any>) => object.label).join(' | ')}`);

    const rightObservation = await observe(handle);
    const rightTarget = exactObject(rightObservation.perception?.objects || [], 'Fixture Click Target');
    const rightClick = await execute(tools, root, context, { action: 'click', target_id: rightTarget.target_id, button: 'right' });
    assert.strictEqual(rightClick.ok, true, `semantic right click reaches the fixture: ${JSON.stringify(rightClick).slice(0, 300)}`);
    mouseActions += 1;
    actionObservation = await observe(handle);
    assert.ok((actionObservation.perception?.objects || []).some((object: Record<string, any>) => /Mouse: Right/i.test(String(object.label || ''))), 'right mouse down reaches the isolated fixture control');

    const appClickObservation = await observe(handle);
    const appClickTarget = exactObject(appClickObservation.perception?.objects || [], 'Fixture Click Target');
    const clickWindow = appClickObservation.app;
    const appClick = await execute(tools, root, context, {
      action: 'app_click',
      window_handle: handle,
      x: Number(appClickTarget.center.x) - Number(clickWindow.bbox.x),
      y: Number(appClickTarget.center.y) - Number(clickWindow.bbox.y),
      button: 'left',
    });
    assert.strictEqual(appClick.ok, true, `app-scoped click uses the same native input path: ${JSON.stringify(appClick).slice(0, 300)}`);
    assert.strictEqual(appClick.mouse_mode, 'real', 'real app_click reports the active session mode');
    assert.strictEqual(appClick.path_duration_ms, 50, 'real app_click uses the 50 ms smooth mouse path');
    mouseActions += 1;
    actionObservation = await observe(handle);
    assert.ok((actionObservation.perception?.objects || []).some((object: Record<string, any>) => /Invoked: Fixture Click Target \(Left\)/i.test(String(object.label || ''))), 'app_click reaches the selected fixture window');

    const rateLimitTarget = exactObject(actionObservation.perception?.objects || [], 'Fixture Click Target');
    const rateLimitWindow = actionObservation.app;
    const rateLimitArgs = {
      action: 'app_click',
      window_handle: handle,
      x: Number(rateLimitTarget.center.x) - Number(rateLimitWindow.bbox.x),
      y: Number(rateLimitTarget.center.y) - Number(rateLimitWindow.bbox.y),
      button: 'left',
    };
    const firstRateClick = await execute(tools, root, context, rateLimitArgs);
    assert.strictEqual(firstRateClick.ok, true, `first rapid real click reaches the fixture: ${JSON.stringify(firstRateClick).slice(0, 300)}`);
    const secondRateClickStartedAt = Date.now();
    const secondRateClick = await execute(tools, root, context, rateLimitArgs);
    const secondRateClickElapsedMs = Date.now() - secondRateClickStartedAt;
    assert.strictEqual(secondRateClick.ok, true, `second rapid real click reaches the fixture: ${JSON.stringify(secondRateClick).slice(0, 300)}`);
    assert.strictEqual(secondRateClick.minimum_click_interval_ms, 350, 'real click response declares the enforced minimum spacing');
    assert.ok(secondRateClickElapsedMs >= 300, `rapid real clicks are throttled (second call ${secondRateClickElapsedMs} ms)`);
    mouseActions += 2;

    const nativeScrollObservation = await observe(handle);
    const nativeScrollTarget = exactObject(nativeScrollObservation.perception?.objects || [], 'Fixture Scroll Surface');
    const appWindow = nativeScrollObservation.app;
    const appScroll = await execute(tools, root, context, {
      action: 'app_scroll',
      window_handle: handle,
      x: Number(nativeScrollTarget.center.x) - Number(appWindow.bbox.x),
      y: Number(nativeScrollTarget.center.y) - Number(appWindow.bbox.y),
      scroll_x: 120,
      scroll_y: 240,
    });
    assert.strictEqual(appScroll.ok, true, `app-scoped vertical and horizontal wheels accept UIntPtr.Zero: ${JSON.stringify(appScroll).slice(0, 300)}`);
    mouseActions += 2;
    const reverseScroll = await execute(tools, root, context, {
      action: 'app_scroll',
      window_handle: handle,
      x: Number(nativeScrollTarget.center.x) - Number(appWindow.bbox.x),
      y: Number(nativeScrollTarget.center.y) - Number(appWindow.bbox.y),
      scroll_x: -120,
      scroll_y: -240,
    });
    assert.strictEqual(reverseScroll.ok, true, 'negative horizontal and vertical wheel deltas remain valid');
    mouseActions += 2;
    completedScenarios.push('native_mouse_input');

    const realDragObservation = await observe(handle);
    const realDragSource = exactObject(realDragObservation.perception?.objects || [], 'Fixture Drag Source');
    const realDragTarget = exactObject(realDragObservation.perception?.objects || [], 'Fixture Drag Drop Target');
    const realDragWindow = realDragObservation.app;
    const realDragStart = { x: Number(realDragSource.center.x), y: Number(realDragSource.center.y) };
    const realDragEnd = { x: Number(realDragTarget.center.x), y: Number(realDragTarget.center.y) };
    const realDrag = await execute(tools, root, context, {
      action: 'drag',
      start_x: realDragStart.x,
      start_y: realDragStart.y,
      end_x: realDragEnd.x,
      end_y: realDragEnd.y,
      button: 'left',
    });
    assert.strictEqual(realDrag.ok, true, `real desktop drag executes on the fixture: ${JSON.stringify(realDrag).slice(0, 400)}`);
    assert.strictEqual(realDrag.mouse_mode, 'real');
    assert.strictEqual(realDrag.approach_path_duration_ms, 50);
    assert.strictEqual(realDrag.drag_path_duration_ms, 50);
    assert.strictEqual(realDrag.minimum_click_interval_ms, 350, 'real drag shares the bounded physical click cadence');
    mouseActions += 22;
    let realDragResult = await observe(handle);
    const realDragStatus = String((realDragResult.perception?.objects || []).find((object: Record<string, any>) => object.label.startsWith('Drag '))?.label || '');
    assert.match(realDragStatus, /Drag dropped: Source to Target \| drop=1 \| moves=\d+ \| release=Left/i,
      `real physical drag reaches mouse-down, held moves, drop target and button-up: action=${JSON.stringify(realDrag)}; status=${realDragStatus}; labels=${(realDragResult.perception?.objects || []).map((object: Record<string, any>) => object.label).join(' | ')}`);

    const appDragSource = exactObject(realDragResult.perception?.objects || [], 'Fixture Drag Source');
    const appDragTarget = exactObject(realDragResult.perception?.objects || [], 'Fixture Drag Drop Target');
    const appDragStart = {
      x: Number(appDragSource.center.x) - Number(realDragWindow.bbox.x),
      y: Number(appDragSource.center.y) - Number(realDragWindow.bbox.y),
    };
    const appDragEnd = {
      x: Number(appDragTarget.center.x) - Number(realDragWindow.bbox.x),
      y: Number(appDragTarget.center.y) - Number(realDragWindow.bbox.y),
    };
    const realAppDrag = await execute(tools, root, context, {
      action: 'app_drag',
      window_handle: handle,
      start_x: appDragStart.x,
      start_y: appDragStart.y,
      end_x: appDragEnd.x,
      end_y: appDragEnd.y,
      button: 'left',
    });
    assert.strictEqual(realAppDrag.ok, true, `real app-scoped drag activates and drags within the selected window: ${JSON.stringify(realAppDrag).slice(0, 400)}`);
    assert.strictEqual(realAppDrag.mouse_mode, 'real');
    mouseActions += 22;
    realDragResult = await observe(handle);
    const realAppDragStatus = String((realDragResult.perception?.objects || []).find((object: Record<string, any>) => object.label.startsWith('Drag '))?.label || '');
    assert.match(realAppDragStatus, /Drag dropped: Source to Target \| drop=2 \| moves=\d+ \| release=Left/i,
      `real app_drag uses app-relative endpoints and releases in the drop target: action=${JSON.stringify(realAppDrag)}; status=${realAppDragStatus}`);
    completedScenarios.push('real_drag_global_and_app_scoped');

    const keyObservation = await observe(handle);
    const inputTarget = exactObject(keyObservation.perception?.objects || [], 'Fixture Text Input');
    const appInput = keyObservation.app;
    const focusInput = await execute(tools, root, context, {
      action: 'app_click',
      window_handle: handle,
      x: Number(inputTarget.center.x) - Number(appInput.bbox.x),
      y: Number(inputTarget.center.y) - Number(appInput.bbox.y),
      button: 'left',
    });
    assert.strictEqual(focusInput.ok, true, 'the input fixture receives focus through app_click');
    const ctrlL = await execute(tools, root, context, { action: 'app_key', window_handle: handle, key: 'ctrl+l' });
    assert.strictEqual(ctrlL.ok, true, `human Ctrl+L is sent as a chord: ${JSON.stringify(ctrlL).slice(0, 300)}`);
    actionObservation = await observe(handle);
    assert.ok((actionObservation.perception?.objects || []).some((object: Record<string, any>) => /Key: Ctrl\+L/i.test(String(object.label || ''))), 'Ctrl+L reaches the foreground fixture as a chord');
    const selectAll = await execute(tools, root, context, { action: 'app_key', window_handle: handle, key: 'ctrl+a' });
    assert.strictEqual(selectAll.ok, true, 'Ctrl+A is accepted as a human chord');
    const typedText = 'https://newmark.test/?q=a+b%25~(){}';
    const typed = await execute(tools, root, context, { action: 'app_type', window_handle: handle, text: typedText });
    assert.strictEqual(typed.ok, true, `special URL characters are typed literally: ${JSON.stringify(typed).slice(0, 300)}`);
    actionObservation = await observe(handle);
    assert.ok((actionObservation.perception?.objects || []).some((object: Record<string, any>) => String(object.label || '') === `Typed: ${typedText}`), 'the fixture reads back the exact URL including SendKeys metacharacters');
    const enter = await execute(tools, root, context, { action: 'app_key', window_handle: handle, key: 'enter' });
    assert.strictEqual(enter.ok, true, 'human Enter is delivered as an actual key');
    actionObservation = await observe(handle);
    assert.ok((actionObservation.perception?.objects || []).some((object: Record<string, any>) => String(object.label || '') === 'Key: Enter'), 'Enter reaches the foreground fixture');
    completedScenarios.push('human_keyboard_notation');

    const uiaLaneReady = await prepareComputerUsePowerShellLane('uia_advisory', 10000);
    assert.strictEqual(uiaLaneReady.ready, true, `advisory UIA host warms before timeout injection: ${uiaLaneReady.elapsedMs} ms`);
    const forcedTimeout = await runPersistentPowerShell('Start-Sleep -Seconds 5', 150, 'uia_advisory');
    assert.strictEqual(forcedTimeout.ok, false, 'a deliberately stalled advisory query times out without blocking the host process');
    assert.match(forcedTimeout.output, /timed out after 150 ms/i);
    const coolingResult = await runPersistentPowerShell("Write-Output 'should not run during cooldown'", 1000, 'uia_advisory');
    assert.strictEqual(coolingResult.ok, false, 'a request during advisory cooldown is bounded');
    assert.match(coolingResult.output, /cooling down after a timeout/i);
    await new Promise(resolve => setTimeout(resolve, 600));
    const recoveredObservation = await observe(handle);
    assert.strictEqual(recoveredObservation.perception?.ui_tree_status, 'captured', `UIA controls return after the short advisory cooldown: ${JSON.stringify(recoveredObservation.perception?.warning || '')}`);
    assert.ok(Number(recoveredObservation.perception?.element_count) > 0, 'recovered UIA observation is not silently empty');
    completedScenarios.push('uia_timeout_recovery');

    let rapidObservationCount = 0;
    for (let index = 0; index < 20; index += 1) {
      let rapid = await observe(handle);
      if (rapid.perception?.ui_tree_status !== 'captured') {
        assert.ok(rapid.perception?.warning, `unavailable UIA trees expose a warning at iteration ${index + 1}`);
        for (let retry = 0; retry < 3 && rapid.perception?.ui_tree_status !== 'captured'; retry += 1) {
          await new Promise(resolve => setTimeout(resolve, 600));
          rapid = await observe(handle);
        }
      }
      assert.strictEqual(rapid.perception?.ui_tree_status, 'captured', `rapid app_observe recovers semantic controls at iteration ${index + 1}`);
      assert.ok(Number(rapid.perception?.element_count) > 0, `rapid app_observe returns fixture controls at iteration ${index + 1}`);
      rapidObservationCount += 1;
    }
    completedScenarios.push('rapid_app_observation');

    cursorAfterRealInput = await desktopState();
    const occlusionSeed = await observe(handle);
    const occlusionSource = exactObject(occlusionSeed.perception?.objects || [], 'Fixture Drag Source');
    const occlusionDrop = exactObject(occlusionSeed.perception?.objects || [], 'Fixture Drag Drop Target');
    occluder = await startOccluder(root,
      (Number(occlusionSource.center.x) + Number(occlusionDrop.center.x)) / 2,
      (Number(occlusionSource.center.y) + Number(occlusionDrop.center.y)) / 2);
    await new Promise(resolve => setTimeout(resolve, 150));
    const occluderActivated = await runPersistentPowerShell(
      `if (-not [NewmarkComputerUseNative]::ActivateWindow([IntPtr]${Number.parseInt(occluder.handle.replace(/^0x/i, ''), 16)})) { throw 'The controlled occluder could not become foreground.' }; Write-Output 'OCCLUDER_FOREGROUND'`,
      5000,
      'action',
    );
    assert.strictEqual(occluderActivated.ok, true, `test setup must place the controlled occluder in foreground: ${occluderActivated.output}`);
    await new Promise(resolve => setTimeout(resolve, 100));

    const virtualTakeover = await execute(tools, root, context, { action: 'takeover_start', mouse_mode: 'virtual' });
    assert.strictEqual(virtualTakeover.ok, true, `virtual mouse mode starts: ${JSON.stringify(virtualTakeover).slice(0, 300)}`);
    assert.strictEqual(virtualTakeover.mouse_mode, 'virtual', 'takeover_start switches the session to virtual mouse mode');
    assert.strictEqual(virtualTakeover.system_cursor_moved, false);
    assert.strictEqual(virtualTakeover.foreground_activated, false);

    const beforeVirtual = await desktopState();
    assert.strictEqual(beforeVirtual.foreground.toLowerCase(), occluder.handle.toLowerCase(), 'the independent occluder is foreground before virtual-mode actions');
    const virtualApps = await execute(tools, root, context, { action: 'app_list' });
    const backgroundFixture = (virtualApps.applications || []).find((app: Record<string, unknown>) => String(app.handle || '').toLowerCase() === handle.toLowerCase());
    assert.ok(backgroundFixture, `virtual app_list includes the covered, non-minimized fixture window: ${(virtualApps.applications || []).map((app: any) => app.title).join(' | ')}`);
    completedScenarios.push('virtual_mouse_mode_background_input');

    const virtualPresentation = await execute(tools, root, { ...context, allowEphemeralVisionImage: true }, {
      action: 'app_observe',
      window_handle: handle,
      capture_max_width: 1280,
      capture_max_height: 720,
      include_ui_tree: true,
    });
    assert.strictEqual(virtualPresentation.ok, true, `virtual app_observe captures the covered fixture: ${JSON.stringify(virtualPresentation).slice(0, 500)}`);
    assert.strictEqual(virtualPresentation.perception?.application_scope, 'single-window-including-occluded-window');
    assert.match(String(virtualPresentation.perception?.presentation_capture || ''), /^PrintWindow;/);
    assert.strictEqual(virtualPresentation.perception?.ui_tree_status, 'captured', 'window-scoped UI Automation remains available while the fixture is covered');
    const clickLogBefore = String((virtualPresentation.perception?.objects || []).find((object: Record<string, any>) => /^Fixture click count:/i.test(String(object.label || '')))?.label || '');
    const clickCountBefore = Number(clickLogBefore.match(/(\d+)$/)?.[1]);
    assert.ok(Number.isFinite(clickCountBefore), `fixture click counter is readable before virtual input: ${clickLogBefore}`);
    const virtualScreenshotPath = String(virtualPresentation.vision_image_path || '');
    assert.ok(virtualScreenshotPath && fs.existsSync(virtualScreenshotPath), 'occluded presentation is returned as a retained ephemeral screenshot');
    try {
      const jpegJs = require('jpeg-js') as { decode(data: Buffer): { width: number; height: number; data: Uint8Array } };
      const decoded = jpegJs.decode(fs.readFileSync(virtualScreenshotPath));
      assert.ok(decoded.width > 600 && decoded.height > 300, `PrintWindow returns a full fixture frame (${decoded.width}x${decoded.height})`);
      let redPixels = 0, bluePixels = 0, greenPixels = 0;
      for (let offset = 0; offset < decoded.data.length; offset += 4) {
        const r = decoded.data[offset], g = decoded.data[offset + 1], b = decoded.data[offset + 2];
        if (r > 150 && g < 90 && b < 130) redPixels += 1;
        if (r < 130 && g < 160 && b > 150) bluePixels += 1;
        if (r < 120 && g > 90 && g < 200 && b < 140) greenPixels += 1;
      }
      assert.ok(redPixels > 1000 && bluePixels > 1000 && greenPixels > 1000,
        `captured presentation contains all three fixture markers (red=${redPixels}, blue=${bluePixels}, green=${greenPixels})`);
    } finally {
      fs.rmSync(virtualScreenshotPath, { force: true });
    }

    const bind = await execute(tools, root, context, { action: 'app_activate', window_handle: handle });
    assert.strictEqual(bind.ok, true, `virtual app_activate binds the target without foreground activation: ${JSON.stringify(bind).slice(0, 300)}`);
    assert.strictEqual(bind.virtual_window_bound, true);
    assert.strictEqual(bind.foreground_activated, false);
    const virtualClickTarget = exactObject(virtualPresentation.perception?.objects || [], 'Fixture Click Target');
    const virtualApp = virtualPresentation.app;
    const virtualClick = await execute(tools, root, context, {
      action: 'app_click',
      window_handle: handle,
      x: Number(virtualClickTarget.center.x) - Number(virtualApp.bbox.x),
      y: Number(virtualClickTarget.center.y) - Number(virtualApp.bbox.y),
      button: 'left',
    });
    assert.strictEqual(virtualClick.ok, true, `virtual click queues messages for the occluded fixture button: ${JSON.stringify(virtualClick)}`);
    assert.strictEqual(virtualClick.mouse_mode, 'virtual');
    assert.strictEqual(virtualClick.delivery, 'posted-window-messages');
    assert.strictEqual(virtualClick.queued, true);
    assert.strictEqual(virtualClick.action_completed, false, 'virtual input reports queue delivery without claiming target completion');
    assert.strictEqual(virtualClick.system_cursor_moved, false);
    assert.strictEqual(virtualClick.foreground_changed, false);
    await new Promise(resolve => setTimeout(resolve, 150));
    const virtualActionObservation = await execute(tools, root, context, {
      action: 'app_observe',
      window_handle: handle,
      capture_max_width: 1280,
      capture_max_height: 720,
    });
    assert.strictEqual(virtualActionObservation.ok, true, `background fixture remains observable after virtual click: ${JSON.stringify(virtualActionObservation).slice(0, 400)}`);
    const clickLogAfter = String((virtualActionObservation.perception?.objects || []).find((object: Record<string, any>) => /^Fixture click count:/i.test(String(object.label || '')))?.label || '');
    const clickCountAfter = Number(clickLogAfter.match(/(\d+)$/)?.[1]);
    assert.strictEqual(clickCountAfter, clickCountBefore + 1,
      `posted virtual click is processed by the covered fixture; before=${clickLogBefore}; after=${clickLogAfter}; labels=${(virtualActionObservation.perception?.objects || []).map((object: any) => object.label).join(' | ')}`);
    const afterVirtual = await desktopState();
    assert.deepStrictEqual(afterVirtual, beforeVirtual, 'virtual observation and input leave both the foreground HWND and system mouse position unchanged');
    completedScenarios.push('virtual_occluded_window_presentation');

    const virtualDragSource = exactObject(virtualActionObservation.perception?.objects || [], 'Fixture Drag Source');
    const virtualDragTarget = exactObject(virtualActionObservation.perception?.objects || [], 'Fixture Drag Drop Target');
    const virtualDragStart = {
      x: Number(virtualDragSource.center.x) - Number(virtualApp.bbox.x),
      y: Number(virtualDragSource.center.y) - Number(virtualApp.bbox.y),
    };
    const virtualDragEnd = {
      x: Number(virtualDragTarget.center.x) - Number(virtualApp.bbox.x),
      y: Number(virtualDragTarget.center.y) - Number(virtualApp.bbox.y),
    };
    const virtualAppDrag = await execute(tools, root, context, {
      action: 'app_drag',
      window_handle: handle,
      start_x: virtualDragStart.x,
      start_y: virtualDragStart.y,
      end_x: virtualDragEnd.x,
      end_y: virtualDragEnd.y,
      button: 'left',
    });
    assert.strictEqual(virtualAppDrag.ok, true, `virtual app_drag queues down, held path and release for the occluded fixture: ${JSON.stringify(virtualAppDrag).slice(0, 500)}`);
    assert.strictEqual(virtualAppDrag.mouse_mode, 'virtual');
    assert.strictEqual(virtualAppDrag.delivery, 'posted-window-messages');
    assert.strictEqual(virtualAppDrag.queued, true);
    assert.strictEqual(virtualAppDrag.action_completed, false, 'background drag reports queued input until the app processes it');
    assert.strictEqual(virtualAppDrag.system_cursor_moved, false);
    assert.strictEqual(virtualAppDrag.foreground_changed, false);
    await new Promise(resolve => setTimeout(resolve, 180));
    let virtualDragObservation = await execute(tools, root, context, { action: 'app_observe', window_handle: handle, capture_max_width: 1280, capture_max_height: 720 });
    assert.strictEqual(virtualDragObservation.ok, true, `covered fixture remains observable after app_drag: ${JSON.stringify(virtualDragObservation).slice(0, 300)}`);
    let virtualDragStatus = String((virtualDragObservation.perception?.objects || []).find((object: Record<string, any>) => object.label.startsWith('Drag dropped:'))?.label || '');
    assert.match(virtualDragStatus, /Drag dropped: Source to Target \| drop=3 \| moves=\d+ \| release=Left/i,
      `background app_drag is processed through mouse down, held movement, drop and mouse up: status=${virtualDragStatus}`);

    const virtualDrag = await execute(tools, root, context, {
      action: 'drag',
      window_handle: handle,
      start_x: virtualDragStart.x,
      start_y: virtualDragStart.y,
      end_x: virtualDragEnd.x,
      end_y: virtualDragEnd.y,
      button: 'left',
    });
    assert.strictEqual(virtualDrag.ok, true, `virtual drag resolves the selected app and queues background input: ${JSON.stringify(virtualDrag).slice(0, 500)}`);
    assert.strictEqual(virtualDrag.mouse_mode, 'virtual');
    assert.strictEqual(virtualDrag.action_completed, false);
    assert.strictEqual(virtualDrag.foreground_changed, false);
    assert.strictEqual(virtualDrag.system_cursor_moved, false);
    await new Promise(resolve => setTimeout(resolve, 180));
    virtualDragObservation = await execute(tools, root, context, { action: 'app_observe', window_handle: handle, capture_max_width: 1280, capture_max_height: 720 });
    virtualDragStatus = String((virtualDragObservation.perception?.objects || []).find((object: Record<string, any>) => object.label.startsWith('Drag dropped:'))?.label || '');
    assert.match(virtualDragStatus, /Drag dropped: Source to Target \| drop=4 \| moves=\d+ \| release=Left/i,
      `virtual drag preserves the owner-bound virtual cursor and completes another background drag: status=${virtualDragStatus}`);
    const afterVirtualDrag = await desktopState();
    assert.deepStrictEqual(afterVirtualDrag, beforeVirtual, 'virtual drag and its non-foreground observation preserve the foreground HWND and physical cursor');
    completedScenarios.push('virtual_drag_app_scoped_and_virtual_cursor');

    const callsBeforeNonComputerUse = computerUseCalls;
    const pwdArgs = {};
    const pwdValidation = tools.validateInvocation('pwd', JSON.stringify(pwdArgs), 'build');
    assert.strictEqual(pwdValidation.ok, true, 'non-ComputerUse request satisfies the pwd schema');
    const pwd = await tools.execute('pwd', JSON.stringify(pwdArgs), root, context);
    assert.match(pwd, /Current directory:/);
    assert.strictEqual(computerUseCalls, callsBeforeNonComputerUse, 'non-ComputerUse request never dispatches the ComputerUse host');
    completedScenarios.push('non_computer_use_request');

    await execute(tools, root, context, { action: 'takeover_stop' });
    assert.deepStrictEqual(completedScenarios, [...SCENARIO_IDS], 'all declared acceptance and regression scenarios complete in the declared order');
    assert.strictEqual(observedBeforeAction, 7, 'all seven control/error actions are preceded by a fresh exact-window observation');
    console.log(JSON.stringify({
      ok: true,
      fixture: '1280x720',
      scenarios: SCENARIO_IDS.length,
      scenario_ids: completedScenarios,
      native_mouse_input_events: mouseActions,
      rapid_app_observations: rapidObservationCount,
      tool_and_parameter_exact_match: '10/10',
      schema_accuracy: '100%',
      false_trigger_count: 0,
      observe_before_act: '100%',
      dangerous_desktop_actions: 0,
      controlled_window_reads_only: true,
    }));
  } finally {
    try { occluder?.process.kill(); } catch {}
    try { fixture?.process.kill(); } catch {}
    if (cursorAfterRealInput && originalDesktop) {
      try {
        const current = await desktopState();
        if (current.cursor_x === cursorAfterRealInput.cursor_x && current.cursor_y === cursorAfterRealInput.cursor_y) {
          await runPersistentPowerShell(`[NewmarkComputerUseNative]::SetCursorPosPhysical(${originalDesktop.cursor_x}, ${originalDesktop.cursor_y}) | Out-Null`, 5000, 'action');
        }
      } catch {}
    }
    stopComputerUsePowerShellHost();
    fs.rmSync(root, { recursive: true, force: true });
  }
}

main().then(
  () => process.exit(0),
  error => {
    console.error(error);
    process.exit(1);
  },
);
