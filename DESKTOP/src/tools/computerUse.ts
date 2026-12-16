import * as fs from 'fs';
import * as path from 'path';
import * as crypto from 'crypto';
import * as os from 'os';
import { computerUsePowerShellLaneReady, prepareComputerUsePowerShellLane, runPersistentPowerShell, stopComputerUsePowerShellLane } from './computerUsePowerShellHost';
import type { ComputerUseMouseMode } from '../core/computerUseSession';

export interface ComputerUseSequenceStep {
  action: 'move' | 'click' | 'scroll' | 'wait' | 'app_activate';
  x?: number;
  y?: number;
  scrollX?: number;
  scrollY?: number;
  button?: string;
  targetId?: string;
  appTarget?: string;
  windowHandle?: string;
  durationMs?: number;
}

export interface ComputerUseOptions {
  action: string;
  mouseMode?: ComputerUseMouseMode;
  x?: number;
  y?: number;
  startX?: number;
  startY?: number;
  endX?: number;
  endY?: number;
  scrollX?: number;
  scrollY?: number;
  button?: string;
  text?: string;
  key?: string;
  targetId?: string;
  appTarget?: string;
  windowHandle?: string;
  durationMs?: number;
  duration_ms?: number;
  maxChars?: number;
  dryRun?: boolean;
  workspacePath: string;
  allowEphemeralVisionImage?: boolean;
  captureMaxWidth?: number;
  captureMaxHeight?: number;
  sparseWaitMs?: number;
  includeUiTree?: boolean;
  timeoutMs?: number;
  signal?: AbortSignal;
  gradientColors?: string[];
  gradientSpeed?: number;
  gradientWidth?: number;
  gradient_colors?: string[];
  gradient_speed?: number;
  gradient_width?: number;
  invocation?: 'agent' | 'cli';
  ownerId?: string;
  includeRawUi?: boolean;
  steps?: ComputerUseSequenceStep[];
}

interface ObservedElement {
  name: string;
  automation_id: string;
  control_type: string;
  class_name: string;
  process_id: number;
  bbox: { x: number; y: number; width: number; height: number };
  center: { x: number; y: number };
}

interface SemanticObject extends ObservedElement {
  target_id: string;
  stable_key: string;
  role: string;
  label: string;
  group: string;
  priority: number;
  allowed_actions: string[];
  risk: 'low' | 'medium';
  normalized_bbox: { x: number; y: number; width: number; height: number };
}

interface ObservationCache {
  workspacePath: string;
  objects: SemanticObject[];
  windowHandle?: string;
  width: number;
  height: number;
  at: string;
  sceneGeneration: string;
}

interface UiAutomationObservation {
  elements: ObservedElement[];
  visited: number;
  error?: string;
  elapsedMs: number;
}

const observations = new Map<string, ObservationCache>();
const virtualCursorByOwner = new Map<string, { windowHandle: string; x: number; y: number; targetHandle: string }>();
const REAL_MOUSE_MIN_CLICK_INTERVAL_MS = 350;
let lastRealMouseClickAt = 0;
let realMouseClickQueue: Promise<void> = Promise.resolve();
let takeoverOverlayPid: number | null = null;
let lastTakeoverOverlayStyle: { colors?: string[]; speed?: number; width?: number } = {};

interface AppWindowInfo {
  handle: string;
  title: string;
  process_id: number;
  process_name: string;
  class_name: string;
  bbox: { x: number; y: number; width: number; height: number };
  center: { x: number; y: number };
}

function psQuote(value: string): string {
  return `'${String(value).replace(/'/g, "''")}'`;
}

const SEND_KEYS_ALIASES: Record<string, string> = {
  enter: 'ENTER', return: 'ENTER',
  esc: 'ESC', escape: 'ESC',
  backspace: 'BACKSPACE', bksp: 'BACKSPACE',
  delete: 'DELETE', del: 'DELETE',
  insert: 'INSERT', ins: 'INSERT',
  tab: 'TAB', space: 'SPACE',
  up: 'UP', arrowup: 'UP', 'arrow-up': 'UP',
  down: 'DOWN', arrowdown: 'DOWN', 'arrow-down': 'DOWN',
  left: 'LEFT', arrowleft: 'LEFT', 'arrow-left': 'LEFT',
  right: 'RIGHT', arrowright: 'RIGHT', 'arrow-right': 'RIGHT',
  home: 'HOME', end: 'END',
  pageup: 'PGUP', 'page-up': 'PGUP', pgup: 'PGUP',
  pagedown: 'PGDN', 'page-down': 'PGDN', pgdn: 'PGDN',
  plus: '+', minus: '-',
};

function normalizeSendKeysKey(value: string): string | undefined {
  const key = String(value || '').trim();
  if (!key) return undefined;
  const lower = key.toLowerCase();
  const singleAlias = SEND_KEYS_ALIASES[lower];
  if (singleAlias) return `{${singleAlias}}`;
  if (/^f(?:[1-9]|1[0-6])$/i.test(key)) return `{${key.toUpperCase()}}`;

  const parts = key.split('+').map(part => part.trim());
  if (parts.length > 1) {
    const modifiers = new Set<string>();
    let validChord = true;
    for (const part of parts.slice(0, -1)) {
      const modifier = part.toLowerCase();
      if (modifier === 'ctrl' || modifier === 'control') modifiers.add('ctrl');
      else if (modifier === 'shift') modifiers.add('shift');
      else if (modifier === 'alt' || modifier === 'option') modifiers.add('alt');
      else { validChord = false; break; }
    }
    const baseKey = parts[parts.length - 1];
    if (validChord && modifiers.size > 0 && baseKey) {
      let base = baseKey;
      let shift = modifiers.has('shift');
      if (/^[A-Z]$/.test(base) && !shift) shift = true;
      if (/^[A-Za-z]$/.test(base)) base = base.toLowerCase();
      const alias = SEND_KEYS_ALIASES[base.toLowerCase()];
      if (alias) base = `{${alias}}`;
      else if (/^f(?:[1-9]|1[0-6])$/i.test(base)) base = `{${base.toUpperCase()}}`;
      else if (base.length !== 1) return undefined;
      const prefix = `${modifiers.has('ctrl') ? '^' : ''}${shift ? '+' : ''}${modifiers.has('alt') ? '%' : ''}`;
      return `${prefix}${base}`;
    }
  }

  // Preserve the existing .NET SendKeys notation (for example ^s or {ENTER}).
  return key;
}

function encodeSendKeysText(value: string): string {
  return String(value)
    .replace(/\r\n|\r|\n/g, '{ENTER}')
    .replace(/\t/g, '{TAB}')
    .replace(/[+^%~(){}]/g, character => `{${character}}`);
}

type ComputerUsePowerShellLane = 'action' | 'uia' | 'windows' | 'uia_advisory' | 'windows_advisory' | 'window_capture' | 'sparse';

async function runPowerShell(script: string, timeout = 30000, lane: ComputerUsePowerShellLane = 'action'): Promise<{ ok: boolean; output: string; elapsedMs: number }> {
  return await runPersistentPowerShell(script, timeout, lane);
}

function tempScreenshotDir(): string {
  const dir = path.join(os.tmpdir(), 'newmark-computer-use');
  fs.mkdirSync(dir, { recursive: true });
  const now = Date.now();
  if (now - lastScreenshotCleanupAt >= SCREENSHOT_CLEANUP_INTERVAL_MS) {
    lastScreenshotCleanupAt = now;
    cleanupStaleScreenshots({ directory: dir, now });
  }
  return dir;
}

const SCREENSHOT_FILE_BUDGET = 768 * 1024;
const SCREENSHOT_OWNER_DEATH_GRACE_MS = 30 * 1000;
const SCREENSHOT_LEGACY_TTL_MS = 24 * 60 * 60 * 1000;
const SCREENSHOT_CLEANUP_INTERVAL_MS = 60 * 1000;
const DEFAULT_CAPTURE_MAX_WIDTH = 1280;
const DEFAULT_CAPTURE_MAX_HEIGHT = 960;
const MIN_CAPTURE_MAX_WIDTH = 320;
const MIN_CAPTURE_MAX_HEIGHT = 240;
const MAX_CAPTURE_DIMENSION = 2048;
const MAX_SPARSE_WAIT_MS = 5000;
let lastScreenshotCleanupAt = 0;

interface ScreenshotCleanupOptions {
  directory?: string;
  now?: number;
  isProcessAlive?: (pid: number) => boolean;
}

function ephemeralScreenshotPath(
  kind: 'observe' | 'app',
  directory = tempScreenshotDir(),
  createdAt = Date.now(),
  ownerPid = process.pid,
  suffix = crypto.randomBytes(4).toString('hex'),
): string {
  const pid = Math.max(1, Math.floor(Number(ownerPid) || process.pid));
  const timestamp = Math.max(0, Math.floor(Number(createdAt) || Date.now()));
  const nonce = /^[a-f0-9]{8}$/i.test(String(suffix)) ? String(suffix).toLowerCase() : crypto.randomBytes(4).toString('hex');
  return path.join(directory, `${kind}-p${pid}-t${timestamp}-${nonce}.jpg`);
}

function isProcessAlive(pid: number): boolean {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  if (pid === process.pid) return true;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException)?.code === 'EPERM';
  }
}

function cleanupStaleScreenshots(options: ScreenshotCleanupOptions = {}): { removed: number } {
  const directory = options.directory || path.join(os.tmpdir(), 'newmark-computer-use');
  const now = Number.isFinite(Number(options.now)) ? Number(options.now) : Date.now();
  const processAlive = options.isProcessAlive || isProcessAlive;
  const ownedPattern = /^(?:observe|app)-p([1-9]\d*)-t(\d{10,16})-[a-f0-9]{8}\.jpg$/i;
  const legacyPattern = /^(?:observe|app)-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z-[a-f0-9]{8}\.jpg$/i;
  let names: string[] = [];
  try { names = fs.readdirSync(directory); } catch { return { removed: 0 }; }
  let removed = 0;
  for (const name of names) {
    const owned = ownedPattern.exec(name);
    const isLegacy = !owned && legacyPattern.test(name);
    if (!owned && !isLegacy) continue;
    const filePath = path.join(directory, name);
    let stats: fs.Stats;
    try {
      stats = fs.lstatSync(filePath);
      if (!stats.isFile() || stats.isSymbolicLink()) continue;
    } catch {
      continue;
    }
    let shouldRemove = false;
    if (owned) {
      const ownerPid = Number(owned[1]);
      const createdAt = Number(owned[2]);
      const ageMs = Math.max(0, now - createdAt);
      if (ageMs >= SCREENSHOT_OWNER_DEATH_GRACE_MS) {
        let ownerAlive = true;
        try { ownerAlive = processAlive(ownerPid); } catch { ownerAlive = true; }
        shouldRemove = !ownerAlive;
      }
    } else {
      shouldRemove = Math.max(0, now - stats.mtimeMs) >= SCREENSHOT_LEGACY_TTL_MS;
    }
    if (!shouldRemove) continue;
    try {
      fs.unlinkSync(filePath);
      removed += 1;
    } catch {}
  }
  return { removed };
}

cleanupStaleScreenshots();
const staleScreenshotCleanupTimer = setInterval(() => cleanupStaleScreenshots(), SCREENSHOT_CLEANUP_INTERVAL_MS);
staleScreenshotCleanupTimer.unref();

function boundedCaptureDimension(value: number | undefined, fallback: number, minimum: number): number {
  const requested = Number(value);
  if (!Number.isFinite(requested) || requested <= 0) return fallback;
  return Math.min(MAX_CAPTURE_DIMENSION, Math.max(minimum, Math.floor(requested)));
}

function captureBounds(maxWidth?: number, maxHeight?: number): { maxWidth: number; maxHeight: number } {
  return {
    maxWidth: boundedCaptureDimension(maxWidth, DEFAULT_CAPTURE_MAX_WIDTH, MIN_CAPTURE_MAX_WIDTH),
    maxHeight: boundedCaptureDimension(maxHeight, DEFAULT_CAPTURE_MAX_HEIGHT, MIN_CAPTURE_MAX_HEIGHT),
  };
}

function removeEphemeralScreenshot(outPath: string): void {
  try { fs.unlinkSync(outPath); } catch {}
}

function captureFailure(action: 'observe' | 'app_observe', app?: AppWindowInfo): Record<string, unknown> {
  return {
    ok: false,
    action,
    error: 'Native screenshot capture failed.',
    ...(app ? { app } : {}),
  };
}

function jpegCaptureScript(outPath: string, boundsScript: string[], requestedMaxWidth?: number, requestedMaxHeight?: number, captureWindowHandle?: string, expectedProcessId?: number): string {
  const { maxWidth, maxHeight } = captureBounds(requestedMaxWidth, requestedMaxHeight);
  const captureScript = captureWindowHandle
    ? [
      `$captureHwnd = [IntPtr]${Number.parseInt(String(captureWindowHandle).replace(/^0x/i, ''), 16) || 0}`,
      'if (-not [NewmarkComputerUseExtendedNative]::IsWindow($captureHwnd)) { throw "Window handle is no longer valid." }',
      ...(Number.isFinite(Number(expectedProcessId)) && Number(expectedProcessId) > 0 ? [`if ([NewmarkComputerUseExtendedNative]::GetProcessId($captureHwnd) -ne ${Math.floor(Number(expectedProcessId))}) { throw "Window handle ownership changed before capture." }`] : []),
      'if ([NewmarkComputerUseExtendedNative]::IsIconic($captureHwnd)) { throw "A minimized window has no capturable presentation." }',
      '$captureHdc = $sourceGraphics.GetHdc()',
      'try { $captured = [NewmarkComputerUseExtendedNative]::PrintWindow($captureHwnd, $captureHdc, 2) } finally { $sourceGraphics.ReleaseHdc($captureHdc) }',
      'if (-not $captured) { throw "PrintWindow could not render this application window." }',
    ]
    : ['$sourceGraphics.CopyFromScreen($x, $y, 0, 0, (New-Object System.Drawing.Size($w,$h)))'];
  return [
    ...boundsScript,
    '$source = New-Object System.Drawing.Bitmap $w, $h',
    '$sourceGraphics = [System.Drawing.Graphics]::FromImage($source)',
    ...captureScript,
    `$maxWidth = ${maxWidth}; $maxHeight = ${maxHeight}`,
    '$scale = [Math]::Min(1.0, [Math]::Min(($maxWidth / [double]$w), ($maxHeight / [double]$h)))',
    '$imageWidth = [Math]::Max(1, [int][Math]::Round($w * $scale))',
    '$imageHeight = [Math]::Max(1, [int][Math]::Round($h * $scale))',
    '$target = New-Object System.Drawing.Bitmap $imageWidth, $imageHeight',
    '$targetGraphics = [System.Drawing.Graphics]::FromImage($target)',
    '$targetGraphics.CompositingQuality = [System.Drawing.Drawing2D.CompositingQuality]::HighSpeed',
    '$targetGraphics.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBilinear',
    '$targetGraphics.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::HighSpeed',
    '$targetGraphics.DrawImage($source, 0, 0, $imageWidth, $imageHeight)',
    '$codec = [System.Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() | Where-Object { $_.MimeType -eq "image/jpeg" } | Select-Object -First 1',
    '$fileSize = 0L; $qualityUsed = 0L',
    'foreach ($quality in @(72L, 58L, 44L, 32L)) {',
    `  if ([System.IO.File]::Exists(${psQuote(outPath)})) { [System.IO.File]::Delete(${psQuote(outPath)}) }`,
    '  $encoderParams = [System.Drawing.Imaging.EncoderParameters]::new(1)',
    '  $encoderParams.Param[0] = [System.Drawing.Imaging.EncoderParameter]::new([System.Drawing.Imaging.Encoder]::Quality, [long]$quality)',
    `  $target.Save(${psQuote(outPath)}, $codec, $encoderParams)`,
    '  $encoderParams.Dispose()',
    `  $fileSize = (Get-Item -LiteralPath ${psQuote(outPath)}).Length`,
    '  $qualityUsed = $quality',
    `  if ($fileSize -le ${SCREENSHOT_FILE_BUDGET}) { break }`,
    '}',
    '$targetGraphics.Dispose(); $target.Dispose(); $sourceGraphics.Dispose(); $source.Dispose()',
    `$imageAvailable = $fileSize -le ${SCREENSHOT_FILE_BUDGET}`,
    `if (-not $imageAvailable -and [System.IO.File]::Exists(${psQuote(outPath)})) { [System.IO.File]::Delete(${psQuote(outPath)}) }`,
    'Write-Output (@{ ok=$true; left=$x; top=$y; width=$w; height=$h; capture_max_width=$maxWidth; capture_max_height=$maxHeight; image_width=$imageWidth; image_height=$imageHeight; image_bytes=$fileSize; image_quality=$qualityUsed; image_available=$imageAvailable; image_mime="image/jpeg" } | ConvertTo-Json -Compress)',
  ].join('\r\n');
}

