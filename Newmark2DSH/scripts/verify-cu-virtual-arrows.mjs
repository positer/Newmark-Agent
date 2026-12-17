// Regression for hidden/non-hidden virtual arrow delivery and model-facing tool hints.
// Live evidence (hidden isolated Edge 2048 and visible background app use) lives in the goal archive.
import assert from 'node:assert/strict';
import fs from 'node:fs';
const lib='Newmark2DSH/packages/newmark-core/components/computeruse/lib/';
const fast=fs.readFileSync(lib+'fast-cu.js','utf8');
const win=fs.readFileSync(lib+'win32.js','utf8');
const hidden=fs.readFileSync(lib+'hidden-agent.js','utf8');
const { previewVirtualKeyScript }=await import('../packages/newmark-core/components/computeruse/lib/win32.js');
let passed=0; const check=(name,ok,detail='')=>{assert.ok(ok,name+(detail?': '+detail:''));passed++;console.log('ok '+passed+' - '+name);};
// 1. Native non-hidden posted route: scan + extended bit and Chromium render-widget target.
check('native KeyMessageLParam includes extended bit 24 for extended keys',win.includes('IsExtendedVirtualKey(virtualKey) ? (1u << 24) : 0u')&&win.includes('static bool IsExtendedVirtualKey(uint virtualKey)'));
check('native helper locates Chromium render widget but preserves non-Chromium target',win.includes('FindKeyboardChild(IntPtr root)')&&win.includes('Chrome_RenderWidgetHostHWND')&&win.includes('return found != IntPtr.Zero ? found : root;'));
for(const key of ['up','down','left','right']){
 const code={up:38,down:40,left:37,right:39}[key];
 const built=previewVirtualKeyScript({handle:'0x1234',process_id:1},key,'0x1234');
 check('virtual '+key+' routes target and delivers state-aware chord via native scan/extended lParam',!built.error&&built.script.includes('[NewmarkCuNative]::FindKeyboardChild($target)')&&built.script.includes('[NewmarkCuNative]::SendKeyChord($target, [int[]]@('+code+'))')&&built.script.includes('key_delivery="synchronous-window-messages-with-key-state"')&&win.includes('(1u << 24)'));
}
// 2. Hidden desktop agent: same native semantics, target child, diagnostics.
check('hidden agent C# maps scan codes and extended flags',hidden.includes('MapVirtualKeyW(vk, 0)')&&hidden.includes('IsExtendedVirtualKey(int virtualKey)')&&hidden.includes('public static long KeyMessageLParam(int virtualKey, bool keyUp)'));
check('hidden agent finds Chromium render child for keyboard only',hidden.includes('FindKeyboardTarget(IntPtr parent)')&&hidden.includes('Chrome_RenderWidgetHostHWND')&&hidden.includes('$target = [NmAgentWindow]::FindKeyboardTarget($root)'));
const keyRegion=hidden.slice(hidden.indexOf("if ($op -eq 'key')"),hidden.indexOf("if ($op -eq 'scroll')",hidden.indexOf("if ($op -eq 'key')")));
check('hidden key op uses state-aware synchronous SendKeyChord, not zero-lParam posts', keyRegion.includes('[NmAgentWindow]::SendKeyChord($target, [int[]]$sequence)') && !keyRegion.includes('WM_KEYDOWN, [IntPtr][long]$code') && !keyRegion.includes('[IntPtr]::Zero'));
check('hidden key receipt reports target class, routing, extended bit and queued pair',keyRegion.includes('target_handle = ')+keyRegion.includes('target_class = ')+keyRegion.includes('routed_to_keyboard_child = ')+keyRegion.includes('extended = ')+keyRegion.includes('text = ')+keyRegion.includes('keyboard_events = ')+hidden.includes('SetKeyboardState(state)')&&hidden.includes("SendMessageW(target, 0x0102")&&hidden.includes('AttachThreadInput(own, targetThread, false)'));
check('hidden route propagates key diagnostics and refuses unconfirmed pair',win.includes('key_target_class: pressed.value.target_class')&&win.includes('key_routed_to_render_widget: pressed.value.routed_to_keyboard_child === true')&&win.includes("hidden_key_unconfirmed"));
// 3. Model-facing hints: choose the right route and keep reading pixels for games.
for(const needle of ['ADAPTIVE IMAGES (\`hybrid:true\`)','fewer than 6 distinct usable controls','Explicit vision:true for color/canvas/game pixels','Input receipts are never dropped by hybrid','VIRTUAL DESKTOP QUICKSTART','arrow keys \`key up\`, \`key down\`, \`key left\`, \`key right\` are supported in virtual mode','Chromium/Edge game canvases','never mix occupancy with virtual']) check('fast-cu schema/description teaches '+needle.slice(0,55),fast.includes(needle));
check('hybrid property explicitly documents default false, override, perception and stale frame',fast.includes('Default false. Set true on observe/use/act/apply')&&fast.includes('perception{reason,actionable_count,include_image}')&&fast.includes('observe_after:true')&&fast.includes('stale geometry'));
for(const needle of ['full text keyboard','printable US punctuation','exclamation','question','Ctrl/Shift/Alt chords','sets actual modifier state and inserts printable text','F1-F16','type TEXT']) check('schema explains complete virtual keyboard '+needle,fast.includes(needle));
console.log('PASS '+passed+' virtual arrow and tool hint checks');