/**
 * `newmate_shell` — the FALLBACK shell, and the ladder it runs on.
 *
 * Three things are measured here, each by a real process where the check is about behaviour:
 *
 *   1. THE LADDER. Windows tries PowerShell 7 first, then Windows PowerShell 5.1, then cmd.exe;
 *      Unix-like hosts try bash then sh. A `NEWMATE_SHELL` override is tried first and does not
 *      remove the ladder, so a wrong override degrades into a working shell instead of none.
 *   2. THE FALLBACK RULE. `newMateRunTools` offers `newmate_shell` only when the run's reach
 *      carries no host shell tool, never on an autonomous check, and the definition refuses
 *      again at call time when the run context says a host shell was offered.
 *   3. THE BEHAVIOUR. A real command runs, a non-zero exit status is a RESULT, a timeout and an
 *      abort come back as their own answers, the working directory is honoured, and both streams
 *      are bounded.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  shellChain, runShell, shellDefinition, NEWMATE_SHELL_TOOL, HOST_SHELL_TOOLS,
  SHELL_MAX_STREAM_CHARS, SHELL_TIMEOUT_DEFAULT_MS, SHELL_TIMEOUT_MAX_MS,
} from '../packages/newmark-core/components/newmate/lib/shell.js';
import { newMateRunTools, NEWMATE_RUN_TOOLS, NEWMATE_REQUEST_TOOLS } from '../packages/newmark-core/components/newmate/component.js';
import { withNewMateContext } from '../packages/newmark-core/lib/newmate-context.js';

let passed = 0;
const check = (label, value) => { assert.ok(value, label); passed += 1; console.log(`ok ${passed} - ${label}`); };
const refusal = async (label, run, code) => {
  const value = await run();
  assert.equal(value.ok, false, label + ': expected a refusal');
  assert.equal(value.code, code, label + ': code was ' + value.code);
  passed += 1; console.log(`ok ${passed} - ${label}`);
};

const isWindows = process.platform === 'win32';
const workRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'newmate-shell-'));
const tool = shellDefinition({ base: () => workRoot });
const echo = 'echo hello-from-newmate-shell';
const exitThree = 'exit 3';
const whereAmI = isWindows ? '(Get-Location).Path' : 'pwd';
const sleepFor = isWindows ? 'Start-Sleep -Seconds 5' : 'sleep 5';
const longOutput = isWindows ? "'a' * 20000" : 'yes a | head -c 20000';

/* ---- 1. the ladder ------------------------------------------------------- */

const windows = shellChain({ platform: 'win32', env: { ComSpec: 'C:\\Windows\\System32\\cmd.exe' } });
check('Windows tries PowerShell 7, then Windows PowerShell 5.1, then cmd.exe',
  windows.map((entry) => entry.id).join(',') === 'pwsh,powershell,cmd'
    && windows[0].label === 'PowerShell 7' && windows[1].label === 'Windows PowerShell 5.1'
    && windows[0].args.includes('-Command') && windows[2].args.includes('/c'));
check('Unix-like hosts try bash, then sh',
  shellChain({ platform: 'linux' }).map((entry) => entry.id).join(',') === 'bash,sh'
    && shellChain({ platform: 'darwin' }).map((entry) => entry.id).join(',') === 'bash,sh');
const overridden = shellChain({ platform: 'linux', env: { NEWMATE_SHELL: '/opt/my shell/bash' } });
check('NEWMATE_SHELL is tried first and does not remove the ladder',
  overridden[0].id === 'override' && overridden[0].file === '/opt/my shell/bash'
    && overridden.slice(1).map((entry) => entry.id).join(',') === 'bash,sh');

/* ---- 2. the fallback rule ------------------------------------------------ */

check('the fallback name is part of the run group and of the request-only group',
  NEWMATE_RUN_TOOLS.includes(NEWMATE_SHELL_TOOL) && NEWMATE_REQUEST_TOOLS.includes(NEWMATE_SHELL_TOOL));
check('a run with no host shell is offered the fallback',
  newMateRunTools({ general: ['read', 'write'] }).includes(NEWMATE_SHELL_TOOL));
check('a host that offers pwsh suppresses the fallback',
  !newMateRunTools({ general: ['read', 'pwsh'] }).includes(NEWMATE_SHELL_TOOL));
check('a host that offers bash or shell suppresses the fallback too',
  !newMateRunTools({ general: ['bash'] }).includes(NEWMATE_SHELL_TOOL)
    && !newMateRunTools({ general: ['shell'] }).includes(NEWMATE_SHELL_TOOL));