interface SparseMeasurement {
  ok: boolean;
  triggered: boolean;
  geometryChanged: boolean;
  sampleCount: number | null;
  changedCells: number | null;
  elapsedMs: number;
  reason: string;
  error?: string;
}

function boundedSparseWait(value: number | undefined): number {
  const requested = Number(value);
  if (!Number.isFinite(requested) || requested <= 0) return 0;
  return Math.min(MAX_SPARSE_WAIT_MS, Math.floor(requested));
}

function sparseMeasurementSampleBudget(waitMs: number): number {
  const boundedWait = Math.max(1, Math.floor(Number(waitMs) || 1));
  // A live PowerShell process handshake does not mean its first GDI capture,
  // script execution and IPC response are warm. Reserve completion time on
  // every call so the lane's own wait-elapsed result beats the outer fallback.
  const completionMarginMs = Math.min(
    Math.max(0, boundedWait - 1),
    Math.min(1500, Math.max(500, Math.floor(boundedWait * 0.3))),
  );
  return Math.max(1, boundedWait - completionMarginMs);
}

function sparseMeasurementScript(waitMs: number): string {
  const boundedWait = Math.min(MAX_SPARSE_WAIT_MS, Math.max(1, Math.floor(waitMs)));
  return [
    '$ErrorActionPreference = "Stop"',
    '$bounds = [System.Windows.Forms.SystemInformation]::VirtualScreen',
    '$x=[int]$bounds.Left; $y=[int]$bounds.Top; $w=[int]$bounds.Width; $h=[int]$bounds.Height',
    'if ($w -le 0 -or $h -le 0) { throw "Virtual screen geometry is unavailable." }',
    '$gridWidth=32; $gridHeight=18; $pollMs=200; $cellThreshold=24; $strongThreshold=64',
    '$watch = [System.Diagnostics.Stopwatch]::StartNew(); $sampleCount=0; $changedCells=0; $triggered=$false; $geometryChanged=$false',
    '$thumbnail = [NewmarkSparseCapture]::CaptureScaled($x,$y,$w,$h,$gridWidth,$gridHeight)',
    '$baseline = [byte[]]::new($gridWidth * $gridHeight)',
    'try {',
    '  for ($row=0; $row -lt $gridHeight; $row++) { for ($column=0; $column -lt $gridWidth; $column++) { $index=$row*$gridWidth+$column; $baseline[$index]=$thumbnail.GetLuma($column,$row) } }',
    '  $sampleCount=1',
    `  while ($watch.ElapsedMilliseconds -lt ${boundedWait}) {`,
    `    $remaining=[Math]::Max(1, ${boundedWait} - [int]$watch.ElapsedMilliseconds); Start-Sleep -Milliseconds ([Math]::Min($pollMs,$remaining))`,
    '    $nextBounds=[System.Windows.Forms.SystemInformation]::VirtualScreen',
    '    if ($nextBounds.Left -ne $x -or $nextBounds.Top -ne $y -or $nextBounds.Width -ne $w -or $nextBounds.Height -ne $h) { $geometryChanged=$true; break }',
    '    $nextThumbnail=[NewmarkSparseCapture]::CaptureScaled($x,$y,$w,$h,$gridWidth,$gridHeight); $thumbnail.Dispose(); $thumbnail=$nextThumbnail',
    '    $changedCells=0; $strongCells=0',
    '    for ($row=0; $row -lt $gridHeight; $row++) { for ($column=0; $column -lt $gridWidth; $column++) { $index=$row*$gridWidth+$column; $luma=[int]$thumbnail.GetLuma($column,$row); $delta=[Math]::Abs($luma-$baseline[$index]); if ($delta -ge $cellThreshold) { $changedCells++ }; if ($delta -ge $strongThreshold) { $strongCells++ } } }',
    '    $sampleCount++',
    '    if ($changedCells -ge 4 -or $strongCells -ge 2) { $triggered=$true; break }',
    '  }',
  ].join('\r\n') + [
    '} finally { $watch.Stop(); $thumbnail.Dispose() }',
    '$reason = if ($geometryChanged) { "screen_geometry_changed" } elseif ($triggered) { "coarse_change" } else { "wait_elapsed" }',
    'Write-Output (@{ ok=$true; triggered=$triggered; geometry_changed=$geometryChanged; sample_count=$sampleCount; changed_cells=$changedCells; elapsed_ms=[int]$watch.ElapsedMilliseconds; reason=$reason } | ConvertTo-Json -Compress)',
  ].join('\r\n');
}

function sparseAbortError(signal: AbortSignal): Error {
  if (signal.reason instanceof Error) return signal.reason;
  return new Error(signal.reason ? String(signal.reason) : 'Computer Use sparse observation was cancelled.');
}

async function waitForSparseChange(waitMs: number, signal?: AbortSignal): Promise<SparseMeasurement> {
  if (signal?.aborted) throw sparseAbortError(signal);
  return await new Promise<SparseMeasurement>((resolve, reject) => {
    let settled = false;
    let phase: 'preparing' | 'sampling' = 'preparing';
    const deadlineAt = Date.now() + waitMs;
    let deadlineTimer: NodeJS.Timeout | undefined;
    const cleanup = () => {
      if (deadlineTimer) clearTimeout(deadlineTimer);
      signal?.removeEventListener('abort', onAbort);
    };
    const onAbort = () => {
      if (settled) return;
      settled = true;
      cleanup();
      stopComputerUsePowerShellLane('sparse');
      reject(sparseAbortError(signal!));
    };
    deadlineTimer = setTimeout(() => {
      if (settled) return;
      settled = true;
      cleanup();
      // A normal wait deadline during helper startup must not kill the shared
      // lane. Its initialization can finish in the background and serve the
      // next observation. Once a sample has actually been submitted, however,
      // stop a worker that failed to return before its bounded sampling window.
      if (phase === 'sampling') stopComputerUsePowerShellLane('sparse');
      const error = phase === 'preparing'
        ? 'Sparse helper did not become ready before the observation deadline; its startup continues for the next observation.'
        : 'Sparse sample did not return before the observation deadline; continuing with a fresh full observation.';
      resolve({ ok: false, triggered: false, geometryChanged: false, sampleCount: null, changedCells: null, elapsedMs: waitMs, reason: 'wait_elapsed', error });
    }, waitMs);
    signal?.addEventListener('abort', onAbort, { once: true });
    if (signal?.aborted) {
      onAbort();
      return;
    }
    const parseResult = (result: { ok: boolean; output: string; elapsedMs: number }) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (!result.ok) {
        resolve({ ok: false, triggered: false, geometryChanged: false, sampleCount: null, changedCells: null, elapsedMs: result.elapsedMs, reason: 'sampling_failed', error: result.output.slice(0, 500) });
        return;
      }
      try {
        const parsed = JSON.parse(result.output) as Record<string, unknown>;
        resolve({
          ok: parsed.ok === true,
          triggered: parsed.triggered === true,
          geometryChanged: parsed.geometry_changed === true,
          sampleCount: Math.max(0, Number(parsed.sample_count) || 0),
          changedCells: Math.max(0, Number(parsed.changed_cells) || 0),
          elapsedMs: Math.max(0, Number(parsed.elapsed_ms) || result.elapsedMs),
          reason: String(parsed.reason || 'sampling_failed'),
          ...(parsed.ok === true ? {} : { error: 'Sparse measurement returned an invalid result.' }),
        });
      } catch {
        resolve({ ok: false, triggered: false, geometryChanged: false, sampleCount: null, changedCells: null, elapsedMs: result.elapsedMs, reason: 'sampling_failed', error: 'Sparse measurement result was not valid JSON.' });
      }
    };
    const prepareAndSample = async () => {
      const preparation = await prepareComputerUsePowerShellLane('sparse', waitMs);
      if (settled) return;
      if (!preparation.ready) {
        settled = true;
        cleanup();
        resolve({
          ok: false,
          triggered: false,
          geometryChanged: false,
          sampleCount: null,
          changedCells: null,
          elapsedMs: Math.max(preparation.elapsedMs, Date.now() - (deadlineAt - waitMs)),
          reason: 'wait_elapsed',
          error: 'Sparse helper initialization exceeded the observation deadline; the lane remains available to finish startup.',
        });
        return;
      }
      const remainingMs = Math.max(0, deadlineAt - Date.now());
      if (remainingMs < 100) {
        settled = true;
        cleanup();
        resolve({ ok: false, triggered: false, geometryChanged: false, sampleCount: null, changedCells: null, elapsedMs: waitMs, reason: 'wait_elapsed', error: 'Sparse helper became ready without enough time left to capture a bounded sample.' });
        return;
      }
      const sampleBudgetMs = sparseMeasurementSampleBudget(remainingMs);
      phase = 'sampling';
      try {
        const result = await runPersistentPowerShell(sparseMeasurementScript(sampleBudgetMs), remainingMs, 'sparse');
        parseResult(result);
      } catch (error) {
        if (settled) return;
        settled = true;
        cleanup();
        resolve({ ok: false, triggered: false, geometryChanged: false, sampleCount: null, changedCells: null, elapsedMs: Date.now() - (deadlineAt - waitMs), reason: 'sampling_failed', error: error instanceof Error ? error.message.slice(0, 500) : String(error).slice(0, 500) });
      }
    };
    void prepareAndSample().catch(error => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve({ ok: false, triggered: false, geometryChanged: false, sampleCount: null, changedCells: null, elapsedMs: Date.now() - (deadlineAt - waitMs), reason: 'sampling_failed', error: error instanceof Error ? error.message.slice(0, 500) : String(error).slice(0, 500) });
    });
  });
}

function gradientPalette(_input?: string[]): string[] {
  return ['#000000', '#ffffff', '#000000', '#ffffff'];
}

async function stopTakeoverOverlay(): Promise<void> {
  const pid = takeoverOverlayPid;
  takeoverOverlayPid = null;
  const explicitPid = pid && Number.isFinite(pid) && pid > 0 ? Math.floor(pid) : 0;
  const script = [
    '$stopped = 0',
    explicitPid ? `try { Stop-Process -Id ${explicitPid} -Force -ErrorAction SilentlyContinue; $stopped++ } catch {}` : '',
    "$overlayPattern = '(?i)(^|\\s)-File\\s+\"?[^\"\\s]*takeover-overlay-[^\"\\s]*\\.ps1\"?'",
    "$selfPid = $PID",
    "$targets = Get-CimInstance Win32_Process | Where-Object { $_.ProcessId -ne $selfPid -and $_.Name -match '^powershell(\\.exe)?$' -and $_.CommandLine -match $overlayPattern }",
    'foreach ($p in $targets) {',
    '  try { Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue; $stopped++ } catch {}',
    '}',
    'Write-Output "overlay-stopped:$stopped"',
  ].filter(Boolean).join('\r\n');
  await runPowerShell(script, 7000);
}

