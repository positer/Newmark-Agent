/**
 * Verify NewMate desktop pet expressions (neutral, thinking, idea, happy, confused, working)
 * on real Windows UpdateLayeredWindow composited frames over both dark and light backgrounds,
 * and generate side-by-side visual inspection sheets for human/agent review.
 *
 * Run: node Newmark2DSH/scripts/verify-desktop-pet-expressions.mjs [evidenceDir]
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const out = path.resolve(process.argv[2] || path.join(here, '../evidence/pet-expressions'));
const pkg = path.resolve(here, '../packages/newmark-core');
const probeFile = path.join(here, 'lib/desktop-pet-render-probe.ps1');
const POWERSHELL = 'powershell.exe';
const EXPRESSIONS = ['neutral', 'thinking', 'idea', 'happy', 'confused', 'working', 'listening'];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(out, { recursive: true });

let checks = 0;
const check = (label, ok, detail) => {
  assert.ok(ok, `${label}${detail ? ': ' + JSON.stringify(detail) : ''}`);
  console.log(`ok ${++checks} - ${label}`);
};

function probe(args, timeout = 60000) {
  const stdout = execFileSync(
    POWERSHELL,
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', probeFile, ...args],
    { encoding: 'utf8', windowsHide: true, timeout, maxBuffer: 64 * 1024 * 1024 },
  );
  const lines = String(stdout).split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    if (lines[i].startsWith('{')) {
      const parsed = JSON.parse(lines[i]);
      if (parsed.ok === false) throw new Error(`probe failed: ${lines[i]}`);
      return parsed;
    }
  }
  throw new Error(`probe returned no JSON: ${stdout.slice(-400)}`);
}

const intersects = (a, b) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

function buildContactSheet(entries, title, outPath, cols = 3) {
  const psScript = [
    'Add-Type -AssemblyName System.Drawing',
    `$items = @(${entries.map((e) => `@{ label='${e.label}'; file='${e.file.replace(/'/g, "''")}' }`).join(',')})`,
    '$first = [System.Drawing.Image]::FromFile($items[0].file)',
    '$cw = $first.Width; $ch = $first.Height; $first.Dispose()',
    `$pad = 16; $labelH = 30; $cols = ${cols}; $rows = [int][Math]::Ceiling($items.Count / [double]$cols)`,
    '$sheetW = $cols * ($cw + $pad) + $pad; $sheetH = $rows * ($ch + $labelH + $pad) + $pad',
    '$sheet = New-Object System.Drawing.Bitmap($sheetW, $sheetH)',
    '$g = [System.Drawing.Graphics]::FromImage($sheet)',
    '$g.Clear([System.Drawing.Color]::FromArgb(24, 26, 32))',
    '$font = New-Object System.Drawing.Font("Microsoft YaHei UI", 11, [System.Drawing.FontStyle]::Bold)',
    '$fg = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(236, 240, 246))',
    'for ($i = 0; $i -lt $items.Count; $i++) {',
    '  $col = $i % $cols; $row = [int][Math]::Floor($i / $cols)',
    '  $x = $pad + $col * ($cw + $pad); $y = $pad + $row * ($ch + $labelH + $pad)',
    '  $img = [System.Drawing.Image]::FromFile($items[$i].file)',
    '  $g.DrawImage($img, $x, $y, $cw, $ch)',
    '  $img.Dispose()',
    '  $g.DrawString($items[$i].label, $font, $fg, $x + 4, $y + $ch + 4)',
    '}',
    '$font.Dispose(); $fg.Dispose(); $g.Dispose()',
    `$sheet.Save('${outPath.replace(/'/g, "''")}', [System.Drawing.Imaging.ImageFormat]::Png)`,
    '$sheet.Dispose()',
  ].join('\n');
  const scriptFile = path.join(out, `sheet-${title}.ps1`);
  fs.writeFileSync(scriptFile, psScript, 'utf8');
  execFileSync(POWERSHELL, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', scriptFile], {
    windowsHide: true,
    timeout: 30000,
  });
}

let child = null;
const petDirectory = path.join(out, 'pet');
try {
  fs.mkdirSync(petDirectory, { recursive: true });
  const prefsPath = path.join(out, 'prefs.json');
  fs.writeFileSync(prefsPath, JSON.stringify({ version: 2, size_multiplier: 1 }));
  const configPath = path.join(petDirectory, 'config.json');
  const modePath = path.join(petDirectory, 'mode.json');
  const statusFile = path.join(petDirectory, 'status.json');

  const config = {
    ownerPid: process.pid,
    desktop: 'Default',
    directory: petDirectory,
    settingsPath: prefsPath,
    menuThemePath: '',
    menuShellPath: path.join(pkg, 'components/computeruse/lib/desktop-menu.html'),
    menuCachePath: path.join(out, 'webview-cache'),
    asset: path.join(pkg, 'components/computeruse/assets/desktop-pet.png'),
  };
  fs.writeFileSync(configPath, JSON.stringify(config));
  const writeMode = (expression) => {
    fs.writeFileSync(modePath, JSON.stringify({
      visible: true,
      companion: true,
      cu: false,
      outline: false,
      dshExe: '',
      readerUntil: 0,
      bubbleDark: true,
      cuMode: 'virtual',
      spacePreview: {},
      expression,
    }));
  };
  writeMode({ name: 'neutral', id: 'init-neutral', setAt: Date.now(), expiresAt: 0 });

  const { compileDesktopPet } = await import(pathToFileURL(path.join(pkg, 'components/computeruse/lib/desktop-pet.js')));
  const executable = await compileDesktopPet();
  child = spawn(executable, [configPath], { windowsHide: true, stdio: 'ignore' });

  let status = null;
  for (let i = 0; i < 120; i += 1) {
    try {
      const s = JSON.parse(fs.readFileSync(statusFile, 'utf8'));
      if (s.pid === child.pid && s.pet_transition === 'idle' && s.pet_scale_x >= 0.999 && s.pet_scale_y >= 0.999) {
        status = s;
        break;
      }
    } catch {}
    await sleep(120);
  }
  check('pet compiled, launched, and settled in neutral idle state', Boolean(status) && status.expression === 'neutral');

  // Move pet clear of other topmost windows
  const env = probe(['-Action', 'environment']);
  const keep = (env.windows || [])
    .filter((w) => w.Visible && w.Topmost && w.Width > 0 && w.Height > 0 && w.Hwnd !== status.hwnd && (w.ExStyle & 0x00200000) === 0)
    .map((w) => ({ x: w.X, y: w.Y, width: w.Width, height: w.Height }));
  const workArea = { x: env.workArea[0], y: env.workArea[1], width: env.workArea[2], height: env.workArea[3] };
  const b = status.bounds;
  if (keep.some((k) => intersects(b, k))) {
    let target = null;
    for (let y = workArea.y + 40; y + b.height <= workArea.y + workArea.height - 40 && !target; y += 16) {
      for (let x = workArea.x + 40; x + b.width <= workArea.x + workArea.width - 40 && !target; x += 16) {
        const cand = { x, y, width: b.width, height: b.height };
        if (!keep.some((k) => intersects(cand, k))) target = cand;
      }
    }
    if (target) {
      probe(['-Action', 'move', '-HandleValue', String(status.hwnd), '-TargetX', String(target.x), '-TargetY', String(target.y)]);
      await sleep(250);
      status = JSON.parse(fs.readFileSync(statusFile, 'utf8'));
    }
  }

  const boundsArg = `${status.bounds.x},${status.bounds.y},${status.bounds.width},${status.bounds.height}`;
  const paintArg = `${status.paint_bounds.x},${status.paint_bounds.y},${status.paint_bounds.width},${status.paint_bounds.height}`;

  const darkEntries = [];
  const lightEntries = [];
  const shaByExprDark = {};
  let captureMode = 'screen-bitblt';
  const screenFrames = {};

  for (const expr of EXPRESSIONS) {
    writeMode({ name: expr, id: `expr-${expr}-${Date.now()}`, setAt: Date.now(), expiresAt: 0 });
    let observed = null;
    for (let i = 0; i < 40; i += 1) {
      await sleep(120);
      try {
        const s = JSON.parse(fs.readFileSync(statusFile, 'utf8'));
        if (s.expression === expr && s.pet_scale_x >= 0.98 && s.pet_scale_y >= 0.98) {
          observed = s;
          break;
        }
      } catch {}
    }
    check(`status.json reports expression "${expr}"`, observed?.expression === expr);

    if (captureMode === 'screen-bitblt') {
      await sleep(320); // allow entrance pop animation to settle for clean visual capture
      try {
        const darkRes = probe([
          '-Action', 'frames', '-HandleValue', String(status.hwnd),
          '-EvidenceDirectory', out, '-Prefix', `dark-${expr}`,
          '-Count', '1', '-IntervalMs', '50',
          '-PaintBounds', paintArg, '-StatusBounds', boundsArg, '-BackgroundLuma', '40',
        ]);
        const darkFrame = Array.isArray(darkRes.frames) ? darkRes.frames[0] : darkRes.frames;
        const lightRes = probe([
          '-Action', 'frames', '-HandleValue', String(status.hwnd),
          '-EvidenceDirectory', out, '-Prefix', `light-${expr}`,
          '-Count', '1', '-IntervalMs', '50',
          '-PaintBounds', paintArg, '-StatusBounds', boundsArg, '-BackgroundLuma', '235',
        ]);
        const lightFrame = Array.isArray(lightRes.frames) ? lightRes.frames[0] : lightRes.frames;
        screenFrames[expr] = { darkFrame, lightFrame };
      } catch (err) {
        if (expr === 'neutral') {
          captureMode = 'surface-export';
          console.log(`note - desktop CopyFromScreen unavailable (${err.message.split(/\r?\n/)[0]}); falling back to --render-expression exact surface export`);
        } else {
          throw err;
        }
      }
    }
  }

  // Test automatic expiry back to neutral on live pet process
  writeMode({ name: 'happy', id: `expr-expire-${Date.now()}`, setAt: Date.now(), expiresAt: Date.now() + 500 });
  await sleep(1100);
  const expiredStatus = JSON.parse(fs.readFileSync(statusFile, 'utf8'));
  check('expired expression automatically reverts to neutral', expiredStatus.expression === 'neutral');

  if (captureMode === 'screen-bitblt') {
    for (const expr of EXPRESSIONS) {
      const { darkFrame, lightFrame } = screenFrames[expr];
      shaByExprDark[expr] = darkFrame.sha256;
      check(`"${expr}" dark capture preserves transparent corners and renders content`, darkFrame.content && darkFrame.corners.every((c) => c === 0x282828));
      darkEntries.push({ label: expr, file: path.join(out, darkFrame.file) });
      check(`"${expr}" light capture preserves transparent corners and renders content`, lightFrame.content && lightFrame.corners.every((c) => c === 0xEBEBEB));
      lightEntries.push({ label: expr, file: path.join(out, lightFrame.file) });
    }
    for (const expr of EXPRESSIONS.filter((e) => e !== 'neutral')) {
      check(`"${expr}" visually differs from neutral`, shaByExprDark[expr] !== shaByExprDark.neutral, { neutral: shaByExprDark.neutral, expr: shaByExprDark[expr] });
    }
  } else {
    for (const expr of EXPRESSIONS) {
      const rawPng = path.join(out, `raw-${expr}.png`);
      execFileSync(executable, ['--render-expression', configPath, expr, rawPng], { windowsHide: true, timeout: 30000 });
      check(`exported surface PNG for "${expr}"`, fs.existsSync(rawPng));
    }

    const pb = status.paint_bounds;
    const inspectPs = [
      'Add-Type -AssemblyName System.Drawing',
      `$outDir = '${out.replace(/'/g, "''")}'`,
      `$exprs = @(${EXPRESSIONS.map((e) => `'${e}'`).join(',')})`,
      `$expectedW = ${status.bounds.width}; $expectedH = ${status.bounds.height}`,
      `$paintX = ${Math.round(pb.x)}; $paintY = ${Math.round(pb.y)}; $paintW = ${Math.round(pb.width)}; $paintH = ${Math.round(pb.height)}`,
      '$neutralBmp = New-Object System.Drawing.Bitmap((Join-Path $outDir "raw-neutral.png"))',
      '$results = @()',
      'foreach ($e in $exprs) {',
      '  $rawPath = Join-Path $outDir ("raw-" + $e + ".png")',
      '  $bmp = New-Object System.Drawing.Bitmap($rawPath)',
      '  $w = $bmp.Width; $h = $bmp.Height',
      '  $cornersAlphaZero = ($bmp.GetPixel(0,0).A -eq 0) -and ($bmp.GetPixel($w-1,0).A -eq 0) -and ($bmp.GetPixel(0,$h-1).A -eq 0) -and ($bmp.GetPixel($w-1,$h-1).A -eq 0)',
      '  $borderNonZero = 0',
      '  for ($x = 0; $x -lt $w; $x++) { if ($bmp.GetPixel($x, 0).A -gt 0 -or $bmp.GetPixel($x, $h-1).A -gt 0) { $borderNonZero++ } }',
      '  for ($y = 0; $y -lt $h; $y++) { if ($bmp.GetPixel(0, $y).A -gt 0 -or $bmp.GetPixel($w-1, $y).A -gt 0) { $borderNonZero++ } }',
      '  $headAlpha = 0; $headDiff = 0; $faceDiff = 0; $contentPixels = 0',
      '  for ($y = 0; $y -lt $h; $y++) {',
      '    for ($x = 0; $x -lt $w; $x++) {',
      '      $p = $bmp.GetPixel($x, $y); $np = $neutralBmp.GetPixel($x, $y)',
      '      if ($p.A -gt 12) { $contentPixels++ }',
      '      if ($y -lt $paintY -and $p.A -gt 0) { $headAlpha++ }',
      '      $changed = ([Math]::Abs([int]$p.A - [int]$np.A) + [Math]::Abs([int]$p.R - [int]$np.R) + [Math]::Abs([int]$p.G - [int]$np.G) + [Math]::Abs([int]$p.B - [int]$np.B)) -gt 24',
      '      if ($changed) {',
      '        if ($y -lt $paintY) { $headDiff++ }',
      '        elseif ($x -ge $paintX -and $x -lt ($paintX + $paintW) -and $y -ge $paintY -and $y -lt ($paintY + $paintH)) { $faceDiff++ }',
      '      }',
      '    }',
      '  }',
      '  $darkBmp = New-Object System.Drawing.Bitmap($w, $h)',
      '  $dg = [System.Drawing.Graphics]::FromImage($darkBmp); $dg.Clear([System.Drawing.Color]::FromArgb(40,40,40)); $dg.DrawImage($bmp, 0, 0, $w, $h); $dg.Dispose()',
      '  $darkPath = Join-Path $outDir ("dark-" + $e + ".png"); $darkBmp.Save($darkPath, [System.Drawing.Imaging.ImageFormat]::Png); $darkBmp.Dispose()',
      '  $lightBmp = New-Object System.Drawing.Bitmap($w, $h)',
      '  $lg = [System.Drawing.Graphics]::FromImage($lightBmp); $lg.Clear([System.Drawing.Color]::FromArgb(235,235,235)); $lg.DrawImage($bmp, 0, 0, $w, $h); $lg.Dispose()',
      '  $lightPath = Join-Path $outDir ("light-" + $e + ".png"); $lightBmp.Save($lightPath, [System.Drawing.Imaging.ImageFormat]::Png); $lightBmp.Dispose()',
      '  $bmp.Dispose()',
      '  $results += [pscustomobject]@{ expr=$e; width=$w; height=$h; sizeMatch=($w -eq $expectedW -and $h -eq $expectedH); cornersAlphaZero=$cornersAlphaZero; borderNonZero=$borderNonZero; contentPixels=$contentPixels; headAlpha=$headAlpha; headDiff=$headDiff; faceDiff=$faceDiff }',
      '}',
      '$neutralBmp.Dispose()',
      'ConvertTo-Json -InputObject @($results) -Compress',
    ].join('\n');
    const inspectFile = path.join(out, 'inspect-surface.ps1');
    fs.writeFileSync(inspectFile, inspectPs, 'utf8');
    const rawMetrics = execFileSync(
      POWERSHELL,
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', inspectFile],
      { encoding: 'utf8', windowsHide: true, timeout: 60000 },
    ).trim();
    const metrics = JSON.parse(rawMetrics);
    for (const m of metrics) {
      check(`"${m.expr}" surface dimensions match live status.bounds & edges unclipped`, m.sizeMatch && m.cornersAlphaZero && m.borderNonZero === 0 && m.contentPixels > 500, m);
      if (m.expr === 'neutral') {
        check('"neutral" has clean transparent overhead headroom', m.headAlpha === 0 && m.headDiff === 0 && m.faceDiff === 0, m);
      } else {
        check(`"${m.expr}" renders distinct overhead badge and eye/face pixels vs neutral`, m.headDiff > 40 && m.faceDiff > 80, m);
      }
      darkEntries.push({ label: m.expr, file: path.join(out, `dark-${m.expr}.png`) });
      lightEntries.push({ label: m.expr, file: path.join(out, `light-${m.expr}.png`) });
    }
  }

  buildContactSheet(darkEntries, 'dark', path.join(out, 'expressions-sheet-dark.png'), 4);
  buildContactSheet(lightEntries, 'light', path.join(out, 'expressions-sheet-light.png'), 4);
  check(`generated dark & light visual acceptance sheets (${captureMode})`, fs.existsSync(path.join(out, 'expressions-sheet-dark.png')) && fs.existsSync(path.join(out, 'expressions-sheet-light.png')));

  // Verify enter/settled/exit transition progression & alpha fade via --render-expression
  const transNeutral = path.join(out, 'raw-neutral.png');
  if (!fs.existsSync(transNeutral)) {
    execFileSync(executable, ['--render-expression', configPath, 'neutral', transNeutral], { windowsHide: true, timeout: 30000 });
  }
  const transSpecs = [
    { slug: 'enter-010', label: 'enter t=0.10', args: ['idea', path.join(out, 'trans-enter-010.png'), '0.10'] },
    { slug: 'enter-022', label: 'enter t=0.22', args: ['idea', path.join(out, 'trans-enter-022.png'), '0.22'] },
    { slug: 'settled-055', label: 'settled t=0.55', args: ['idea', path.join(out, 'trans-settled-055.png'), '0.55'] },
    { slug: 'exit-055', label: 'exit a=0.55', args: ['idea', path.join(out, 'trans-exit-055.png'), '0.55', '0.55'] },
    { slug: 'exit-020', label: 'exit a=0.20', args: ['idea', path.join(out, 'trans-exit-020.png'), '0.55', '0.20'] },
  ];
  for (const spec of transSpecs) {
    execFileSync(executable, ['--render-expression', configPath, ...spec.args], { windowsHide: true, timeout: 30000 });
    check(`exported transition frame "${spec.label}"`, fs.existsSync(spec.args[1]));
  }
  const pbTrans = status.paint_bounds;
  const transPs = [
    'Add-Type -AssemblyName System.Drawing',
    `$outDir = '${out.replace(/'/g, "''")}'`,
    `$specs = @(${transSpecs.map((s) => `@{ slug='${s.slug}'; label='${s.label}'; raw='${s.args[1].replace(/'/g, "''")}' }`).join(',')})`,
    `$expectedW = ${status.bounds.width}; $expectedH = ${status.bounds.height}`,
    `$paintY = ${Math.round(pbTrans.y)}`,
    `$neutralBmp = New-Object System.Drawing.Bitmap('${transNeutral.replace(/'/g, "''")}')`,
    `$settledBmp = New-Object System.Drawing.Bitmap('${transSpecs[2].args[1].replace(/'/g, "''")}')`,
    '$results = @()',
    'foreach ($s in $specs) {',
    '  $bmp = New-Object System.Drawing.Bitmap($s.raw)',
    '  $w = $bmp.Width; $h = $bmp.Height',
    '  $borderNonZero = 0',
    '  for ($x = 0; $x -lt $w; $x++) { if ($bmp.GetPixel($x, 0).A -gt 0 -or $bmp.GetPixel($x, $h-1).A -gt 0) { $borderNonZero++ } }',
    '  for ($y = 0; $y -lt $h; $y++) { if ($bmp.GetPixel(0, $y).A -gt 0 -or $bmp.GetPixel($w-1, $y).A -gt 0) { $borderNonZero++ } }',
    '  $headDiff = 0; $headOpacitySum = [long]0; $diffFromSettled = 0',
    '  for ($y = 0; $y -lt $paintY; $y++) {',
    '    for ($x = 0; $x -lt $w; $x++) {',
    '      $p = $bmp.GetPixel($x, $y); $np = $neutralBmp.GetPixel($x, $y); $sp = $settledBmp.GetPixel($x, $y)',
    '      $headOpacitySum += [int]$p.A',
    '      if (([Math]::Abs([int]$p.A - [int]$np.A) + [Math]::Abs([int]$p.R - [int]$np.R) + [Math]::Abs([int]$p.G - [int]$np.G) + [Math]::Abs([int]$p.B - [int]$np.B)) -gt 12) { $headDiff++ }',
    '      if (([Math]::Abs([int]$p.A - [int]$sp.A) + [Math]::Abs([int]$p.R - [int]$sp.R) + [Math]::Abs([int]$p.G - [int]$sp.G) + [Math]::Abs([int]$p.B - [int]$sp.B)) -gt 16) { $diffFromSettled++ }',
    '    }',
    '  }',
    '  $darkBmp = New-Object System.Drawing.Bitmap($w, $h)',
    '  $dg = [System.Drawing.Graphics]::FromImage($darkBmp); $dg.Clear([System.Drawing.Color]::FromArgb(40,40,40)); $dg.DrawImage($bmp, 0, 0, $w, $h); $dg.Dispose()',
    '  $darkPath = Join-Path $outDir ("dark-trans-" + $s.slug + ".png"); $darkBmp.Save($darkPath, [System.Drawing.Imaging.ImageFormat]::Png); $darkBmp.Dispose()',
    '  $bmp.Dispose()',
    '  $results += [pscustomobject]@{ slug=$s.slug; label=$s.label; sizeMatch=($w -eq $expectedW -and $h -eq $expectedH); borderNonZero=$borderNonZero; headDiff=$headDiff; headOpacitySum=$headOpacitySum; diffFromSettled=$diffFromSettled }',
    '}',
    '$neutralBmp.Dispose(); $settledBmp.Dispose()',
    'ConvertTo-Json -InputObject @($results) -Compress',
  ].join('\n');
  const transPsFile = path.join(out, 'inspect-transitions.ps1');
  fs.writeFileSync(transPsFile, transPs, 'utf8');
  const rawTransMetrics = execFileSync(
    POWERSHELL,
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', transPsFile],
    { encoding: 'utf8', windowsHide: true, timeout: 60000 },
  ).trim();
  const transMetrics = JSON.parse(rawTransMetrics);
  const bySlug = Object.fromEntries(transMetrics.map((m) => [m.slug, m]));
  for (const m of transMetrics) {
    check(`transition "${m.label}" matches bounds, unclipped, and visible vs neutral`, m.sizeMatch && m.borderNonZero === 0 && m.headDiff > 10, m);
  }
  check(
    'enter transition ramps opacity monotonically toward settled frame',
    bySlug['enter-010'].headOpacitySum < bySlug['enter-022'].headOpacitySum
      && bySlug['enter-022'].headOpacitySum < bySlug['settled-055'].headOpacitySum
      && bySlug['enter-022'].diffFromSettled > 80,
    bySlug,
  );
  check(
    'exit transition fades opacity monotonically from settled frame',
    bySlug['exit-020'].headOpacitySum < bySlug['exit-055'].headOpacitySum
      && bySlug['exit-055'].headOpacitySum < bySlug['settled-055'].headOpacitySum
      && bySlug['exit-055'].diffFromSettled > 80,
    bySlug,
  );
  const transEntries = transSpecs.map((s) => ({ label: s.label, file: path.join(out, `dark-trans-${s.slug}.png`) }));
  buildContactSheet(transEntries, 'transitions', path.join(out, 'transition-strip-dark.png'), 5);
  check('generated dark transition strip visual acceptance sheet', fs.existsSync(path.join(out, 'transition-strip-dark.png')));

  console.log(`PASS ${checks}/${checks} desktop pet expression checks passed`);
} finally {
  if (child && child.exitCode === null) {
    try { fs.writeFileSync(path.join(petDirectory, 'stop'), 'expr-gate-done'); } catch {}
    for (let i = 0; i < 20 && child.exitCode === null; i += 1) await sleep(100);
    if (child.exitCode === null) { try { child.kill(); } catch {} }
  }
}