check('an autonomous check never gets the fallback, even with no host shell',
  !newMateRunTools({ automatic: true, general: [] }).includes(NEWMATE_SHELL_TOOL));
check('the host shell names the fallback defers to are the ones the catalog checks',
  HOST_SHELL_TOOLS.includes('pwsh') && HOST_SHELL_TOOLS.includes('bash') && HOST_SHELL_TOOLS.includes('shell'));
await refusal('outside a NewMate run the tool refuses by name',
  () => tool.execute({ command: echo, description: 'x' }), 'shell_outside_newmate');
await refusal('a run that had a host shell cannot use the fallback',
  () => withNewMateContext({ hostShell: 'pwsh' }, () => tool.execute({ command: echo, description: 'x' })),
  'host_shell_available');

/* ---- 3. behaviour, by real execution ------------------------------------ */

const ran = await withNewMateContext({ hostShell: '' }, () => tool.execute({ command: echo, description: 'echo one line' }));
check('a real command runs and its stdout names the shell that ran it',
  ran.ok === true && ran.stdout.includes('hello-from-newmate-shell') && ran.exitCode === 0
    && typeof ran.shell === 'string' && ran.tried[0] === ran.shell && ran.cwd === workRoot);
const failed = await withNewMateContext({ hostShell: '' }, () => tool.execute({ command: exitThree, description: 'exit non-zero' }));
check('a non-zero exit status is a result, not a failure and not a ladder step',
  failed.ok === true && failed.exitCode === 3 && failed.tried.length === 1);
const nested = path.join(workRoot, 'nested');
fs.mkdirSync(nested);
const located = await withNewMateContext({ hostShell: '' },
  () => tool.execute({ command: whereAmI, description: 'print cwd', workdir: 'nested' }));
check('a relative workdir resolves against the NewMate workspace',
  located.ok === true && located.cwd === nested && located.stdout.trim().endsWith('nested'));
await refusal('a missing workdir is refused before anything is spawned',
  () => withNewMateContext({ hostShell: '' }, () => tool.execute({ command: echo, description: 'x', workdir: 'nope' })),
  'shell_workdir_missing');
const slow = await withNewMateContext({ hostShell: '' },
  () => tool.execute({ command: sleepFor, description: 'sleep', timeoutMs: 400 }));
check('a timed-out command keeps its own answer instead of looking like a crash',
  slow.ok === true && slow.timedOut === true && slow.durationMs < 5000);
const controller = new AbortController();
const abortedRun = withNewMateContext({ hostShell: '' },
  () => tool.execute({ command: sleepFor, description: 'sleep', timeoutMs: 15000 }, { signal: controller.signal }));
setTimeout(() => controller.abort(), 150);
const aborted = await abortedRun;
check('an aborted turn reports the abort rather than a shell failure',
  aborted.ok === false && aborted.code === 'shell_aborted');
const flood = await withNewMateContext({ hostShell: '' }, () => tool.execute({ command: longOutput, description: 'flood stdout' }));
check('stdout is bounded and says it was truncated',
  flood.ok === true && flood.stdoutTruncated === true && flood.stdout.length <= SHELL_MAX_STREAM_CHARS);
// The retreat itself, measured: a candidate that cannot be started at all (the execution-alias
// ENOENT this repo already met on Windows) must advance to the next rung, not end the call.
const advanced = await runShell('echo hello-from-newmate-shell', {
  env: { ...process.env, NEWMATE_SHELL: isWindows ? 'Z:\\definitely\\not\\here.exe' : '/definitely/not/here' },
});
check('a candidate that cannot be started advances the ladder to a working shell',
  advanced.ok === true && advanced.tried[0] === 'override' && advanced.shell !== 'override'
    && advanced.tried.length >= 2 && String(advanced.stdout.text).includes('hello-from-newmate-shell'));
await refusal('an empty command is refused at the tool boundary',
  () => withNewMateContext({ hostShell: '' }, () => tool.execute({ command: '   ', description: 'x' })),
  'shell_invalid_command');
check('the bounds the tool advertises are the ones it enforces',
  SHELL_TIMEOUT_DEFAULT_MS === 60000 && SHELL_TIMEOUT_MAX_MS === 300000 && SHELL_MAX_STREAM_CHARS === 12000);

console.log(`PASS ${passed} newmate_shell fallback checks`);