async function startTakeoverOverlay(durationMs = 0, input: { colors?: string[]; speed?: number; width?: number; ownerPid?: number } = {}): Promise<Record<string, unknown>> {
  if (process.platform !== 'win32') return { ok: false, action: 'takeover_start', error: 'Computer Use takeover overlay is Windows-only.' };
  await stopTakeoverOverlay();
  lastTakeoverOverlayStyle = { colors: gradientPalette(), speed: 3, width: 2 };
  const colors = gradientPalette(input.colors);
  const lifetime = Math.max(0, Math.floor(Number(durationMs || 0)));
  const width = 2;
  const speedSeconds = 3;
  const ownerPid = Math.max(0, Math.floor(Number(input.ownerPid ?? process.pid) || 0));
  const scriptPath = path.join(tempScreenshotDir(), `takeover-overlay-${timestampName()}-${crypto.randomBytes(4).toString('hex')}.ps1`);
  const script = [
    'Add-Type -AssemblyName System.Windows.Forms',
    'Add-Type -AssemblyName System.Drawing',
    'Add-Type -ReferencedAssemblies @("System.Windows.Forms", "System.Drawing") -TypeDefinition @\'',
    'using System;',
    'using System.Drawing;',
    'using System.Windows.Forms;',
    'using System.Runtime.InteropServices;',
    'public class NewmarkOverlayForm : Form {',
    '  public NewmarkOverlayForm() {',
    '    this.DoubleBuffered = true;',
    '    this.SetStyle(ControlStyles.Opaque, true);',
    '    this.SetStyle(ControlStyles.AllPaintingInWmPaint | ControlStyles.UserPaint | ControlStyles.OptimizedDoubleBuffer, true);',
    '    this.UpdateStyles();',
    '  }',
    '  protected override void OnPaintBackground(PaintEventArgs e) { }',
    '}',
    'public static class NewmarkOverlayWin32 {',
    '  public const int GWL_EXSTYLE = -20;',
    '  public const int WS_EX_TRANSPARENT = 0x20;',
    '  public const int WS_EX_TOOLWINDOW = 0x80;',
    '  public static readonly IntPtr HWND_TOPMOST = new IntPtr(-1);',
    '  public const UInt32 SWP_NOSIZE = 0x0001;',
    '  public const UInt32 SWP_NOMOVE = 0x0002;',
    '  public const UInt32 SWP_NOACTIVATE = 0x0010;',
    '  public const UInt32 SWP_SHOWWINDOW = 0x0040;',
    '  [DllImport("user32.dll")] public static extern int GetWindowLong(IntPtr hWnd, int nIndex);',
    '  [DllImport("user32.dll")] public static extern int SetWindowLong(IntPtr hWnd, int nIndex, int dwNewLong);',
    '  [DllImport("user32.dll", SetLastError=true)] public static extern bool SetWindowPos(IntPtr hWnd, IntPtr hWndInsertAfter, int X, int Y, int cx, int cy, UInt32 uFlags);',
    '}',
    '\'@',
    '$bounds = [System.Windows.Forms.SystemInformation]::VirtualScreen',
    `$colorHex = @(${colors.map(psQuote).join(',')})`,
    '$colors = New-Object System.Collections.Generic.List[System.Drawing.Color]',
    'foreach ($hex in $colorHex) { $colors.Add([System.Drawing.ColorTranslator]::FromHtml($hex)) | Out-Null }',
    `$thick = ${width}`,
    `$speedSeconds = ${speedSeconds.toFixed(3)}`,
    `$ownerPid = ${ownerPid}`,
    '$script:colors = $colors',
    '$script:thick = $thick',
    '$script:ownerPid = $ownerPid',
    '$script:brushes = New-Object System.Collections.Generic.List[System.Drawing.SolidBrush]',
    '$brushSteps = 256',
    'for ($brushIndex = 0; $brushIndex -lt $brushSteps; $brushIndex++) {',
    '  $wrapped = (($brushIndex / [double]$brushSteps) * $colors.Count) % $colors.Count',
    '  $idx = [int][Math]::Floor($wrapped)',
    '  $next = ($idx + 1) % $colors.Count',
    '  $t = $wrapped - $idx',
    '  $a = $colors[$idx]; $b = $colors[$next]',
    '  $color = [System.Drawing.Color]::FromArgb([int][Math]::Round($a.A + (($b.A - $a.A) * $t)), [int][Math]::Round($a.R + (($b.R - $a.R) * $t)), [int][Math]::Round($a.G + (($b.G - $a.G) * $t)), [int][Math]::Round($a.B + (($b.B - $a.B) * $t)))',
    '  $script:brushes.Add((New-Object System.Drawing.SolidBrush($color))) | Out-Null',
    '}',
    '$script:form = New-Object NewmarkOverlayForm',
    '$script:form.FormBorderStyle = [System.Windows.Forms.FormBorderStyle]::None',
    '$script:form.ShowInTaskbar = $false',
    '$script:form.TopMost = $true',
    '$script:form.StartPosition = [System.Windows.Forms.FormStartPosition]::Manual',
    '$script:form.Bounds = [System.Drawing.Rectangle]::new($bounds.Left, $bounds.Top, $bounds.Width, $bounds.Height)',
    '$regionPath = New-Object System.Drawing.Drawing2D.GraphicsPath',
    '$regionPath.FillMode = [System.Drawing.Drawing2D.FillMode]::Winding',
    '$regionPath.AddRectangle([System.Drawing.Rectangle]::new(0, 0, $bounds.Width, $script:thick))',
    '$regionPath.AddRectangle([System.Drawing.Rectangle]::new(($bounds.Width - $script:thick), 0, $script:thick, $bounds.Height))',
    '$regionPath.AddRectangle([System.Drawing.Rectangle]::new(0, ($bounds.Height - $script:thick), $bounds.Width, $script:thick))',
    '$regionPath.AddRectangle([System.Drawing.Rectangle]::new(0, 0, $script:thick, $bounds.Height))',
    '$script:form.Region = New-Object System.Drawing.Region($regionPath)',
    '$regionPath.Dispose()',
    '$script:form.BackColor = [System.Drawing.Color]::Black',
    '$script:stopwatch = [System.Diagnostics.Stopwatch]::StartNew()',
    '$script:form.Add_Shown({',
    '  $style = [NewmarkOverlayWin32]::GetWindowLong($script:form.Handle, [NewmarkOverlayWin32]::GWL_EXSTYLE)',
    '  [NewmarkOverlayWin32]::SetWindowLong($script:form.Handle, [NewmarkOverlayWin32]::GWL_EXSTYLE, $style -bor [NewmarkOverlayWin32]::WS_EX_TRANSPARENT -bor [NewmarkOverlayWin32]::WS_EX_TOOLWINDOW) | Out-Null',
    '  [NewmarkOverlayWin32]::SetWindowPos($script:form.Handle, [NewmarkOverlayWin32]::HWND_TOPMOST, 0, 0, 0, 0, [NewmarkOverlayWin32]::SWP_NOMOVE -bor [NewmarkOverlayWin32]::SWP_NOSIZE -bor [NewmarkOverlayWin32]::SWP_NOACTIVATE -bor [NewmarkOverlayWin32]::SWP_SHOWWINDOW) | Out-Null',
    '  $script:form.Invalidate()',
    '  $script:form.Update()',
    '})',
    '$script:form.Add_Paint({',
    '  param($sender, $e)',
    '  $w = [Math]::Max(1, $sender.ClientSize.Width)',
    '  $h = [Math]::Max(1, $sender.ClientSize.Height)',
    '  $target = $e.Graphics',
    '  $target.CompositingQuality = [System.Drawing.Drawing2D.CompositingQuality]::HighSpeed',
    '  $target.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::NearestNeighbor',
    '  $target.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::Half',
    '  $perimeter = [Math]::Max(1.0, (2.0 * $w) + (2.0 * $h))',
    '  $clockwiseOffset = (($script:stopwatch.Elapsed.TotalSeconds / $speedSeconds) * $perimeter) % $perimeter',
    '  $step = [Math]::Max(2.0, [double][Math]::Min(6, [Math]::Max(2, $script:thick * 2)))',
    '  for ($distance = 0.0; $distance -lt $perimeter; $distance += $step) {',
    '    $segment = [Math]::Min($step, $perimeter - $distance)',
    '    if ($segment -le 0) { continue }',
    '    $wrappedDistance = (($distance + ($segment / 2.0)) - $clockwiseOffset) % $perimeter',
    '    if ($wrappedDistance -lt 0) { $wrappedDistance += $perimeter }',
    '    $brushIndex = [int][Math]::Floor(($wrappedDistance / $perimeter) * $script:brushes.Count) % $script:brushes.Count',
    '    $brush = $script:brushes[$brushIndex]',
    '    if ($distance -lt $w) {',
    '        $x = [int][Math]::Floor($distance)',
    '        $rw = [Math]::Min($segment, $w - $x)',
    '      $target.FillRectangle($brush, $x, 0, $rw, $script:thick)',
    '      } elseif ($distance -lt ($w + $h)) {',
    '        $y = [int][Math]::Floor($distance - $w)',
    '        $rh = [Math]::Min($segment, $h - $y)',
    '      $target.FillRectangle($brush, $w - $script:thick, $y, $script:thick, $rh)',
    '      } elseif ($distance -lt ((2.0 * $w) + $h)) {',
    '        $x = [int][Math]::Ceiling($w - ($distance - ($w + $h)))',
    '        $rw = [Math]::Min($segment, [Math]::Max(1, $x))',
    '        $left = [Math]::Max(0, $x - $rw)',
    '      $target.FillRectangle($brush, $left, $h - $script:thick, $rw, $script:thick)',
    '      } else {',
    '        $y = [int][Math]::Ceiling($h - ($distance - ((2.0 * $w) + $h)))',
    '        $rh = [Math]::Min($segment, [Math]::Max(1, $y))',
    '        $top = [Math]::Max(0, $y - $rh)',
    '      $target.FillRectangle($brush, 0, $top, $script:thick, $rh)',
    '      }',
    '    ',
    '  }',
    '})',
    '$timer = New-Object System.Windows.Forms.Timer',
    '$timer.Interval = 33',
    '$timer.Add_Tick({',
    '  $script:form.Invalidate()',
    '})',
    '$timer.Start()',
    '$ownerTimer = New-Object System.Windows.Forms.Timer',
    '$ownerTimer.Interval = 1000',
    '$ownerTimer.Add_Tick({',
    '  try {',
    '    if ($script:ownerPid -gt 0 -and -not (Get-Process -Id $script:ownerPid -ErrorAction SilentlyContinue)) {',
    '      $script:form.Close()',
    '      [System.Windows.Forms.Application]::ExitThread()',
    '    }',
    '  } catch {}',
    '})',
    '$ownerTimer.Start()',
    lifetime > 0 ? `$closeTimer = New-Object System.Windows.Forms.Timer; $closeTimer.Interval = ${lifetime}; $closeTimer.Add_Tick({ $script:form.Close(); [System.Windows.Forms.Application]::ExitThread() }); $closeTimer.Start()` : '',
    '$script:form.Add_FormClosed({ foreach ($brush in $script:brushes) { try { $brush.Dispose() } catch {} } })',
    '$script:form.Show()',
    '[System.Windows.Forms.Application]::Run()',
    'try { Remove-Item -LiteralPath $PSCommandPath -Force -ErrorAction SilentlyContinue } catch {}',
  ].filter(Boolean).join('\r\n');
  fs.writeFileSync(scriptPath, `\uFEFF${script}`, 'utf8');
  const createCommand = [
    `$cmd = 'powershell.exe -NoProfile -ExecutionPolicy Bypass -File ' + ${psQuote(`"${scriptPath}"`)}`,
    `$startup = ([wmiclass]'Win32_ProcessStartup').CreateInstance()`,
    '$startup.ShowWindow = 0',
    `$created = ([wmiclass]'Win32_Process').Create($cmd, $null, $startup)`,
    'if ($created.ReturnValue -ne 0) { throw "Win32_Process.Create failed: $($created.ReturnValue)" }',
    '$created.ProcessId',
  ].join('; ');
  const result = await runPowerShell(`${createCommand}; Start-Sleep -Milliseconds 350; if (Get-Process -Id $created.ProcessId -ErrorAction SilentlyContinue) { Write-Output $created.ProcessId } else { throw 'Overlay exited during startup.' }`, 10000);
  const pid = Number(String(result.output || '').trim().split(/\r?\n/).pop() || 0);
  if (!Number.isFinite(pid) || pid <= 0 || !result.ok) {
    try { fs.unlinkSync(scriptPath); } catch {}
    return { ok: false, action: 'takeover_start', error: result.output || 'Overlay failed to start.' };
  }
  takeoverOverlayPid = pid;
  const lifecycle = ownerPid > 0 ? 'owner-process-bound' : 'duration-bound';
  return { ok: true, action: 'takeover_start', takeover: true, overlay: { pid, owner_pid: ownerPid, duration_ms: lifetime, indicator: 'desktop-edge-dynamic-gradient', mode: 'single-click-through-virtual-screen-overlay', lifecycle, width_px: width, speed_s: speedSeconds, colors } };
}

async function pulseTakeoverOverlay(): Promise<void> {
  if (process.platform !== 'win32') return;
  if (!takeoverOverlayPid) await startTakeoverOverlay(2500, lastTakeoverOverlayStyle);
}

function timestampName(): string {
  return new Date().toISOString().replace(/[:.]/g, '-');
}

function parseJsonArray<T>(text: string): T[] {
  if (!text) return [];
  try {
    const parsed = JSON.parse(text);
    if (Array.isArray(parsed)) return parsed as T[];
    if (parsed && typeof parsed === 'object') return [parsed as T];
  } catch {
    // Best effort: UI Automation is advisory; screenshot capture remains authoritative.
  }
  return [];
}

function observationKey(workspacePath: string, ownerId?: string): string {
  return `${path.resolve(workspacePath || process.cwd()).toLowerCase()}::${String(ownerId || 'direct')}`;
}

function sceneGeneration(apps: AppWindowInfo[], elements: ObservedElement[]): string {
  const seed = [
    ...apps.slice(0, 32).map(app => `${app.handle}|${app.title}|${app.bbox.x},${app.bbox.y},${app.bbox.width},${app.bbox.height}`),
    ...elements.slice(0, 80).map(el => `${el.process_id}|${el.control_type}|${el.name}|${el.bbox.x},${el.bbox.y},${el.bbox.width},${el.bbox.height}`),
  ].join('\n');
  return crypto.createHash('sha256').update(seed).digest('hex').slice(0, 16);
}

async function observeUiAutomation(maxChars: number, rootHandle: string, timeoutMs = 30000, lane: 'uia' | 'uia_advisory' = 'uia'): Promise<UiAutomationObservation> {
  const limit = Math.min(Math.max(Math.floor(maxChars || 30000), 1000), 200000);
  const handleHex = String(rootHandle || '').trim().replace(/^0x/i, '').replace(/[^0-9a-f]/gi, '');
  if (!/[1-9a-f]/i.test(handleHex)) {
    return { elements: [], visited: 0, error: 'Window-scoped UI Automation requires a non-zero native window handle.', elapsedMs: 0 };
  }
  const hostProcessId = Math.max(1, Math.floor(process.pid));
  const script = [
    `$nativeHandle = [System.IntPtr]::new([Convert]::ToInt64(${psQuote(handleHex)}, 16)); $root = [System.Windows.Automation.AutomationElement]::FromHandle($nativeHandle)`,
    'if ($null -eq $root) { throw "UI Automation root is unavailable." }',
    '$rootProcessId = 0; try { $rootProcessId = [int]$root.Current.ProcessId } catch {}',
    `if ($rootProcessId -eq ${hostProcessId}) { throw "UI Automation of the Newmark host window is skipped to avoid Electron self-accessibility hangs." }`,
    '$cache = New-Object System.Windows.Automation.CacheRequest',
    '$cache.TreeScope = [System.Windows.Automation.TreeScope]::Element',
    '$cache.TreeFilter = [System.Windows.Automation.Automation]::ControlViewCondition',
    '@([System.Windows.Automation.AutomationElement]::NameProperty, [System.Windows.Automation.AutomationElement]::AutomationIdProperty, [System.Windows.Automation.AutomationElement]::ControlTypeProperty, [System.Windows.Automation.AutomationElement]::ClassNameProperty, [System.Windows.Automation.AutomationElement]::ProcessIdProperty, [System.Windows.Automation.AutomationElement]::BoundingRectangleProperty, [System.Windows.Automation.AutomationElement]::IsOffscreenProperty) | ForEach-Object { $cache.Add($_) }',
    '$walker = [System.Windows.Automation.TreeWalker]::ControlViewWalker',
    '$stack = New-Object System.Collections.Stack',
    '$first = $walker.GetFirstChild($root, $cache)',
    'if ($null -ne $first) { $stack.Push($first) }',
    '$items = New-Object System.Collections.Generic.List[object]',
    '$visited = 0',
    'while ($stack.Count -gt 0 -and $visited -lt 240 -and $items.Count -lt 160) {',
    '  $el = [System.Windows.Automation.AutomationElement]$stack.Pop()',
    '  $visited++',
    '  try { $sibling = $walker.GetNextSibling($el, $cache); if ($null -ne $sibling) { $stack.Push($sibling) } } catch {}',
    '  try { $child = $walker.GetFirstChild($el, $cache); if ($null -ne $child) { $stack.Push($child) } } catch {}',
    '  try {',
    '      $r = $el.Cached.BoundingRectangle',
    '      $name = [string]$el.Cached.Name',
    '      $auto = [string]$el.Cached.AutomationId',
    '      if (($name -or $auto) -and $r.Width -gt 1 -and $r.Height -gt 1 -and -not $el.Cached.IsOffscreen) {',
    '        $items.Add([pscustomobject]@{',
    '          name=$name;',
    '          automation_id=$auto;',
    '          control_type=$el.Cached.ControlType.ProgrammaticName.Replace("ControlType.","");',
    '          class_name=[string]$el.Cached.ClassName;',
    '          process_id=[int]$el.Cached.ProcessId;',
    '          bbox=[pscustomobject]@{ x=[int]$r.X; y=[int]$r.Y; width=[int]$r.Width; height=[int]$r.Height };',
    '          center=[pscustomobject]@{ x=[int]($r.X + ($r.Width / 2)); y=[int]($r.Y + ($r.Height / 2)) }',
    '        }) | Out-Null',
    '      }',
    '  } catch {}',
    '}',
    `$maxChars = ${limit}`,
    '$payload = [pscustomobject]@{ visited=$visited; items=$items.ToArray() }',
    '$json = $payload | ConvertTo-Json -Depth 5 -Compress',
    'while ($json.Length -gt $maxChars -and $items.Count -gt 0) {',
    '  $items.RemoveAt($items.Count - 1)',
    '  $payload = [pscustomobject]@{ visited=$visited; items=$items.ToArray() }',
    '  $json = $payload | ConvertTo-Json -Depth 5 -Compress',
    '}',
    'Write-Output $json',
  ].join('\r\n');
  const result = await runPowerShell(script, computerUsePowerShellLaneReady(lane) ? timeoutMs : Math.max(timeoutMs, 5000), lane);
  if (!result.ok) return { elements: [], visited: 0, error: result.output, elapsedMs: result.elapsedMs };
  try {
    const parsed = JSON.parse(result.output) as { visited?: number; items?: ObservedElement[] };
    return { elements: Array.isArray(parsed.items) ? parsed.items : [], visited: Number(parsed.visited || 0), elapsedMs: result.elapsedMs };
  } catch {
    return { elements: parseJsonArray<ObservedElement>(result.output), visited: 0, error: 'UI Automation returned invalid JSON.', elapsedMs: result.elapsedMs };
  }
}

function skippedUiAutomation(error?: string): UiAutomationObservation {
  return { elements: [], visited: 0, ...(error ? { error } : {}), elapsedMs: 0 };
}

