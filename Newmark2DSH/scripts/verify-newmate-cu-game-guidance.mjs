// Regression for the 2048 incident (2026-12-16): NewMate must keep direct control of
// visible key-driven GUIs instead of replacing ComputerUse with scripts or a nested task planner.
import assert from 'node:assert/strict';
import { NEWMATE_PERSONA } from '../packages/newmark-core/components/newmate/lib/persona.js';
import { FAST_GRAMMAR, matchFastShortcut, parseFastPlan } from '../packages/newmark-core/components/computeruse/lib/fast-cu.js';
import { normalizeSendKeysKey, previewKeyScript, isExtendedVirtualKeyCode, keyNameToVirtualCode } from '../packages/newmark-core/components/computeruse/lib/win32.js';

let passed = 0;
const check = (name, cond, detail = '') => { assert.ok(cond, name + (detail ? ': ' + detail : '')); passed++; console.log('ok ' + passed + ' - ' + name); };
const includesAll = (text, parts) => parts.every((part) => text.includes(part));

check('persona requires direct top-level observe(vision:true)+act key loop for visible games/canvases',
  includesAll(NEWMATE_PERSONA, ['op:"observe"', 'vision:true', 'window_handle', 'op:"act"', '"key down"', '"key left"', '自动前后截图', '直接投递键鼠']));
check('persona confines op:task to short form/dialog goals and stops advertising it for visual step-by-step decisions',
  !NEWMATE_PERSONA.includes('需要边推理边执行的动态界面可用 op:"task"')
  && includesAll(NEWMATE_PERSONA, ['目标单一且步骤很短的填表/对话框', '不要把它当作需要看图决策的游戏循环']));
check('persona explicitly forbids shell/script/DevTools/synthetic keys/second browser as CU substitutes',
  includesAll(NEWMATE_PERSONA, ['严禁', '宿主 shell', 'DevTools/CDP', '远程调试端口', 'pyautogui/SendKeys', '另起浏览器实例', '不得这样做', '只有本轮没有任何可用 CU 能力']));
check('persona tells NewMate to report partial progress instead of silently swapping approach',
  includesAll(NEWMATE_PERSONA, ['无法在合理时间内完成长局时如实报告已完成的进展', '不擅自换方案']));
check('DSL documents key press-and-release with arrows and modifiers',
  includesAll(FAST_GRAMMAR, ['key CHORD is one press-and-release', 'key down', 'key up', 'key left', 'key right', 'key ctrl+s']));
const plan = parseFastPlan('key ArrowDown\nkey arrow_left\nkey up\nkey right\ndone');
check('four arrow spellings parse into press-and-release key steps', JSON.stringify(plan.map((s) => s.op === 'key' ? s.chord : s.op)) === JSON.stringify(['down', 'left', 'up', 'right', 'done']));
check('arrow chords normalize to SendKeys tokens and are marked extended native keys', ['down', 'up', 'left', 'right'].every((k) => normalizeSendKeysKey(k) === '{' + k.toUpperCase() + '}' && isExtendedVirtualKeyCode(keyNameToVirtualCode(k))));
check('live-verified arrow route uses native extended-key delivery, not legacy SendKeys', ['left', 'right', 'up', 'down'].every((k) => { const s = previewKeyScript(k).script; return s.includes('SendVirtualKeys(') && s.includes('key_delivery="virtual-keys-extended"') && !s.includes('[System.Windows.Forms.SendKeys]'); }));
check('single-key task shortcut accepts Chinese arrow names', matchFastShortcut('按下 向下键')?.chord === 'down');
console.log('PASS ' + passed + ' NewMate CU game-guidance checks');
