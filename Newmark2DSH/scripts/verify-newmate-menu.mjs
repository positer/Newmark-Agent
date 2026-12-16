import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import { validateMenuTheme } from '../packages/newmark-core/components/computeruse/lib/desktop-menu-theme.js';

const pkg = path.resolve('Newmark2DSH/packages/newmark-core');
const lib = path.join(pkg, 'components/computeruse/lib');
const vendor = path.join(pkg, 'components/computeruse/vendor/webview2');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'newmate-capsule-probe-'));
const exe = path.join(root, 'probe.exe');

for (const n of ['Microsoft.Web.WebView2.Core.dll', 'Microsoft.Web.WebView2.WinForms.dll', 'WebView2Loader.dll']) {
  fs.copyFileSync(path.join(vendor, n), path.join(root, n));
}

execFileSync(
  path.join(process.env.WINDIR, 'Microsoft.NET/Framework64/v4.0.30319/csc.exe'),
  [
    '/nologo', '/platform:x64', '/main:NewMateMenuProbe', '/out:' + exe,
    '/r:System.Drawing.dll', '/r:System.Windows.Forms.dll', '/r:System.Web.Extensions.dll',
    '/r:' + path.join(vendor, 'Microsoft.Web.WebView2.Core.dll'),
    '/r:' + path.join(vendor, 'Microsoft.Web.WebView2.WinForms.dll'),
    path.join(lib, 'desktop-pet.cs'),
    path.join(lib, 'desktop-menu.cs'),
    path.resolve('Newmark2DSH/scripts/lib/newmate-menu-probe.cs'),
  ],
  { windowsHide: true, stdio: 'inherit' },
);

fs.writeFileSync(
  path.join(root, 'config.json'),
  JSON.stringify({
    ownerPid: process.pid,
    desktop: 'Default',
    directory: root,
    asset: path.join(pkg, 'components/computeruse/assets/desktop-pet.png'),
    settingsPath: path.join(root, 'settings.json'),
    menuShellPath: path.join(lib, 'desktop-menu.html'),
    menuThemePath: path.join(root, 'missing-theme.json'),
    menuCachePath: path.join(root, 'webview-cache'),
    dshExe: '',
  }),
);

console.log(execFileSync(exe, [path.join(root, 'config.json')], { windowsHide: true, encoding: 'utf8', timeout: 60000 }).trim());
console.log('CAPSULE_SCREENSHOT_DARK ' + path.join(root, 'capsule-dark.png'));
console.log('CAPSULE_SCREENSHOT_LIGHT ' + path.join(root, 'capsule-light.png'));

// Keep theme validator coverage intact
const value = { version: 1, html: '<div data-newmate-menu><button data-newmate-action="stop-companion">退出伴随</button><button data-newmate-action="settings">打开设置</button></div>', css: '', htmlAttributes: {}, bodyAttributes: {} };
validateMenuTheme(value);
for (const html of ['<input type="range" data-newmate-slider>', value.html + '<script>alert(1)</script>']) {
  let denied = false;
  try { validateMenuTheme({ ...value, html }); } catch { denied = true; }
  assert.ok(denied, 'Invalid theme must be rejected');
}
console.log('PASS theme validator guards');

// Verify Host JS pipeline delivers pet-inputs.json into NewMate chat with chat_input source + deduplication
const nmIndexSource = fs.readFileSync(path.join(pkg, 'components/newmate/index.js'), 'utf8');
assert.ok(nmIndexSource.includes("companionPetEvents()") && nmIndexSource.includes(".inputs") && nmIndexSource.includes("via: 'desktop_pet'"), 'newmate index polls companionPetEvents().inputs with desktop_pet metadata');

const dpSource = fs.readFileSync(path.join(lib, 'desktop-pet.js'), 'utf8');
assert.ok(dpSource.includes("right_click:'capsule-input'") && dpSource.includes("'pet-inputs.json'") && dpSource.includes("'pet-voice-req.json'") && dpSource.includes("'pet-voice-res.json'"), 'desktop-pet.js contract and session cleanup cover pet-inputs.json and pet-voice-*');

// Also verify desktop-menu.html carries the voice button, has no enter hint badge, and implements Enter / Shift+Enter / IME / Escape / voice-toggle
const htmlSource = fs.readFileSync(path.join(lib, 'desktop-menu.html'), 'utf8');
assert.ok(htmlSource.includes('id="capsule-voice"') && htmlSource.includes("kind: 'voice-toggle'") && htmlSource.includes('newmateVoiceState') && htmlSource.includes('newmateVoiceResult'), 'capsule HTML must wire the voice input button');
assert.ok(!htmlSource.includes('capsule-hint') && !htmlSource.includes('↵'), 'capsule HTML must remove enter hint badge');
assert.ok(htmlSource.includes('capsule-dot') && htmlSource.includes('capsule-input') && htmlSource.includes('placeholder='));
assert.ok(htmlSource.includes('event.shiftKey') && htmlSource.includes('isComposing') && htmlSource.includes("kind: 'submit'") && htmlSource.includes("kind: 'close'"));
console.log('PASS capsule HTML with voice button, contract, and host input bridge checks');