async function observeAppWindows(maxChars: number, timeoutMs = 30000, lane: 'windows' | 'windows_advisory' = 'windows', includeOccluded = false): Promise<{ apps: AppWindowInfo[]; error?: string; elapsedMs: number }> {
  const limit = Math.min(Math.max(Math.floor(maxChars || 30000), 1000), 200000);
  const script = [
    '$root = [System.Windows.Automation.AutomationElement]::RootElement',
    '$children = $root.FindAll([System.Windows.Automation.TreeScope]::Children, [System.Windows.Automation.Condition]::TrueCondition)',
    '$items = New-Object System.Collections.Generic.List[object]',
    'foreach ($el in $children) {',
    '  try {',
    '    $r = $el.Current.BoundingRectangle',
    '    $processId = [int]$el.Current.ProcessId',
    '    $proc = ""; try { $proc = (Get-Process -Id $processId -ErrorAction SilentlyContinue).ProcessName } catch {}',
    '    $title = [string]$el.Current.Name',
    '    $nativeHandle = [IntPtr]::new([int64]$el.Current.NativeWindowHandle)',
    ...(includeOccluded ? [
      '    $screen = [System.Windows.Forms.SystemInformation]::VirtualScreen',
      '    $intersectsScreen = $r.X -lt ($screen.X + $screen.Width) -and ($r.X + $r.Width) -gt $screen.X -and $r.Y -lt ($screen.Y + $screen.Height) -and ($r.Y + $r.Height) -gt $screen.Y',
      '    $eligible = $nativeHandle -ne [IntPtr]::Zero -and [NewmarkComputerUseExtendedNative]::IsWindowVisible($nativeHandle) -and -not [NewmarkComputerUseExtendedNative]::IsIconic($nativeHandle) -and $intersectsScreen',
    ] : ['$eligible = -not $el.Current.IsOffscreen']),
    '    if ($processId -gt 0 -and ($title -or $proc) -and $r.Width -gt 40 -and $r.Height -gt 40 -and $eligible) {',
    '      $items.Add([pscustomobject]@{',
    '        handle=("0x{0:X}" -f $nativeHandle.ToInt64());',
    '        title=$title;',
    '        process_id=$processId;',
    '        process_name=$proc;',
    '        class_name=[string]$el.Current.ClassName;',
    '        bbox=[pscustomobject]@{ x=[int]$r.X; y=[int]$r.Y; width=[int]$r.Width; height=[int]$r.Height };',
    '        center=[pscustomobject]@{ x=[int]($r.X + ($r.Width / 2)); y=[int]($r.Y + ($r.Height / 2)) }',
    '      }) | Out-Null',
    '    }',
    '  } catch {}',
    '}',
    `$maxChars = ${limit}`,
    '$json = ConvertTo-Json -InputObject @($items.ToArray()) -Depth 5 -Compress',
    'while ($items.Count -gt 0 -and $json.Length -gt $maxChars) {',
    '  $items.RemoveAt($items.Count - 1)',
    '  $json = ConvertTo-Json -InputObject @($items.ToArray()) -Depth 5 -Compress',
    '}',
    'Write-Output $json',
  ].join('\r\n');
  const result = await runPowerShell(script, computerUsePowerShellLaneReady(lane) ? timeoutMs : Math.max(timeoutMs, 5000), lane);
  if (!result.ok) return { apps: [], error: result.output, elapsedMs: result.elapsedMs };
  return { apps: parseJsonArray<AppWindowInfo>(result.output), elapsedMs: result.elapsedMs };
}

async function observeAppWindowByHandle(handle: string, includeOccluded = false): Promise<{ app?: AppWindowInfo; error?: string; elapsedMs: number }> {
  const handleHex = String(handle || '').trim().replace(/^0x/i, '').replace(/[^0-9a-f]/gi, '');
  if (!handleHex) return { error: 'window_handle is invalid.', elapsedMs: 0 };
  const script = [
    `$nativeHandle = [System.IntPtr]::new([Convert]::ToInt64(${psQuote(handleHex)}, 16))`,
    '$el = [System.Windows.Automation.AutomationElement]::FromHandle($nativeHandle)',
    'if ($null -eq $el) { throw "Window handle is no longer available." }',
    '$r = $el.Current.BoundingRectangle',
    '$processId = [int]$el.Current.ProcessId',
    '$proc = ""; try { $proc = (Get-Process -Id $processId -ErrorAction SilentlyContinue).ProcessName } catch {}',
    '$title = [string]$el.Current.Name',
    ...(includeOccluded ? [
      '$screen = [System.Windows.Forms.SystemInformation]::VirtualScreen',
      '$intersectsScreen = $r.X -lt ($screen.X + $screen.Width) -and ($r.X + $r.Width) -gt $screen.X -and $r.Y -lt ($screen.Y + $screen.Height) -and ($r.Y + $r.Height) -gt $screen.Y',
      'if ($processId -le 0 -or $r.Width -le 40 -or $r.Height -le 40 -or -not [NewmarkComputerUseExtendedNative]::IsWindowVisible($nativeHandle) -or [NewmarkComputerUseExtendedNative]::IsIconic($nativeHandle) -or -not $intersectsScreen) { throw "Window is hidden, minimized, or outside the virtual screen." }',
    ] : ['if ($processId -le 0 -or $r.Width -le 40 -or $r.Height -le 40 -or $el.Current.IsOffscreen) { throw "Window handle does not reference a visible application window." }']),
    'Write-Output ([pscustomobject]@{',
    '  handle=("0x{0:X}" -f [int64]$el.Current.NativeWindowHandle);',
    '  title=$title;',
    '  process_id=$processId;',
    '  process_name=$proc;',
    '  class_name=[string]$el.Current.ClassName;',
    '  bbox=[pscustomobject]@{ x=[int]$r.X; y=[int]$r.Y; width=[int]$r.Width; height=[int]$r.Height };',
    '  center=[pscustomobject]@{ x=[int]($r.X + ($r.Width / 2)); y=[int]($r.Y + ($r.Height / 2)) }',
    '} | ConvertTo-Json -Depth 5 -Compress)',
  ].join('\r\n');
  const result = await runPowerShell(script, 5000, 'windows');
  if (!result.ok) return { error: result.output, elapsedMs: result.elapsedMs };
  try {
    return { app: JSON.parse(result.output) as AppWindowInfo, elapsedMs: result.elapsedMs };
  } catch {
    return { error: 'Window handle lookup returned invalid JSON.', elapsedMs: result.elapsedMs };
  }
}

async function foregroundWindowHandle(): Promise<{ handle: string; elapsedMs: number; error?: string }> {
  const result = await runPowerShell('Write-Output ("0x{0:X}" -f [NewmarkComputerUseNative]::GetForegroundWindow().ToInt64())', 5000);
  return result.ok
    ? { handle: result.output.trim(), elapsedMs: result.elapsedMs }
    : { handle: '', elapsedMs: result.elapsedMs, error: result.output };
}

function appMatches(app: AppWindowInfo, target: string, handle?: string): boolean {
  const wantedHandle = String(handle || '').trim().toLowerCase();
  if (wantedHandle && String(app.handle || '').toLowerCase() === wantedHandle) return true;
  const q = normalizeText(target);
  if (!q) return false;
  return normalizeText(app.title).includes(q) || normalizeText(app.process_name).includes(q) || String(app.process_id) === q;
}

async function selectAppWindow(target?: string, handle?: string, includeOccluded = false): Promise<{ app?: AppWindowInfo; apps: AppWindowInfo[]; error?: string; elapsedMs: number }> {
  if (String(handle || '').trim()) {
    const direct = await observeAppWindowByHandle(String(handle), includeOccluded);
    if (direct.app) return { app: direct.app, apps: [direct.app], elapsedMs: direct.elapsedMs };
  }
  const observed = await observeAppWindows(60000, 30000, 'windows', includeOccluded);
  const apps = observed.apps;
  if (!target && !handle) return { apps, error: 'app_target, window_handle, process name, title, or process id is required.', elapsedMs: observed.elapsedMs };
  const app = apps.find(item => appMatches(item, String(target || ''), handle));
  if (!app) return { apps, error: `No visible application window matched: ${target || handle}.`, elapsedMs: observed.elapsedMs };
  return { app, apps, elapsedMs: observed.elapsedMs };
}

const MAX_WAIT_FOR_TIMEOUT_MS = 30_000;
const DEFAULT_WAIT_FOR_TIMEOUT_MS = 5_000;
const WAIT_FOR_POLL_INTERVAL_MS = 250;

function boundedWaitForTimeout(value: number | undefined): number {
  const requested = Number(value);
  if (!Number.isFinite(requested) || requested <= 0) return DEFAULT_WAIT_FOR_TIMEOUT_MS;
  return Math.min(MAX_WAIT_FOR_TIMEOUT_MS, Math.max(WAIT_FOR_POLL_INTERVAL_MS, Math.floor(requested)));
}

async function waitForUi(options: ComputerUseOptions, ownerId: string): Promise<Record<string, unknown>> {
  const startedAt = Date.now();
  const timeoutMs = boundedWaitForTimeout(options.timeoutMs);
  const deadline = startedAt + timeoutMs;
  const workspacePath = options.workspacePath;
  const cache = observations.get(observationKey(workspacePath, ownerId));
  const requestedText = String(options.text || '').trim();
  const normalizedQuery = normalizeText(requestedText);
  const targetId = String(options.targetId || '').trim();
  const appTarget = String(options.appTarget || '').trim();
  const requestedHandle = String(options.windowHandle || '').trim();
  const cachedTarget = targetId ? cache?.objects.find(object => object.target_id === targetId) : undefined;
  let app: AppWindowInfo | undefined;
  let lastWindowError: string | undefined;
  let attempts = 0;
  let nextWindowPollAt = 0;

  if (!normalizedQuery && !targetId && !appTarget && !requestedHandle) {
    return { ok: false, action: 'wait_for', error: 'Provide text, target_id, app_target, or window_handle to wait for.' };
  }
  if (targetId && !cachedTarget) {
    return { ok: false, action: 'wait_for', error: `target_id not found in latest observation: ${targetId}. Call computer_use observe first.` };
  }

  const directHandle = requestedHandle || (!appTarget ? String(cache?.windowHandle || '') : '');
  if (directHandle) {
    const direct = await observeAppWindowByHandle(directHandle, options.mouseMode === 'virtual');
    attempts += 1;
    if (!direct.app) {
      return { ok: false, action: 'wait_for', status: 'window_unavailable', error: direct.error || 'The selected window is no longer available.', elapsed_ms: Date.now() - startedAt, attempts };
    }
    app = direct.app;
  }

  if (!app && !appTarget) {
    return { ok: false, action: 'wait_for', error: 'Call computer_use observe/app_observe first, or provide app_target/window_handle.' };
  }

  if (targetId && cache?.windowHandle && app && cache.windowHandle.toLowerCase() !== app.handle.toLowerCase()) {
    return { ok: false, action: 'wait_for', error: `target_id=${targetId} belongs to a different window than ${app.handle}. Observe that window before waiting on the target.` };
  }

  while (Date.now() <= deadline) {
    if (options.signal?.aborted) {
      return { ok: false, action: 'wait_for', status: 'cancelled', error: 'wait_for was cancelled.', elapsed_ms: Date.now() - startedAt, attempts };
    }

    if (!app && appTarget) {
      if (Date.now() >= nextWindowPollAt) {
        const observed = await observeAppWindows(30000, 750, 'windows_advisory', options.mouseMode === 'virtual');
        attempts += 1;
        lastWindowError = observed.error;
        app = observed.apps.find(candidate => appMatches(candidate, appTarget));
        nextWindowPollAt = Date.now() + 1000;
      }
      if (!app) {
        const remaining = deadline - Date.now();
        if (remaining <= 0) break;
        await new Promise(resolve => setTimeout(resolve, Math.min(Math.max(1, nextWindowPollAt - Date.now()), remaining)));
        continue;
      }
    }

    if (targetId && cache?.windowHandle && app && cache.windowHandle.toLowerCase() !== app.handle.toLowerCase()) {
      return { ok: false, action: 'wait_for', error: `target_id=${targetId} belongs to a different window than ${app.handle}. Observe that window before waiting on the target.`, elapsed_ms: Date.now() - startedAt, attempts };
    }

    if (app && !normalizedQuery && !targetId) {
      return {
        ok: true,
        action: 'wait_for',
        status: 'matched',
        found: true,
        condition: { app_target: appTarget || undefined, window_handle: app.handle },
        app,
        elapsed_ms: Date.now() - startedAt,
        attempts,
      };
    }

    if (app) {
      const ui = await observeUiAutomation(Number(options.maxChars || 30000), app.handle, 750, 'uia_advisory');
      attempts += 1;
      if (ui.error) {
        return { ok: false, action: 'wait_for', status: 'uia_unavailable', error: ui.error, app, elapsed_ms: Date.now() - startedAt, attempts };
      }
      const objects = semanticObjects(ui.elements, app.bbox.width, app.bbox.height, workspacePath, ownerId);
      const match = objects.find(object => {
        if (targetId && object.target_id !== targetId) return false;
        if (!normalizedQuery) return true;
        return normalizeText(object.name).includes(normalizedQuery) || normalizeText(object.automation_id).includes(normalizedQuery);
      });
      if (match) {
        const generation = sceneGeneration([app], ui.elements);
        observations.set(observationKey(workspacePath, ownerId), {
          workspacePath,
          objects,
          windowHandle: app.handle,
          width: Math.max(1, app.bbox.width),
          height: Math.max(1, app.bbox.height),
          at: new Date().toISOString(),
          sceneGeneration: generation,
        });
        return {
          ok: true,
          action: 'wait_for',
          status: 'matched',
          found: true,
          condition: {
            ...(requestedText ? { text: requestedText } : {}),
            ...(targetId ? { target_id: targetId } : {}),
            ...(appTarget ? { app_target: appTarget } : {}),
          },
          app,
          scene_generation: generation,
          element: {
            target_id: match.target_id,
            label: match.label,
            role: match.role,
            control_type: match.control_type,
            automation_id: match.automation_id,
            bbox: match.bbox,
            center: match.center,
          },
          elapsed_ms: Date.now() - startedAt,
          attempts,
        };
      }
    }

    const remaining = deadline - Date.now();
    if (remaining <= 0) break;
    await new Promise(resolve => setTimeout(resolve, Math.min(WAIT_FOR_POLL_INTERVAL_MS, remaining)));
  }

  return {
    ok: true,
    action: 'wait_for',
    status: 'timed_out',
    found: false,
    condition: {
      ...(requestedText ? { text: requestedText } : {}),
      ...(targetId ? { target_id: targetId } : {}),
      ...(appTarget ? { app_target: appTarget } : {}),
      ...(requestedHandle ? { window_handle: requestedHandle } : {}),
    },
    ...(app ? { app } : {}),
    ...(lastWindowError ? { warning: lastWindowError } : {}),
    timeout_ms: timeoutMs,
    elapsed_ms: Date.now() - startedAt,
    attempts,
  };
}

async function cropScreenshot(
  workspacePath: string,
  ownerId: string,
  allowEphemeralVisionImage: boolean,
  app: AppWindowInfo,
  includeRawUi = false,
  captureMaxWidth?: number,
  captureMaxHeight?: number,
  includeUiTree = true,
  captureOccludedWindow = false,
): Promise<Record<string, unknown>> {
  const totalStarted = Date.now();
  const outPath = ephemeralScreenshotPath('app');
  let retainedForVision = false;
  try {
    const b = app.bbox;
    const script = jpegCaptureScript(outPath, [
      `$x=${Math.floor(b.x)}; $y=${Math.floor(b.y)}; $w=${Math.max(1, Math.floor(b.width))}; $h=${Math.max(1, Math.floor(b.height))}`,
    ], captureMaxWidth, captureMaxHeight, captureOccludedWindow ? app.handle : undefined, captureOccludedWindow ? app.process_id : undefined);
    const [result, ui] = await Promise.all([
      captureOccludedWindow ? runPowerShell(script, 15000, 'window_capture') : runPowerShell(script, 30000),
      includeUiTree
        ? observeUiAutomation(30000, app.handle, 750, 'uia_advisory')
        : Promise.resolve(skippedUiAutomation()),
    ]);
    if (!result.ok) return {
      ...captureFailure('app_observe', app),
      ...(captureOccludedWindow ? { error: `Background window presentation capture failed: ${String(result.output || 'PrintWindow failed').slice(0, 1200)}` } : {}),
    };
    let parsed: Record<string, unknown> = {};
    try { parsed = JSON.parse(result.output); } catch { return captureFailure('app_observe', app); }
    const elements = ui.elements;
    const objects = semanticObjects(elements, Number(parsed.width || b.width || 1), Number(parsed.height || b.height || 1), workspacePath, ownerId);
    for (const obj of objects) {
      obj.normalized_bbox = {
        x: Number(((obj.bbox.x - b.x) / Math.max(1, b.width)).toFixed(4)),
        y: Number(((obj.bbox.y - b.y) / Math.max(1, b.height)).toFixed(4)),
        width: Number((obj.bbox.width / Math.max(1, b.width)).toFixed(4)),
        height: Number((obj.bbox.height / Math.max(1, b.height)).toFixed(4)),
      };
    }
    const cacheKey = observationKey(workspacePath, ownerId);
    const generation = sceneGeneration([app], elements);
    observations.set(cacheKey, { workspacePath, objects, windowHandle: app.handle, width: Number(parsed.width || b.width || 1), height: Number(parsed.height || b.height || 1), at: new Date().toISOString(), sceneGeneration: generation });
    const payload: Record<string, unknown> = {
      ok: true,
      action: 'app_observe',
      app,
      screenshot_path: '[ephemeral application screenshot attached to this tool result when the selected model supports vision; deleted immediately after model input is prepared]',
      screenshot_retention: allowEphemeralVisionImage ? 'ephemeral-delete-after-vision-input' : 'ephemeral-deleted-before-tool-return',
      coordinate_system: 'virtual-screen-pixels',
      perception: {
        mode: captureOccludedWindow
          ? (includeUiTree ? 'background-window-printwindow-plus-windows-ui-automation' : 'background-window-printwindow-only')
          : (includeUiTree ? 'native-application-screenshot-plus-windows-ui-automation' : 'native-application-screenshot-only'),
        application_scope: captureOccludedWindow ? 'single-window-including-occluded-window' : 'single-visible-window',
        presentation_capture: captureOccludedWindow ? 'PrintWindow; target-application-rendering-support-required; minimized-window-not-supported' : undefined,
        ui_tree_status: includeUiTree ? (ui.error ? 'unavailable' : 'captured') : 'skipped',
        ui_tree_skipped: !includeUiTree,
        element_count: elements.length,
        visited_count: ui.visited,
        scene_generation: generation,
        scene_summary: buildSceneSummary(objects, Number(parsed.width || b.width || 1), Number(parsed.height || b.height || 1)),
        objects: compactSemanticObjects(objects),
        warning: ui.error || undefined,
      },
      telemetry: {
        capture_ms: result.elapsedMs,
        uia_ms: ui.elapsedMs,
        ui_tree_skipped: !includeUiTree,
        total_ms: Date.now() - totalStarted,
        element_count: elements.length,
        visited_count: ui.visited,
      },
      ...parsed,
    };
    if (includeRawUi) (payload.perception as Record<string, unknown>).elements = elements;
    const imageAvailable = parsed.image_available === true && fs.existsSync(outPath);
    if (allowEphemeralVisionImage && imageAvailable) {
      payload.vision_image_path = outPath;
      retainedForVision = true;
    } else if (allowEphemeralVisionImage && !imageAvailable) {
      payload.screenshot_warning = 'Screenshot exceeded the 768 KiB transfer budget and was omitted; semantic UI data remains available.';
    }
    return payload;
  } finally {
    if (!retainedForVision) removeEphemeralScreenshot(outPath);
  }
}

async function activateApp(app: AppWindowInfo, dryRun = false): Promise<Record<string, unknown>> {
  if (dryRun) return { ok: true, action: 'app_activate', dry_run: true, app };
  await pulseTakeoverOverlay();
  const script = [
    `$h = [IntPtr]${Number.parseInt(String(app.handle || '0').replace(/^0x/i, ''), 16) || 0}`,
    'if (-not [NewmarkComputerUseNative]::ActivateWindow($h)) { throw "Windows did not grant foreground focus to the selected application window." }',
    `Write-Output (@{ ok=$true; action='app_activate'; handle=${psQuote(app.handle)} } | ConvertTo-Json -Compress)`,
  ].join('\r\n');
  const result = await runPowerShell(script, 10000);
  if (!result.ok) return { ok: false, action: 'app_activate', error: result.output, app };
  try {
    const parsed = JSON.parse(result.output);
    parsed.app = app;
    return parsed;
  } catch { return { ok: true, action: 'app_activate', raw: result.output, app }; }
}

function scopedPoint(app: AppWindowInfo, x?: number, y?: number): { x: number; y: number; error?: string } {
  const nx = Number(x);
  const ny = Number(y);
  if (!Number.isFinite(nx) || !Number.isFinite(ny)) {
    return { x: app.center.x, y: app.center.y };
  }
  const px = nx >= 0 && nx <= 1 ? app.bbox.x + Math.round(app.bbox.width * nx) : app.bbox.x + Math.round(nx);
  const py = ny >= 0 && ny <= 1 ? app.bbox.y + Math.round(app.bbox.height * ny) : app.bbox.y + Math.round(ny);
  if (px < app.bbox.x || px > app.bbox.x + app.bbox.width || py < app.bbox.y || py > app.bbox.y + app.bbox.height) {
    return { x: px, y: py, error: 'app-scoped x/y is outside the selected application window.' };
  }
  return { x: px, y: py };
}

function semanticRole(controlType: string): string {
  const type = String(controlType || '').toLowerCase();
  if (type.includes('button')) return 'button';
  if (type.includes('edit') || type.includes('document')) return 'text';
  if (type.includes('menu')) return 'menu';
  if (type.includes('tab')) return 'tab';
  if (type.includes('list')) return 'list';
  if (type.includes('checkbox')) return 'checkbox';
  if (type.includes('radio')) return 'radio';
  return type || 'control';
}

function allowedActions(role: string): string[] {
  if (role === 'text') return ['click', 'type', 'key', 'scroll'];
  if (role === 'list') return ['click', 'move', 'scroll'];
  if (role === 'checkbox' || role === 'radio' || role === 'button' || role === 'tab' || role === 'menu') return ['click'];
  return ['click', 'move', 'scroll'];
}

function objectRisk(element: ObservedElement): 'low' | 'medium' {
  const marker = `${element.name} ${element.automation_id} ${element.control_type}`.toLowerCase();
  return /delete|remove|format|reset|shutdown|close|付款|支付|删除|移除|重置/.test(marker) ? 'medium' : 'low';
}

function normalizeText(value: string): string {
  return String(value || '').trim().toLowerCase().replace(/\s+/g, ' ').slice(0, 80);
}

function bucket(value: number, size = 48): number {
  const n = Number(value);
  return Number.isFinite(n) ? Math.round(n / size) : 0;
}

function stableKey(element: ObservedElement, role: string): string {
  const parts = [
    role,
    normalizeText(element.name),
    normalizeText(element.automation_id),
    normalizeText(element.class_name),
    String(element.process_id || 0),
    String(bucket(element.center?.x || element.bbox?.x || 0)),
    String(bucket(element.center?.y || element.bbox?.y || 0)),
  ];
  return crypto.createHash('sha1').update(parts.join('|')).digest('hex').slice(0, 12);
}

function intersectionOverUnion(left: ObservedElement['bbox'], right: ObservedElement['bbox']): number {
  const lx2 = left.x + left.width;
  const ly2 = left.y + left.height;
  const rx2 = right.x + right.width;
  const ry2 = right.y + right.height;
  const ix = Math.max(0, Math.min(lx2, rx2) - Math.max(left.x, right.x));
  const iy = Math.max(0, Math.min(ly2, ry2) - Math.max(left.y, right.y));
  const intersection = ix * iy;
  const union = (left.width * left.height) + (right.width * right.height) - intersection;
  return union > 0 ? intersection / union : 0;
}

function reusableTargetId(element: ObservedElement, role: string, key: string, previousByKey: Map<string, SemanticObject>, previousByLabel: Map<string, SemanticObject[]>): string {
  const direct = previousByKey.get(key);
  if (direct) return direct.target_id;
  const label = normalizeText(element.name || element.automation_id);
  for (const candidate of previousByLabel.get(`${role}|${label}`) || []) {
    if (intersectionOverUnion(candidate.bbox, element.bbox) >= 0.55) return candidate.target_id;
  }
  return `ui-${key}`;
}

function objectGroup(element: ObservedElement, role: string): string {
  const className = normalizeText(element.class_name);
  if (className) return className;
  const type = normalizeText(element.control_type);
  return type || role || 'control';
}

function objectPriority(element: ObservedElement, role: string, risk: 'low' | 'medium'): number {
  let score = 0;
  if (role === 'text') score += 50;
  if (role === 'button' || role === 'tab' || role === 'menu') score += 35;
  if (role === 'list') score += 25;
  if (element.name) score += 15;
  if (element.automation_id) score += 10;
  if (risk === 'medium') score += 20;
  const area = Math.max(0, element.bbox.width * element.bbox.height);
  if (area > 5000) score += 5;
  return score;
}

function semanticObjects(elements: ObservedElement[], screenWidth: number, screenHeight: number, workspacePath: string, ownerId: string): SemanticObject[] {
  const width = Math.max(1, screenWidth || 1);
  const height = Math.max(1, screenHeight || 1);
  const previous = observations.get(observationKey(workspacePath, ownerId))?.objects || [];
  const previousByKey = new Map(previous.map(candidate => [candidate.stable_key, candidate]));
  const previousByLabel = new Map<string, SemanticObject[]>();
  for (const candidate of previous) {
    const labelKey = `${candidate.role}|${normalizeText(candidate.name || candidate.automation_id)}`;
    const list = previousByLabel.get(labelKey) || [];
    list.push(candidate);
    previousByLabel.set(labelKey, list);
  }
  return elements.slice(0, 120).map((element, index) => {
    const role = semanticRole(element.control_type);
    const risk = objectRisk(element);
    const key = stableKey(element, role);
    return {
      ...element,
      target_id: reusableTargetId(element, role, key, previousByKey, previousByLabel),
      stable_key: key,
      role,
      label: element.name || element.automation_id || `${role}-${index + 1}`,
      group: objectGroup(element, role),
      priority: objectPriority(element, role, risk),
      allowed_actions: allowedActions(role),
      risk,
      normalized_bbox: {
        x: Number((element.bbox.x / width).toFixed(4)),
        y: Number((element.bbox.y / height).toFixed(4)),
        width: Number((element.bbox.width / width).toFixed(4)),
        height: Number((element.bbox.height / height).toFixed(4)),
      },
    };
  });
}

function buildSceneSummary(objects: SemanticObject[], screenWidth: number, screenHeight: number): Record<string, unknown> {
  const roleCounts: Record<string, number> = {};
  for (const obj of objects) roleCounts[obj.role] = (roleCounts[obj.role] || 0) + 1;
  const highPriorityObjects = objects
    .slice()
    .sort((a, b) => b.priority - a.priority || a.label.localeCompare(b.label))
    .slice(0, 12)
    .map(obj => ({
      target_id: obj.target_id,
      label: obj.label,
      role: obj.role,
      group: obj.group,
      risk: obj.risk,
      priority: obj.priority,
      allowed_actions: obj.allowed_actions,
      normalized_bbox: obj.normalized_bbox,
    }));
  return {
    scene_name: 'Windows desktop snapshot',
    screen: { width: screenWidth, height: screenHeight },
    role_counts: roleCounts,
    high_priority_objects: highPriorityObjects,
    action_hint: 'Call observe after actions that may change focus, layout, menus, or dialogs; target_id values are stable across similar consecutive observations when possible.',
  };
}

function compactSemanticObjects(objects: SemanticObject[], limit = 48): Record<string, unknown>[] {
  return objects
    .slice()
    .sort((left, right) => right.priority - left.priority || left.label.localeCompare(right.label))
    .slice(0, limit)
    .map(object => ({
      target_id: object.target_id,
      label: object.label,
      role: object.role,
      group: object.group,
      risk: object.risk,
      priority: object.priority,
      allowed_actions: object.allowed_actions,
      bbox: object.bbox,
      center: object.center,
      normalized_bbox: object.normalized_bbox,
      process_id: object.process_id,
      automation_id: object.automation_id || undefined,
    }));
}

function resolveTarget(targetId: string, workspacePath: string, ownerId: string): { x: number; y: number; target?: SemanticObject; error?: string } | null {
  const id = String(targetId || '').trim();
  if (!id) return null;
  const observation = observations.get(observationKey(workspacePath, ownerId));
  if (!observation) return { x: 0, y: 0, error: `No observation cache for target_id=${id}. Call computer_use observe first.` };
  const target = observation.objects.find(obj => obj.target_id === id);
  if (!target) return { x: 0, y: 0, error: `target_id not found in latest observation: ${id}.` };
  return { x: target.center.x, y: target.center.y, target };
}

async function screenshot(
  workspacePath: string,
  ownerId: string,
  allowEphemeralVisionImage: boolean,
  includeRawUi = false,
  captureMaxWidth?: number,
  captureMaxHeight?: number,
  sparseWaitMs?: number,
  signal?: AbortSignal,
  includeUiTree = true,
): Promise<Record<string, unknown>> {
  const totalStarted = Date.now();
  const sparseDurationMs = boundedSparseWait(sparseWaitMs);
  const sparseStarted = Date.now();
  const sparse = sparseDurationMs > 0 ? await waitForSparseChange(sparseDurationMs, signal) : undefined;
  const sparseWallMs = sparse ? Date.now() - sparseStarted : 0;
  if (signal?.aborted) throw sparseAbortError(signal);
  const sparseDetails = sparse ? {
    method: 'coarse-grid-luminance-change-wakeup',
    grid_width: 32,
    grid_height: 18,
    sample_count: sparse.sampleCount,
    changed_cells: sparse.changedCells,
    triggered: sparse.triggered,
    reason: sparse.reason,
    elapsed_ms: sparse.elapsedMs,
    wall_elapsed_ms: sparseWallMs,
    fresh_full_observation_follows: true,
    interpretation: 'Wake signal only. A timeout or no detected change is not evidence that the screen stayed unchanged; small, brief, or color-only changes can be missed.',
    ...(sparse.error ? { warning: sparse.error } : {}),
  } : undefined;
  const outPath = ephemeralScreenshotPath('observe');
  let retainedForVision = false;
  try {
    const script = jpegCaptureScript(outPath, [
      '$bounds = [System.Windows.Forms.SystemInformation]::VirtualScreen',
      '$x=$bounds.Left; $y=$bounds.Top; $w=$bounds.Width; $h=$bounds.Height',
    ], captureMaxWidth, captureMaxHeight);
    const foreground = await foregroundWindowHandle();
    const [result, ui, apps] = await Promise.all([
      runPowerShell(script, 30000),
      includeUiTree && foreground.handle
        ? observeUiAutomation(30000, foreground.handle, 750, 'uia_advisory')
        : Promise.resolve(skippedUiAutomation(
          includeUiTree ? 'Foreground window handle is unavailable; UI Automation tree capture was skipped.' : undefined,
        )),
      includeUiTree
        ? observeAppWindows(30000, 750, 'windows_advisory')
        : Promise.resolve({ apps: [] as AppWindowInfo[], error: undefined as string | undefined, elapsedMs: 0 }),
    ]);
    if (signal?.aborted) throw sparseAbortError(signal);
    if (!result.ok) return { ...captureFailure('observe'), ...(sparseDetails ? { sparse_measurement: sparseDetails } : {}) };
    let parsed: Record<string, unknown> = {};
    try { parsed = JSON.parse(result.output); } catch { return { ...captureFailure('observe'), ...(sparseDetails ? { sparse_measurement: sparseDetails } : {}) }; }
    const screenWidth = Number(parsed.width || 1);
    const screenHeight = Number(parsed.height || 1);
    const objects = semanticObjects(ui.elements, screenWidth, screenHeight, workspacePath, ownerId);
    const generation = sceneGeneration(apps.apps, ui.elements);
    observations.set(observationKey(workspacePath, ownerId), { workspacePath, objects, windowHandle: foreground.handle || undefined, width: screenWidth, height: screenHeight, at: new Date().toISOString(), sceneGeneration: generation });
    const payload: Record<string, unknown> = {
      ok: true,
      action: 'observe',
      screenshot_path: '[ephemeral screenshot attached to this tool result when the selected model supports vision; deleted immediately after model input is prepared]',
      screenshot_retention: allowEphemeralVisionImage ? 'ephemeral-delete-after-vision-input' : 'ephemeral-deleted-before-tool-return',
      coordinate_system: 'virtual-screen-pixels',
      perception: {
        mode: includeUiTree ? 'native-screenshot-plus-windows-ui-automation' : 'native-screenshot-only',
        ui_tree_status: includeUiTree ? (ui.error ? 'unavailable' : 'captured') : 'skipped',
        ui_tree_skipped: !includeUiTree,
        vision_assist: {
          when_model_supports_vision: includeUiTree
            ? 'The Agent sends this screenshot as image input together with the UI Automation element tree, so visual recognition and control bounding boxes can be used in the same decision step.'
            : 'The Agent receives this screenshot as image input without UI Automation traversal or semantic target IDs.',
          fallback_without_vision: includeUiTree
            ? 'Use the UI Automation element tree, bbox, center coordinates, and semantic target IDs only; no screenshot file path is retained or exposed.'
            : 'This result has no semantic target IDs; request include_ui_tree=true for a UI Automation element tree.',
        },
        element_count: ui.elements.length,
        visited_count: ui.visited,
        scene_generation: generation,
        scene_summary: buildSceneSummary(objects, screenWidth, screenHeight),
        objects: compactSemanticObjects(objects),
        ...(sparseDetails ? { sparse_measurement: sparseDetails } : {}),
        object_usage: includeUiTree
          ? 'Prefer target_id from scene_summary.high_priority_objects or objects for click/move/scroll when available; it resolves to the latest observed center coordinate and keeps actions tied to a semantic UI object.'
          : 'This screenshot-only observation has no semantic target IDs. Use visual coordinates or request another observe with include_ui_tree=true before using target_id.',
        warning: foreground.error || ui.error || apps.error || undefined,
        note: includeUiTree
          ? 'Native screenshot plus a bounded, foreground-window-scoped Windows UI Automation tree. No third-party server or code is loaded.'
          : 'Fast native screenshot path; UI Automation traversal was intentionally skipped. No third-party server or code is loaded.',
      },
      telemetry: {
        capture_ms: result.elapsedMs,
        uia_ms: ui.elapsedMs,
        ui_tree_skipped: !includeUiTree,
        app_list_ms: apps.elapsedMs,
        foreground_ms: foreground.elapsedMs,
        total_ms: Date.now() - totalStarted,
        element_count: ui.elements.length,
        visited_count: ui.visited,
        ...(sparse ? {
          sparse_sampling_ms: sparse.elapsedMs,
          sparse_wall_ms: sparseWallMs,
          sparse_configured_wait_ms: sparseDurationMs,
          sparse_sample_count: sparse.sampleCount,
          sparse_triggered: sparse.triggered,
        } : {}),
      },
      ...parsed,
    };
    if (includeRawUi) (payload.perception as Record<string, unknown>).elements = ui.elements;
    const imageAvailable = parsed.image_available === true && fs.existsSync(outPath);
    if (allowEphemeralVisionImage && imageAvailable) {
      payload.vision_image_path = outPath;
      retainedForVision = true;
    } else if (allowEphemeralVisionImage && !imageAvailable) {
      payload.screenshot_warning = 'Screenshot exceeded the 768 KiB transfer budget and was omitted; semantic UI data remains available.';
    }
    return payload;
  } finally {
    if (!retainedForVision) removeEphemeralScreenshot(outPath);
  }
}

async function wait(durationMs: number): Promise<Record<string, unknown>> {
  const ms = Math.min(Math.max(Math.floor(durationMs || 1000), 0), 60000);
  const start = Date.now();
  await new Promise(resolve => setTimeout(resolve, ms));
  return { ok: true, action: 'wait', duration_ms: Date.now() - start };
}

async function withRealMouseClickLimit<T>(operation: () => Promise<T>): Promise<T> {
  let unlock = () => {};
  const previous = realMouseClickQueue;
  realMouseClickQueue = new Promise<void>(resolve => { unlock = resolve; });
  await previous;
  try {
    const delayMs = Math.max(0, lastRealMouseClickAt + REAL_MOUSE_MIN_CLICK_INTERVAL_MS - Date.now());
    if (delayMs > 0) await new Promise(resolve => setTimeout(resolve, delayMs));
    try {
      return await operation();
    } finally {
      lastRealMouseClickAt = Date.now();
    }
  } finally {
    unlock();
  }
}

async function moveOrClick(action: string, x: number, y: number, button: string, dryRun: boolean, target?: SemanticObject): Promise<Record<string, unknown>> {
  const safeX = Math.floor(Number(x));
  const safeY = Math.floor(Number(y));
  if (!Number.isFinite(safeX) || !Number.isFinite(safeY)) return { ok: false, action, error: 'x and y are required pixel coordinates.' };
  if (dryRun) return { ok: true, action, dry_run: true, x: safeX, y: safeY, button: button || 'left', target: target ? { target_id: target.target_id, label: target.label, role: target.role, risk: target.risk } : undefined };
  const isRight = String(button || 'left').toLowerCase() === 'right';
  const down = isRight ? '0x0008' : '0x0002';
  const up = isRight ? '0x0010' : '0x0004';
  const clickScript = action === 'click'
    ? `[NewmarkComputerUseNative]::mouse_event(${down},0,0,0,[System.UIntPtr]::Zero); Start-Sleep -Milliseconds 40; [NewmarkComputerUseNative]::mouse_event(${up},0,0,0,[System.UIntPtr]::Zero);`
    : '';
  const script = [
    `if (-not [NewmarkComputerUseExtendedNative]::MoveCursorSmooth(${safeX}, ${safeY})) { throw "Smooth cursor movement failed for the requested screen coordinate." }`,
    clickScript,
    `Write-Output (@{ ok=$true; action=${psQuote(action)}; x=${safeX}; y=${safeY}; button=${psQuote(button || 'left')}; mouse_mode='real'; path_duration_ms=50; minimum_click_interval_ms=${REAL_MOUSE_MIN_CLICK_INTERVAL_MS} } | ConvertTo-Json -Compress)`,
  ].filter(Boolean).join('\r\n');
  const perform = async (): Promise<Record<string, unknown>> => {
    const result = await runPowerShell(script, 15000);
    if (!result.ok) return { ok: false, action, error: result.output };
    try {
      const parsed = JSON.parse(result.output);
      if (target) parsed.target = { target_id: target.target_id, label: target.label, role: target.role, risk: target.risk };
      return parsed;
    } catch { return { ok: true, action, raw: result.output }; }
  };
  return action === 'click' ? await withRealMouseClickLimit(perform) : await perform();
}

async function realMouseDrag(action: string, startX: number, startY: number, endX: number, endY: number, button: string, dryRun: boolean, app?: AppWindowInfo): Promise<Record<string, unknown>> {
  const points = [startX, startY, endX, endY].map(value => Math.floor(Number(value)));
  if (!points.every(Number.isFinite)) return { ok: false, action, error: 'start_x, start_y, end_x, and end_y are required pixel coordinates.' };
  const [safeStartX, safeStartY, safeEndX, safeEndY] = points;
  const normalizedButton = String(button || 'left').toLowerCase();
  if (normalizedButton !== 'left' && normalizedButton !== 'right') return { ok: false, action, error: 'button must be left or right.' };
  if (dryRun) return { ok: true, action, dry_run: true, start_x: safeStartX, start_y: safeStartY, end_x: safeEndX, end_y: safeEndY, button: normalizedButton, mouse_mode: 'real', ...(app ? { app } : {}) };
  const isRight = normalizedButton === 'right';
  const down = isRight ? '0x0008' : '0x0002';
  const up = isRight ? '0x0010' : '0x0004';
  const script = [
    '$buttonDown = $false',
    'try {',
    `  if (-not [NewmarkComputerUseExtendedNative]::MoveCursorSmooth(${safeStartX}, ${safeStartY})) { throw "Smooth cursor movement to drag start failed." }`,
    `  [NewmarkComputerUseNative]::mouse_event(${down},0,0,0,[System.UIntPtr]::Zero)`,
    '  $buttonDown = $true',
    `  if (-not [NewmarkComputerUseExtendedNative]::MoveCursorSmooth(${safeEndX}, ${safeEndY})) { throw "Smooth cursor movement during drag failed." }`,
    '} finally {',
    `  if ($buttonDown) { [NewmarkComputerUseNative]::mouse_event(${up},0,0,0,[System.UIntPtr]::Zero) }`,
    '}',
    `Write-Output (@{ ok=$true; action=${psQuote(action)}; start_x=${safeStartX}; start_y=${safeStartY}; end_x=${safeEndX}; end_y=${safeEndY}; button=${psQuote(normalizedButton)}; mouse_mode='real'; approach_path_duration_ms=50; drag_path_duration_ms=50; minimum_click_interval_ms=${REAL_MOUSE_MIN_CLICK_INTERVAL_MS} } | ConvertTo-Json -Compress)`,
  ].join('\r\n');
  const perform = async (): Promise<Record<string, unknown>> => {
    const result = await runPowerShell(script, 15000);
    if (!result.ok) return { ok: false, action, error: result.output, mouse_mode: 'real', ...(app ? { app } : {}) };
    try { return { ...(JSON.parse(result.output) as Record<string, unknown>), ...(app ? { app } : {}) }; }
    catch { return { ok: true, action, raw: result.output, mouse_mode: 'real', ...(app ? { app } : {}) }; }
  };
  return await withRealMouseClickLimit(perform);
}

async function scrollAt(x: number, y: number, scrollX: number, scrollY: number, dryRun: boolean, target?: SemanticObject): Promise<Record<string, unknown>> {
  const safeX = Math.floor(Number(x));
  const safeY = Math.floor(Number(y));
  const deltaY = Math.floor(Number(scrollY || 0));
  const deltaX = Math.floor(Number(scrollX || 0));
  if (!Number.isFinite(safeX) || !Number.isFinite(safeY)) return { ok: false, action: 'scroll', error: 'x and y are required pixel coordinates or provide target_id.' };
  if (!Number.isFinite(deltaX) || !Number.isFinite(deltaY) || (deltaX === 0 && deltaY === 0)) return { ok: false, action: 'scroll', error: 'scroll_x or scroll_y is required.' };
  if (dryRun) return { ok: true, action: 'scroll', dry_run: true, x: safeX, y: safeY, scroll_x: deltaX, scroll_y: deltaY, target: target ? { target_id: target.target_id, label: target.label, role: target.role, risk: target.risk } : undefined };
  const wheel = -deltaY;
  const hwheel = deltaX;
  const script = [
    `if (-not [NewmarkComputerUseExtendedNative]::MoveCursorSmooth(${safeX}, ${safeY})) { throw "Smooth cursor movement failed for the requested screen coordinate." }`,
    wheel ? `[NewmarkComputerUseNative]::mouse_event(0x0800,0,0,${wheel},[System.UIntPtr]::Zero);` : '',
    hwheel ? `[NewmarkComputerUseNative]::mouse_event(0x1000,0,0,${hwheel},[System.UIntPtr]::Zero);` : '',
    `Write-Output (@{ ok=$true; action='scroll'; x=${safeX}; y=${safeY}; scroll_x=${deltaX}; scroll_y=${deltaY} } | ConvertTo-Json -Compress)`,
  ].filter(Boolean).join('\r\n');
  const result = await runPowerShell(script, 15000);
  if (!result.ok) return { ok: false, action: 'scroll', error: result.output };
  try {
    const parsed = JSON.parse(result.output);
    if (target) parsed.target = { target_id: target.target_id, label: target.label, role: target.role, risk: target.risk };
    return parsed;
  } catch { return { ok: true, action: 'scroll', raw: result.output }; }
}

async function virtualMouseMoveOrClick(app: AppWindowInfo, ownerId: string, action: 'move' | 'click', x: number, y: number, button: string, dryRun: boolean, target?: SemanticObject): Promise<Record<string, unknown>> {
  const safeX = Math.floor(Number(x)), safeY = Math.floor(Number(y));
  if (!Number.isFinite(safeX) || !Number.isFinite(safeY)) return { ok: false, action, error: 'x and y are required pixel coordinates.' };
  const isRight = String(button || 'left').toLowerCase() === 'right';
  const prior = virtualCursorByOwner.get(ownerId);
  const sameWindow = prior?.windowHandle.toLowerCase() === app.handle.toLowerCase();
  const fromX = sameWindow ? prior!.x : app.center.x, fromY = sameWindow ? prior!.y : app.center.y;
  if (dryRun) return { ok: true, action, dry_run: true, mouse_mode: 'virtual', x: safeX, y: safeY, system_cursor_moved: false, app };
  const h = Number.parseInt(String(app.handle || '0').replace(/^0x/i, ''), 16) || 0;
  const script = [
    `$root = [IntPtr]${h}`,
    'if (-not [NewmarkComputerUseExtendedNative]::IsWindow($root)) { throw "The target window is no longer valid." }',
    `if ([NewmarkComputerUseExtendedNative]::GetProcessId($root) -ne ${app.process_id}) { throw "Window handle ownership changed before input." }`,
    `if (-not [NewmarkComputerUseExtendedNative]::IsClientPoint($root, ${safeX}, ${safeY})) { throw "Virtual mouse actions are limited to the target window client area." }`,
    '$foregroundBefore = [NewmarkComputerUseNative]::GetForegroundWindow().ToInt64()',
    `if (-not [NewmarkComputerUseExtendedNative]::PostMousePath($root, ${Math.floor(fromX)}, ${Math.floor(fromY)}, ${safeX}, ${safeY}, ${action === 'click' ? '$true' : '$false'}, ${isRight ? '$true' : '$false'})) { throw "The target application did not accept the posted mouse path." }`,
    `$target = [NewmarkComputerUseExtendedNative]::DeepestChildAtScreenPoint($root, ${safeX}, ${safeY})`,
    `$clientX = ${safeX}; $clientY = ${safeY}`,
    'if (-not [NewmarkComputerUseExtendedNative]::ScreenToClientPoint($target, [ref]$clientX, [ref]$clientY)) { throw "Could not resolve the target control coordinates." }',
    '$foregroundAfter = [NewmarkComputerUseNative]::GetForegroundWindow().ToInt64()',
    `Write-Output (@{ ok=$true; action=${psQuote(action)}; mouse_mode='virtual'; delivery='posted-window-messages'; queued=$true; action_completed=$false; system_cursor_moved=$false; foreground_changed=($foregroundBefore -ne $foregroundAfter); x=${safeX}; y=${safeY}; client_x=$clientX; client_y=$clientY; target_window=${psQuote(app.handle)}; target_control=('0x{0:X}' -f $target.ToInt64()); path_duration_ms=50 } | ConvertTo-Json -Compress)`,
  ].join('\r\n');
  const result = await runPowerShell(script, 10000);
  if (!result.ok) return { ok: false, action, mouse_mode: 'virtual', error: result.output, app, system_cursor_moved: false };
  try {
    const parsed = JSON.parse(result.output) as Record<string, unknown>;
    const targetHandle = String(parsed.target_control || app.handle);
    virtualCursorByOwner.set(ownerId, { windowHandle: app.handle, x: safeX, y: safeY, targetHandle });
    if (target) parsed.target = { target_id: target.target_id, label: target.label, role: target.role, risk: target.risk };
    return { ...parsed, app };
  } catch { return { ok: true, action, mouse_mode: 'virtual', raw: result.output, app, system_cursor_moved: false }; }
}

async function virtualMouseDrag(app: AppWindowInfo, ownerId: string, action: string, startX: number, startY: number, endX: number, endY: number, button: string, dryRun: boolean): Promise<Record<string, unknown>> {
  const points = [startX, startY, endX, endY].map(value => Math.floor(Number(value)));
  if (!points.every(Number.isFinite)) return { ok: false, action, mouse_mode: 'virtual', error: 'start_x, start_y, end_x, and end_y are required pixel coordinates.' };
  const [safeStartX, safeStartY, safeEndX, safeEndY] = points;
  const normalizedButton = String(button || 'left').toLowerCase();
  if (normalizedButton !== 'left' && normalizedButton !== 'right') return { ok: false, action, mouse_mode: 'virtual', error: 'button must be left or right.' };
  const prior = virtualCursorByOwner.get(ownerId);
  const sameWindow = prior?.windowHandle.toLowerCase() === app.handle.toLowerCase();
  const fromX = sameWindow ? prior!.x : app.center.x, fromY = sameWindow ? prior!.y : app.center.y;
  if (dryRun) return { ok: true, action, dry_run: true, mouse_mode: 'virtual', start_x: safeStartX, start_y: safeStartY, end_x: safeEndX, end_y: safeEndY, button: normalizedButton, system_cursor_moved: false, app };
  const h = Number.parseInt(String(app.handle || '0').replace(/^0x/i, ''), 16) || 0;
  const isRight = normalizedButton === 'right';
  const script = [
    `$root = [IntPtr]${h}`,
    'if (-not [NewmarkComputerUseExtendedNative]::IsWindow($root)) { throw "The target window is no longer valid." }',
    `if ([NewmarkComputerUseExtendedNative]::GetProcessId($root) -ne ${app.process_id}) { throw "Window handle ownership changed before drag input." }`,
    `if (-not [NewmarkComputerUseExtendedNative]::IsClientPoint($root, ${safeStartX}, ${safeStartY}) -or -not [NewmarkComputerUseExtendedNative]::IsClientPoint($root, ${safeEndX}, ${safeEndY})) { throw "Virtual drag endpoints must be inside the target window client area." }`,
    '$foregroundBefore = [NewmarkComputerUseNative]::GetForegroundWindow().ToInt64()',
    `if (-not [NewmarkComputerUseExtendedNative]::PostMouseDrag($root, ${Math.floor(fromX)}, ${Math.floor(fromY)}, ${safeStartX}, ${safeStartY}, ${safeEndX}, ${safeEndY}, ${isRight ? '$true' : '$false'})) { throw "The target application did not accept the posted drag path." }`,
    `$target = [NewmarkComputerUseExtendedNative]::DeepestChildAtScreenPoint($root, ${safeStartX}, ${safeStartY})`,
    '$foregroundAfter = [NewmarkComputerUseNative]::GetForegroundWindow().ToInt64()',
    `Write-Output (@{ ok=$true; action=${psQuote(action)}; mouse_mode='virtual'; delivery='posted-window-messages'; queued=$true; action_completed=$false; system_cursor_moved=$false; foreground_changed=($foregroundBefore -ne $foregroundAfter); start_x=${safeStartX}; start_y=${safeStartY}; end_x=${safeEndX}; end_y=${safeEndY}; button=${psQuote(normalizedButton)}; target_window=${psQuote(app.handle)}; target_control=('0x{0:X}' -f $target.ToInt64()); approach_path_duration_ms=50; drag_path_duration_ms=50 } | ConvertTo-Json -Compress)`,
  ].join('\r\n');
  const result = await runPowerShell(script, 10000);
  if (!result.ok) return { ok: false, action, mouse_mode: 'virtual', error: result.output, app, system_cursor_moved: false };
  try {
    const parsed = JSON.parse(result.output) as Record<string, unknown>;
    virtualCursorByOwner.set(ownerId, { windowHandle: app.handle, x: safeEndX, y: safeEndY, targetHandle: String(parsed.target_control || app.handle) });
    return { ...parsed, app };
  } catch { return { ok: true, action, mouse_mode: 'virtual', raw: result.output, app, system_cursor_moved: false }; }
}

async function virtualScroll(app: AppWindowInfo, x: number, y: number, scrollX: number, scrollY: number, dryRun: boolean): Promise<Record<string, unknown>> {
  const safeX = Math.floor(Number(x)), safeY = Math.floor(Number(y));
  const deltaX = Math.floor(Number(scrollX || 0)), deltaY = Math.floor(Number(scrollY || 0));
  if (!Number.isFinite(safeX) || !Number.isFinite(safeY) || (!deltaX && !deltaY)) return { ok: false, action: 'app_scroll', error: 'A valid point and non-zero scroll delta are required.' };
  if (dryRun) return { ok: true, action: 'app_scroll', dry_run: true, mouse_mode: 'virtual', x: safeX, y: safeY, scroll_x: deltaX, scroll_y: deltaY, system_cursor_moved: false };
  const h = Number.parseInt(String(app.handle || '0').replace(/^0x/i, ''), 16) || 0;
  const wheelY = ((-deltaY & 0xffff) << 16) >>> 0, wheelX = ((deltaX & 0xffff) << 16) >>> 0;
  const script = [
    `$root = [IntPtr]${h}`,
    'if (-not [NewmarkComputerUseExtendedNative]::IsClientPoint($root, ' + safeX + ', ' + safeY + ')) { throw "Virtual scrolling is limited to the target window client area." }',
    `if ([NewmarkComputerUseExtendedNative]::GetProcessId($root) -ne ${app.process_id}) { throw "Window handle ownership changed before scrolling." }`,
    `$target = [NewmarkComputerUseExtendedNative]::DeepestChildAtScreenPoint($root, ${safeX}, ${safeY})`,
    `$lParam = [NewmarkComputerUseExtendedNative]::PackPoint(${safeX}, ${safeY})`,
    ...(deltaY ? [`if (-not [NewmarkComputerUseExtendedNative]::PostWindowMessage($target, 0x020A, [uint32]${wheelY}, $lParam)) { throw "WM_MOUSEWHEEL could not be queued." }`] : []),
    ...(deltaX ? [`if (-not [NewmarkComputerUseExtendedNative]::PostWindowMessage($target, 0x020E, [uint32]${wheelX}, $lParam)) { throw "WM_MOUSEHWHEEL could not be queued." }`] : []),
    `Write-Output (@{ ok=$true; action='app_scroll'; mouse_mode='virtual'; delivery='posted-window-messages'; queued=$true; action_completed=$false; system_cursor_moved=$false; x=${safeX}; y=${safeY}; scroll_x=${deltaX}; scroll_y=${deltaY}; target_window=${psQuote(app.handle)} } | ConvertTo-Json -Compress)`,
  ].join('\r\n');
  const result = await runPowerShell(script, 10000);
  if (!result.ok) return { ok: false, action: 'app_scroll', mouse_mode: 'virtual', error: result.output, app, system_cursor_moved: false };
  try { return { ...(JSON.parse(result.output) as Record<string, unknown>), app }; }
  catch { return { ok: true, action: 'app_scroll', mouse_mode: 'virtual', raw: result.output, app, system_cursor_moved: false }; }
}

function virtualKeyCodes(key: string): { modifiers: number[]; keyCode: number; shiftCase?: boolean } | undefined {
  const aliases: Record<string, number> = {
    enter: 0x0d, return: 0x0d, tab: 0x09, esc: 0x1b, escape: 0x1b, backspace: 0x08, bksp: 0x08,
    delete: 0x2e, del: 0x2e, insert: 0x2d, ins: 0x2d, space: 0x20, up: 0x26, arrowup: 0x26,
    down: 0x28, arrowdown: 0x28, left: 0x25, arrowleft: 0x25, right: 0x27, arrowright: 0x27,
    home: 0x24, end: 0x23, pageup: 0x21, pgup: 0x21, pagedown: 0x22, pgdn: 0x22,
  };
  let parts = String(key || '').trim().split('+').map(part => part.trim()).filter(Boolean);
  if (parts.length === 1) {
    const notation = /^([+^%]*)(?:\{([^{}]+)\}|(.))$/.exec(parts[0]);
    if (notation && (notation[1] || notation[2])) {
      const modifiers = notation[1].split('').map(modifier => modifier === '^' ? 0x11 : modifier === '%' ? 0x12 : 0x10);
      parts = [...modifiers.map(code => code === 0x11 ? 'ctrl' : code === 0x12 ? 'alt' : 'shift'), notation[2] || notation[3]];
    }
  }
  if (!parts.length) return undefined;
  const modifiers: number[] = [];
  for (const part of parts.slice(0, -1)) {
    const modifier = part.toLowerCase();
    const code = modifier === 'ctrl' || modifier === 'control' ? 0x11 : modifier === 'alt' ? 0x12 : modifier === 'shift' ? 0x10 : 0;
    if (!code) return undefined;
    if (!modifiers.includes(code)) modifiers.push(code);
  }
  const final = parts[parts.length - 1];
  const lower = final.toLowerCase();
  let keyCode = aliases[lower];
  if (!keyCode && /^f(?:[1-9]|1[0-6])$/i.test(final)) keyCode = 0x70 + Number(final.slice(1)) - 1;
  if (!keyCode && /^[a-z0-9]$/i.test(final)) keyCode = final.toUpperCase().charCodeAt(0);
  if (!keyCode || keyCode > 0xffff) return undefined;
  const shiftCase = /^[A-Z]$/.test(final) && !modifiers.includes(0x10);
  if (shiftCase) modifiers.push(0x10);
  return { modifiers, keyCode, shiftCase };
}

async function virtualTypeText(app: AppWindowInfo, ownerId: string, text: string, dryRun: boolean): Promise<Record<string, unknown>> {
  const value = String(text || '');
  if (!value) return { ok: false, action: 'app_type', error: 'text is required.' };
  if (value.length > 4096) return { ok: false, action: 'app_type', error: 'Virtual app_type is capped at 4096 UTF-16 code units per action.' };
  const prior = virtualCursorByOwner.get(ownerId);
  const targetHandle = prior?.windowHandle.toLowerCase() === app.handle.toLowerCase() ? prior.targetHandle : app.handle;
  if (dryRun) return { ok: true, action: 'app_type', dry_run: true, mouse_mode: 'virtual', chars: value.length, app, system_cursor_moved: false };
  const h = Number.parseInt(String(targetHandle || app.handle).replace(/^0x/i, ''), 16) || 0;
  const codes = Array.from({ length: value.length }, (_, index) => value.charCodeAt(index));
  const script = [
    `$target = [IntPtr]${h}`,
    'if (-not [NewmarkComputerUseExtendedNative]::IsWindow($target)) { throw "The target control window is no longer valid." }',
    `if ([NewmarkComputerUseExtendedNative]::GetProcessId($target) -ne ${app.process_id}) { throw "Target control ownership changed before typing." }`,
    `$codes = @(${codes.join(',')})`,
    'foreach ($code in $codes) { if (-not [NewmarkComputerUseExtendedNative]::PostWindowMessage($target, 0x0102, [uint32]$code, 0)) { throw "WM_CHAR could not be queued for the target window." } }',
    `Write-Output (@{ ok=$true; action='app_type'; mouse_mode='virtual'; delivery='posted-window-messages'; queued=$true; action_completed=$false; system_cursor_moved=$false; chars=${value.length}; target_window=${psQuote(app.handle)} } | ConvertTo-Json -Compress)`,
  ].join('\r\n');
  const result = await runPowerShell(script, 10000);
  if (!result.ok) return { ok: false, action: 'app_type', mouse_mode: 'virtual', error: result.output, app, system_cursor_moved: false };
  try { return { ...(JSON.parse(result.output) as Record<string, unknown>), app }; }
  catch { return { ok: true, action: 'app_type', mouse_mode: 'virtual', raw: result.output, app, system_cursor_moved: false }; }
}

async function virtualSendKey(app: AppWindowInfo, ownerId: string, key: string, dryRun: boolean): Promise<Record<string, unknown>> {
  const parsed = virtualKeyCodes(key);
  if (!parsed) return { ok: false, action: 'app_key', mouse_mode: 'virtual', error: 'Virtual app_key accepts one key or a ctrl/alt/shift chord such as ctrl+l, enter, or F5.' };
  const prior = virtualCursorByOwner.get(ownerId);
  const targetHandle = prior?.windowHandle.toLowerCase() === app.handle.toLowerCase() ? prior.targetHandle : app.handle;
  if (dryRun) return { ok: true, action: 'app_key', dry_run: true, mouse_mode: 'virtual', key, app, system_cursor_moved: false };
  const h = Number.parseInt(String(targetHandle || app.handle).replace(/^0x/i, ''), 16) || 0;
  const keyDowns = [...parsed.modifiers, parsed.keyCode];
  const keyUps = [...keyDowns].reverse();
  const script = [
    `$target = [IntPtr]${h}`,
    'if (-not [NewmarkComputerUseExtendedNative]::IsWindow($target)) { throw "The target control window is no longer valid." }',
    `if ([NewmarkComputerUseExtendedNative]::GetProcessId($target) -ne ${app.process_id}) { throw "Target control ownership changed before sending keys." }`,
    ...keyDowns.map(code => `if (-not [NewmarkComputerUseExtendedNative]::PostWindowMessage($target, 0x0100, ${code}, [NewmarkComputerUseExtendedNative]::KeyMessageLParam(${code}, $false))) { throw "WM_KEYDOWN could not be queued." }`),
    ...keyUps.map(code => `if (-not [NewmarkComputerUseExtendedNative]::PostWindowMessage($target, 0x0101, ${code}, [NewmarkComputerUseExtendedNative]::KeyMessageLParam(${code}, $true))) { throw "WM_KEYUP could not be queued." }`),
    `Write-Output (@{ ok=$true; action='app_key'; mouse_mode='virtual'; delivery='posted-window-messages'; queued=$true; action_completed=$false; system_cursor_moved=$false; key=${psQuote(key)}; target_window=${psQuote(app.handle)} } | ConvertTo-Json -Compress)`,
  ].join('\r\n');
  const result = await runPowerShell(script, 10000);
  if (!result.ok) return { ok: false, action: 'app_key', mouse_mode: 'virtual', error: result.output, app, system_cursor_moved: false };
  try { return { ...(JSON.parse(result.output) as Record<string, unknown>), app }; }
  catch { return { ok: true, action: 'app_key', mouse_mode: 'virtual', raw: result.output, app, system_cursor_moved: false }; }
}

function bindVirtualApp(app: AppWindowInfo, ownerId: string, dryRun: boolean): Record<string, unknown> {
  if (!dryRun) virtualCursorByOwner.set(ownerId, { windowHandle: app.handle, x: app.center.x, y: app.center.y, targetHandle: app.handle });
  return { ok: true, action: 'app_activate', mouse_mode: 'virtual', virtual_window_bound: true, foreground_activated: false, system_cursor_moved: false, ...(dryRun ? { dry_run: true } : {}), app };
}

function clearVirtualCursor(ownerId: string): void {
  for (const key of virtualCursorByOwner.keys()) {
    if (key === ownerId || key.startsWith(`${ownerId}:`)) virtualCursorByOwner.delete(key);
  }
}

async function typeText(text: string, dryRun: boolean): Promise<Record<string, unknown>> {
  const value = String(text || '');
  if (!value) return { ok: false, action: 'type', error: 'text is required.' };
  if (dryRun) return { ok: true, action: 'type', dry_run: true, chars: value.length };
  const script = [
    `[System.Windows.Forms.SendKeys]::SendWait(${psQuote(encodeSendKeysText(value))})`,
    `Write-Output (@{ ok=$true; action='type'; chars=${value.length} } | ConvertTo-Json -Compress)`,
  ].join('\r\n');
  const result = await runPowerShell(script, 15000);
  if (!result.ok) return { ok: false, action: 'type', error: result.output };
  try { return JSON.parse(result.output); } catch { return { ok: true, action: 'type', raw: result.output }; }
}

async function sendKey(key: string, dryRun: boolean): Promise<Record<string, unknown>> {
  const value = String(key || '').trim();
  if (!value) return { ok: false, action: 'key', error: 'key is required.' };
  if (dryRun) return { ok: true, action: 'key', dry_run: true, key: value };
  const sendKeysValue = normalizeSendKeysKey(value);
  if (!sendKeysValue) return { ok: false, action: 'key', error: `Unsupported key or key chord: ${value}` };
  const script = [
    `[System.Windows.Forms.SendKeys]::SendWait(${psQuote(sendKeysValue)})`,
    `Write-Output (@{ ok=$true; action='key'; key=${psQuote(value)} } | ConvertTo-Json -Compress)`,
  ].join('\r\n');
  const result = await runPowerShell(script, 15000);
  if (!result.ok) return { ok: false, action: 'key', error: result.output };
  try { return JSON.parse(result.output); } catch { return { ok: true, action: 'key', raw: result.output }; }
}

async function foregroundSceneGeneration(): Promise<{ generation: string; elapsedMs: number; warning?: string }> {
  const handleResult = await foregroundWindowHandle();
  const handle = handleResult.handle;
  const [apps, ui] = await Promise.all([
    observeAppWindows(30000),
    handle
      ? observeUiAutomation(30000, handle)
      : Promise.resolve(skippedUiAutomation('Foreground window handle is unavailable; UI Automation tree capture was skipped.')),
  ]);
  return {
    generation: sceneGeneration(apps.apps, ui.elements),
    elapsedMs: Math.max(handleResult.elapsedMs, apps.elapsedMs, ui.elapsedMs),
    warning: handleResult.error || apps.error || ui.error,
  };
}

async function executeSequence(options: ComputerUseOptions, ownerId: string): Promise<Record<string, unknown>> {
  const steps = Array.isArray(options.steps) ? options.steps.slice(0, 3) : [];
  if (!steps.length) return { ok: false, action: 'sequence', error: 'steps must contain one to three low-risk actions.' };
  const cache = observations.get(observationKey(options.workspacePath, ownerId));
  if (!cache) return { ok: false, action: 'sequence', error: 'Call observe or app_observe before sequence.' };
  let expectedGeneration = cache.sceneGeneration;
  const completed: Record<string, unknown>[] = [];
  for (let index = 0; index < steps.length; index += 1) {
    const step = steps[index];
    const action = String(step.action || '').toLowerCase();
    if (!['move', 'click', 'scroll', 'wait', 'app_activate'].includes(action)) {
      return { ok: false, action: 'sequence', completed, stopped_at: index, requires_observe: true, error: `Unsupported sequence action: ${action}` };
    }
    let stepResult: Record<string, unknown>;
    if (action === 'move' || action === 'click') {
      const target = resolveTarget(String(step.targetId || ''), options.workspacePath, ownerId);
      if (target?.error) return { ok: false, action: 'sequence', completed, stopped_at: index, requires_observe: true, error: target.error };
      if (target?.target?.risk === 'medium') return { ok: false, action: 'sequence', completed, stopped_at: index, requires_observe: true, error: 'Medium-risk targets require a single action followed by observe.' };
      if (!options.dryRun) await pulseTakeoverOverlay();
      stepResult = await moveOrClick(action, target ? target.x : Number(step.x), target ? target.y : Number(step.y), String(step.button || 'left'), !!options.dryRun, target?.target);
    } else if (action === 'scroll') {
      const target = resolveTarget(String(step.targetId || ''), options.workspacePath, ownerId);
      if (target?.error) return { ok: false, action: 'sequence', completed, stopped_at: index, requires_observe: true, error: target.error };
      if (!options.dryRun) await pulseTakeoverOverlay();
      stepResult = await scrollAt(target ? target.x : Number(step.x), target ? target.y : Number(step.y), Number(step.scrollX || 0), Number(step.scrollY || 0), !!options.dryRun, target?.target);
    } else if (action === 'wait') {
      stepResult = await wait(Number(step.durationMs || 250));
    } else {
      const selected = await selectAppWindow(step.appTarget, step.windowHandle);
      if (!selected.app) return { ok: false, action: 'sequence', completed, stopped_at: index, requires_observe: true, error: selected.error };
      stepResult = await activateApp(selected.app, !!options.dryRun);
    }
    completed.push(stepResult);
    if (stepResult.ok !== true) return { ok: false, action: 'sequence', completed, stopped_at: index, requires_observe: true };
    if (index >= steps.length - 1 || options.dryRun) continue;
    const scene = await foregroundSceneGeneration();
    if (scene.generation !== expectedGeneration) {
      return {
        ok: true,
        action: 'sequence',
        completed,
        stopped_at: index + 1,
        requires_observe: true,
        stop_reason: 'focus-window-menu-dialog-or-scene-changed',
        previous_scene_generation: expectedGeneration,
        current_scene_generation: scene.generation,
        warning: scene.warning,
      };
    }
    expectedGeneration = scene.generation;
  }
  return { ok: true, action: 'sequence', completed, requires_observe: false, scene_generation: expectedGeneration };
}

function stringifyComputerUseResult(result: Record<string, unknown>): string {
  const retainedVisionImagePath = typeof result.vision_image_path === 'string' && result.vision_image_path.length <= 4096
    ? result.vision_image_path
    : '';
  let output = JSON.stringify(result, null, 2);
  if (Buffer.byteLength(output, 'utf8') <= 32768) return output;
  const perception = result.perception as Record<string, unknown> | undefined;
  if (perception) {
    delete perception.elements;
    if (Array.isArray(perception.objects)) perception.objects = perception.objects.slice(0, 32);
    perception.result_truncated = true;
  }
  if (Array.isArray(result.applications)) result.applications = result.applications.slice(0, 20);
  output = JSON.stringify(result, null, 2);
  return Buffer.byteLength(output, 'utf8') <= 32768
    ? output
    : JSON.stringify({
      ok: result.ok === true,
      action: result.action,
      error: result.error,
      warning: 'Computer Use result exceeded 32 KiB and was compacted.',
      width: result.width,
      height: result.height,
      capture_max_width: result.capture_max_width,
      capture_max_height: result.capture_max_height,
      image_width: result.image_width,
      image_height: result.image_height,
      image_bytes: result.image_bytes,
      image_mime: result.image_mime,
      screenshot_retention: result.screenshot_retention,
      telemetry: result.telemetry,
      ...(retainedVisionImagePath ? { vision_image_path: retainedVisionImagePath } : {}),
    }, null, 2);
}

export const computerUseInternals = {
  cleanupStaleScreenshots,
  ephemeralScreenshotPath,
  sparseMeasurementSampleBudget,
  stringifyComputerUseResult,
  normalizeSendKeysKey,
  encodeSendKeysText,
};

export async function runComputerUse(options: ComputerUseOptions): Promise<string> {
  const action = String(options.action || 'observe').toLowerCase();
  const ownerId = String(options.ownerId || 'direct');
  let result: Record<string, unknown>;
  if (process.platform !== 'win32') {
    result = { ok: false, action, error: 'computer_use currently supports native desktop control on Windows only.' };
  } else if (action === 'takeover_start') {
    const durationMs = Number(options.durationMs || options.duration_ms || 0);
    const mouseMode = options.mouseMode === 'virtual' ? 'virtual' : 'real';
    clearVirtualCursor(ownerId);
    if (mouseMode === 'virtual') {
      await stopTakeoverOverlay();
      result = { ok: true, action, takeover: true, mouse_mode: mouseMode, overlay: false, system_cursor_moved: false, foreground_activated: false };
    } else {
      result = await startTakeoverOverlay(durationMs, {
        colors: options.gradientColors || options.gradient_colors,
        speed: options.gradientSpeed ?? options.gradient_speed,
        width: options.gradientWidth ?? options.gradient_width,
        ownerPid: options.invocation === 'cli' && durationMs > 0 ? 0 : process.pid,
      });
      result.mouse_mode = mouseMode;
    }
  } else if (action === 'takeover_stop') {
    await stopTakeoverOverlay();
    clearVirtualCursor(ownerId);
    result = { ok: true, action: 'takeover_stop', takeover: false };
  } else if (action === 'observe') {
    if (options.mouseMode === 'virtual') {
      result = { ok: false, action, mouse_mode: 'virtual', error: 'Virtual mode requires app_observe with app_target/window_handle so it never captures or acts on the foreground desktop.' };
    } else {
      result = await screenshot(
        options.workspacePath,
        ownerId,
        !!options.allowEphemeralVisionImage,
        !!options.includeRawUi,
        options.captureMaxWidth,
        options.captureMaxHeight,
        options.sparseWaitMs,
        options.signal,
        options.includeUiTree !== false,
      );
    }
  } else if (action === 'app_list') {
    const first = await observeAppWindows(Number(options.maxChars || 60000), 30000, 'windows', options.mouseMode === 'virtual');
    const apps = first.apps.length || first.error ? first : await observeAppWindows(Number(options.maxChars || 60000), 30000, 'windows', options.mouseMode === 'virtual');
    result = {
      ok: true,
      action,
      applications: apps.apps,
      count: apps.apps.length,
      warning: apps.error || undefined,
      telemetry: { total_ms: first.elapsedMs + (apps === first ? 0 : apps.elapsedMs), retried_empty_result: apps !== first },
    };
  } else if (action === 'app_observe') {
    const selected = await selectAppWindow(options.appTarget, options.windowHandle, options.mouseMode === 'virtual');
    result = selected.app
      ? await cropScreenshot(
        options.workspacePath,
        ownerId,
        !!options.allowEphemeralVisionImage,
        selected.app,
        !!options.includeRawUi,
        options.captureMaxWidth,
        options.captureMaxHeight,
        options.includeUiTree !== false,
        options.mouseMode === 'virtual',
      )
      : { ok: false, action, error: selected.error, applications: selected.apps.slice(0, 20) };
  } else if (action === 'app_activate') {
    const selected = await selectAppWindow(options.appTarget, options.windowHandle, options.mouseMode === 'virtual');
    result = selected.app
      ? (options.mouseMode === 'virtual' ? bindVirtualApp(selected.app, ownerId, !!options.dryRun) : await activateApp(selected.app, !!options.dryRun))
      : { ok: false, action, error: selected.error, applications: selected.apps.slice(0, 20) };
  } else if (action === 'wait') {
    result = await wait(Number(options.durationMs || 1000));
  } else if (action === 'wait_for') {
    result = await waitForUi(options, ownerId);
  } else if (action === 'sequence') {
    result = options.mouseMode === 'virtual'
      ? { ok: false, action, mouse_mode: 'virtual', error: 'Virtual mode does not run foreground scene-checked sequences. Use app_observe followed by explicit app_* actions.' }
      : await executeSequence(options, ownerId);
  } else if (action === 'move' || action === 'click') {
    const target = resolveTarget(String(options.targetId || ''), options.workspacePath, ownerId);
    if (target?.error) {
      result = { ok: false, action, error: target.error };
    } else if (options.mouseMode === 'virtual') {
      const cache = observations.get(observationKey(options.workspacePath, ownerId));
      const selected = await selectAppWindow(options.appTarget, options.windowHandle || cache?.windowHandle, true);
      if (!selected.app) result = { ok: false, action, mouse_mode: 'virtual', error: selected.error || 'Virtual mode requires app_target or an app_observe target.', applications: selected.apps.slice(0, 20) };
      else {
        const point = target ? { x: target.x, y: target.y } : scopedPoint(selected.app, options.x, options.y);
        result = 'error' in point
          ? { ok: false, action, error: point.error, app: selected.app }
          : await virtualMouseMoveOrClick(selected.app, ownerId, action, point.x, point.y, String(options.button || 'left'), !!options.dryRun, target?.target);
      }
    } else {
      if (!options.dryRun) await pulseTakeoverOverlay();
      result = await moveOrClick(action, target ? target.x : Number(options.x), target ? target.y : Number(options.y), String(options.button || 'left'), !!options.dryRun, target?.target);
    }
  } else if (action === 'drag' && options.mouseMode !== 'virtual') {
    if (!options.dryRun) await pulseTakeoverOverlay();
    result = await realMouseDrag(action, Number(options.startX), Number(options.startY), Number(options.endX), Number(options.endY), String(options.button || 'left'), !!options.dryRun);
  } else if (action === 'drag' || action === 'app_drag') {
    const virtual = options.mouseMode === 'virtual';
    const cache = observations.get(observationKey(options.workspacePath, ownerId));
    const selected = await selectAppWindow(options.appTarget, options.windowHandle || (virtual && action === 'drag' ? cache?.windowHandle : undefined), virtual);
    if (!selected.app) {
      result = { ok: false, action, ...(virtual ? { mouse_mode: 'virtual' } : {}), error: selected.error || 'An app_target or window_handle is required for app_drag.', applications: selected.apps.slice(0, 20) };
    } else if (![options.startX, options.startY, options.endX, options.endY].every(value => Number.isFinite(Number(value)))) {
      result = { ok: false, action, error: 'start_x, start_y, end_x, and end_y are required pixel coordinates.' };
    } else {
      const start = scopedPoint(selected.app, options.startX, options.startY);
      const end = scopedPoint(selected.app, options.endX, options.endY);
      if (start.error || end.error) result = { ok: false, action, error: start.error || end.error, app: selected.app };
      else if (virtual) result = await virtualMouseDrag(selected.app, ownerId, action, start.x, start.y, end.x, end.y, String(options.button || 'left'), !!options.dryRun);
      else {
        const activated = await activateApp(selected.app, !!options.dryRun);
        result = activated.ok === true
          ? await realMouseDrag(action, start.x, start.y, end.x, end.y, String(options.button || 'left'), !!options.dryRun, selected.app)
          : { ...activated, action, app: selected.app };
      }
    }
  } else if (action === 'app_click') {
    const selected = await selectAppWindow(options.appTarget, options.windowHandle, options.mouseMode === 'virtual');
    if (!selected.app) result = { ok: false, action, error: selected.error, applications: selected.apps.slice(0, 20) };
    else {
      const point = scopedPoint(selected.app, options.x, options.y);
      if (point.error) result = { ok: false, action, error: point.error, app: selected.app };
      else if (options.mouseMode === 'virtual') {
        result = await virtualMouseMoveOrClick(selected.app, ownerId, 'click', point.x, point.y, String(options.button || 'left'), !!options.dryRun);
        result.action = action;
      }
      else {
        const activated = await activateApp(selected.app, !!options.dryRun);
        if (activated.ok !== true) result = { ...activated, action, app: selected.app };
        else {
          result = await moveOrClick('click', point.x, point.y, String(options.button || 'left'), !!options.dryRun);
          result.action = action;
          result.app = selected.app;
        }
      }
    }
  } else if (action === 'scroll') {
    const target = resolveTarget(String(options.targetId || ''), options.workspacePath, ownerId);
    if (target?.error) {
      result = { ok: false, action, error: target.error };
    } else if (options.mouseMode === 'virtual') {
      const cache = observations.get(observationKey(options.workspacePath, ownerId));
      const selected = await selectAppWindow(options.appTarget, options.windowHandle || cache?.windowHandle, true);
      if (!selected.app) result = { ok: false, action, mouse_mode: 'virtual', error: selected.error || 'Virtual mode requires an app-scoped target.', applications: selected.apps.slice(0, 20) };
      else {
        const point = target ? { x: target.x, y: target.y } : scopedPoint(selected.app, options.x, options.y);
        result = 'error' in point
          ? { ok: false, action, error: point.error, app: selected.app }
          : await virtualScroll(selected.app, point.x, point.y, Number(options.scrollX || 0), Number(options.scrollY || 0), !!options.dryRun);
      }
    } else {
      if (!options.dryRun) await pulseTakeoverOverlay();
      result = await scrollAt(target ? target.x : Number(options.x), target ? target.y : Number(options.y), Number(options.scrollX || 0), Number(options.scrollY || 0), !!options.dryRun, target?.target);
    }
  } else if (action === 'app_scroll') {
    const selected = await selectAppWindow(options.appTarget, options.windowHandle, options.mouseMode === 'virtual');
    if (!selected.app) result = { ok: false, action, error: selected.error, applications: selected.apps.slice(0, 20) };
    else {
      const point = scopedPoint(selected.app, options.x, options.y);
      if (point.error) result = { ok: false, action, error: point.error, app: selected.app };
      else if (options.mouseMode === 'virtual') result = await virtualScroll(selected.app, point.x, point.y, Number(options.scrollX || 0), Number(options.scrollY || 0), !!options.dryRun);
      else {
        const activated = await activateApp(selected.app, !!options.dryRun);
        if (activated.ok !== true) result = { ...activated, action, app: selected.app };
        else {
          result = await scrollAt(point.x, point.y, Number(options.scrollX || 0), Number(options.scrollY || 0), !!options.dryRun);
          result.action = action;
          result.app = selected.app;
        }
      }
    }
  } else if (action === 'type') {
    if (options.mouseMode === 'virtual') {
      const cache = observations.get(observationKey(options.workspacePath, ownerId));
      const selected = await selectAppWindow(options.appTarget, options.windowHandle || cache?.windowHandle, true);
      result = selected.app
        ? await virtualTypeText(selected.app, ownerId, String(options.text || ''), !!options.dryRun)
        : { ok: false, action, mouse_mode: 'virtual', error: selected.error || 'Virtual mode requires an app-scoped target.' };
    } else {
      if (!options.dryRun) await pulseTakeoverOverlay();
      result = await typeText(String(options.text || ''), !!options.dryRun);
    }
  } else if (action === 'app_type') {
    const selected = await selectAppWindow(options.appTarget, options.windowHandle, options.mouseMode === 'virtual');
    if (!selected.app) result = { ok: false, action, error: selected.error, applications: selected.apps.slice(0, 20) };
    else {
      if (options.mouseMode === 'virtual') result = await virtualTypeText(selected.app, ownerId, String(options.text || ''), !!options.dryRun);
      else {
        const activated = await activateApp(selected.app, !!options.dryRun);
        if (activated.ok !== true) result = { ...activated, action, app: selected.app };
        else result = await typeText(String(options.text || ''), !!options.dryRun);
      }
      result.action = action;
      result.app = selected.app;
    }
  } else if (action === 'key') {
    if (options.mouseMode === 'virtual') {
      const cache = observations.get(observationKey(options.workspacePath, ownerId));
      const selected = await selectAppWindow(options.appTarget, options.windowHandle || cache?.windowHandle, true);
      result = selected.app
        ? await virtualSendKey(selected.app, ownerId, String(options.key || ''), !!options.dryRun)
        : { ok: false, action, mouse_mode: 'virtual', error: selected.error || 'Virtual mode requires an app-scoped target.' };
    } else {
      if (!options.dryRun) await pulseTakeoverOverlay();
      result = await sendKey(String(options.key || ''), !!options.dryRun);
    }
  } else if (action === 'app_key') {
    const selected = await selectAppWindow(options.appTarget, options.windowHandle, options.mouseMode === 'virtual');
    if (!selected.app) result = { ok: false, action, error: selected.error, applications: selected.apps.slice(0, 20) };
    else {
      if (options.mouseMode === 'virtual') result = await virtualSendKey(selected.app, ownerId, String(options.key || ''), !!options.dryRun);
      else {
        const activated = await activateApp(selected.app, !!options.dryRun);
        if (activated.ok !== true) result = { ...activated, action, app: selected.app };
        else result = await sendKey(String(options.key || ''), !!options.dryRun);
      }
      result.action = action;
    }
  } else {
    result = { ok: false, action, error: `Unknown computer_use action: ${action}` };
  }
  return stringifyComputerUseResult(result);
}
