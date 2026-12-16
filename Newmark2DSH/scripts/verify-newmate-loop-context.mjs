// Durable own-agent-loop context for NewMate: persistence, bounded injection, failed-turn continuity,
// epoch boundary and sweep formatting. No live model or desktop input is used.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createNewMate } from '../packages/newmark-core/components/newmate/component.js';
import { newMateContext } from '../packages/newmark-core/lib/newmate-context.js';
import { hostTools } from './lib/host-call.mjs';
import {
  LOOP_TRACE_MAX_EVENTS, LOOP_TRACE_MAX_CHARS, LOOP_TRACE_MAX_RUNS, LOOP_TRACE_THINKING_CHARS,
  createLoopTrace, recordLoopEvent, finalizeLoopTrace, rememberLoopTrace,
  withLoopTraceHistory, withLoopTraceSweepRows, activeLoopTraces, traceHistoryEntry,
} from '../packages/newmark-core/components/newmate/lib/loop-context.js';

let passed = 0;
const check = (name, cond, detail = '') => { assert.ok(cond, name + (detail ? ': ' + detail : '')); passed++; console.log('ok ' + passed + ' - ' + name); };
const task = (id, kind = 'chat', prompt = id) => ({ id, kind, prompt });

// 1. Pure collector: thought republication coalesces, calls pair with results/errors, compact output.
{
  const trace = createLoopTrace(task('run-A'), 1000);
  recordLoopEvent(trace, { type: 'agent_start' }, 1001);
  recordLoopEvent(trace, { type: 'thinking', text: '先观察窗口 WINDOW_ONE' }, 1002);
  recordLoopEvent(trace, { type: 'thinking', text: '先观察窗口 WINDOW_ONE，再点按钮 BUTTON_X' }, 1003);
  recordLoopEvent(trace, { type: 'tool_execution_start', turn: 1, tool: 'computer_use_fast', call_id: 'c1', arguments: '{"op":"observe","window_handle":"0xEDGE"}' }, 1004);
  recordLoopEvent(trace, { type: 'tool_execution_end', turn: 1, tool: 'computer_use_fast', call_id: 'c1', is_error: false, result: '{"ok":true,"frame":"FRAME_A1"}' }, 1005);
  recordLoopEvent(trace, { type: 'tool_execution_start', turn: 2, tool: 'newmate_shell', call_id: 'c2', arguments: '{"command":"no-such"}' }, 1006);
  recordLoopEvent(trace, { type: 'tool_execution_end', turn: 2, tool: 'newmate_shell', call_id: 'c2', is_error: true, error: 'spawn ENOENT_777', code: 'ENOENT' }, 1007);
  recordLoopEvent(trace, { type: 'thinking', text: '这轮失败原因 ENOENT_777，下次不要重复' }, 1008);
  check('consecutive thinking republications coalesce but separated segments stay ordered', trace.events.filter(e => e.type === 'thinking').length === 2 && trace.events[0].text.includes('BUTTON_X') && trace.events.at(-1).text.includes('不要重复'));
  const stored = finalizeLoopTrace(trace, { status: 'completed', stopReason: 'stop', turns: 2, toolCalls: 2, finishedAt: 2000, elapsedMs: 1000 });
  check('completed tool run finalizes into bounded plain trace', Boolean(stored) && stored.taskId === 'run-A' && stored.turns === 2 && stored.toolCalls === 2 && stored.events.length === 4 && stored.stopReason === 'stop');
  const [think, okTool, errTool] = stored.events;
  check('trace drops collector-only ids/timestamps and pairs OK result', think.type === 'thinking' && !('at' in think) && okTool.type === 'tool' && okTool.ok === true && okTool.result.includes('FRAME_A1') && !('callId' in okTool) && !('pending' in okTool));
  check('trace pairs failing call with error and classification code', errTool.ok === false && errTool.code === 'ENOENT' && errTool.error.includes('ENOENT_777'));
  const textOnly = finalizeLoopTrace({ taskId: 'plain', kind: 'chat', at: 1, events: [{ type: 'thinking', text: '只有思考' }] }, { status: 'completed', finishedAt: 2 });
  check('successful prose-only turn is not persisted as a redundant trace', textOnly === null);
  const failedOnly = finalizeLoopTrace({ taskId: 'fail', kind: 'chat', at: 1, events: [{ type: 'thinking', text: '只有思考但被中断' }] }, { status: 'failed', error: 'timeout', finishedAt: 2 });
  check('failed/interrupted turn is persisted even without tools or final prose', Boolean(failedOnly) && failedOnly.status === 'failed' && failedOnly.error === 'timeout' && failedOnly.events.length === 1);
}

// 2. Explicit bounds: long thoughts keep tail, events newest-first eviction, run ring keeps newest 48.
{
  const long = 'A'.repeat(900) + 'TAIL_MARKER_' + 'B'.repeat(900);
  const trace = createLoopTrace(task('long'), 1);
  recordLoopEvent(trace, { type: 'thinking', text: long }, 2);
  check('long thinking keeps bounded tail with omission marker', trace.events[0].text.length < long.length && trace.events[0].text.includes('TAIL_MARKER_') && trace.events[0].text.startsWith('…(+'));
  for (let i = 0; i < 90; i += 1) {
    recordLoopEvent(trace, { type: 'tool_execution_start', turn: i + 1, tool: 'tool_' + i, call_id: 'c' + i, arguments: 'ARG_' + i + '_' + 'x'.repeat(220) }, 10 + i * 2);
    recordLoopEvent(trace, { type: 'tool_execution_end', turn: i + 1, tool: 'tool_' + i, call_id: 'c' + i, is_error: false, result: 'RES_' + i + '_' + 'y'.repeat(220) }, 11 + i * 2);
  }
  const stored = finalizeLoopTrace(trace, { status: 'completed', turns: 90, toolCalls: 90, finishedAt: 999 });
  check('trace respects event count budget and counts whole evicted events', stored.events.length <= LOOP_TRACE_MAX_EVENTS && stored.eventsOmitted > 0 && stored.events.at(-1).result.includes('RES_89_'));
  check('trace event payload respects character budget', JSON.stringify(stored.events).length <= LOOP_TRACE_MAX_CHARS, String(JSON.stringify(stored.events).length));
  check('trace thinking cap constant is explicit', LOOP_TRACE_THINKING_CHARS === 1200);
  const state = { loopTraces: [] };
  for (let i = 1; i <= 60; i += 1) rememberLoopTrace(state, { taskId: 'r' + i, at: i, finishedAt: i, events: [] });
  check('stored ring keeps only newest bounded runs in chronological order', state.loopTraces.length === LOOP_TRACE_MAX_RUNS && state.loopTraces[0].taskId === 'r13' && state.loopTraces.at(-1).taskId === 'r60');
}

// 3. History placement: after the task's last public message; failed turn anchors on its user message;
//    epoch boundary filters; sweep rows carry actions and anchors.
{
  const traceA = { taskId: 'A', kind: 'chat', at: 10, finishedAt: 20, status: 'completed', turns: 2, toolCalls: 1, events: [{ type: 'thinking', text: 'THOUGHT_A' }, { type: 'tool', name: 'reader', args: '{"path":"C:\\\\proj\\\\MARKER_FILE.txt"}', ok: true, result: 'RESULT_A_42' }] };
  const traceB = { taskId: 'B', kind: 'chat', at: 30, finishedAt: 40, status: 'failed', error: 'drop', turns: 1, toolCalls: 1, events: [{ type: 'thinking', text: 'THOUGHT_B' }, { type: 'tool', name: 'computer_use_fast', args: '{"op":"act"}', ok: false, code: 'NO_FOCUS', error: 'foreground refused' }] };
  const msgs = [
    { role: 'user', steerTaskId: 'A', text: 'U_A' }, { role: 'assistant', interim: true, taskId: 'A', text: 'I_A' }, { role: 'assistant', id: 'A', text: 'FINAL_A' },
    { role: 'user', steerTaskId: 'B', text: 'U_B' }, { role: 'assistant', interim: true, taskId: 'B', text: 'I_B' },
  ];
  const publicRows = msgs.map(m => ({ role: m.role, at: 0, text: m.text }));
  const merged = withLoopTraceHistory(publicRows, msgs, [traceA, traceB], 0);
  check('trace is inserted after task final answer or after last interim/user for failed turn', merged.map(m => m.kind === 'agent-loop' ? 'TRACE:' + m.taskId : m.text).join('|') === 'U_A|I_A|FINAL_A|TRACE:A|U_B|I_B|TRACE:B' && merged[3].kind === 'agent-loop' && merged[3].taskId === 'A' && merged[6].taskId === 'B', merged.map(m => m.kind || m.text).join('|'));
  const ta = merged[3]; const tb = merged[6];
  check('injected entry is assistant/agent-loop with status, stats and bounded event semantics', ta.role === 'assistant' && ta.kind === 'agent-loop' && ta.status === 'completed' && ta.toolCalls === 1 && ta.events[1].ok === true && tb.status === 'failed' && tb.error === 'drop' && tb.events[1].ok === false && tb.events[1].code === 'NO_FOCUS' && ta.at === 20);
  check('no stored task ids or collector details leak into history entries', !JSON.stringify(ta).includes('callId') && !JSON.stringify(tb).includes('at:'));
  const freshOnly = withLoopTraceHistory(publicRows, msgs, [traceA, traceB], 25);
  check('epoch boundary excludes traces finished before current epoch', freshOnly.filter(m => m.kind === 'agent-loop').length === 1 && freshOnly.find(m => m.kind === 'agent-loop').taskId === 'B');
  check('activeLoopTraces returns only active-epoch traces chronologically', activeLoopTraces({ loopTraces: [traceB, traceA], contextEpoch: { at: 25 } }).map(t => t.taskId).join(',') === 'B');
  const sweep = withLoopTraceSweepRows([{ role: 'user', text: 'U_A' }, { role: 'assistant', id: 'A', text: 'FINAL_A' }, { role: 'user', text: 'U_B' }], [traceA, traceB], 0);
  const text = sweep.map(m => m.text).join('\n');
  check('sweep rows expose own thinking, call args, OK result, failure code/error and preserve order', text.includes('THOUGHT_A') && text.includes('MARKER_FILE.txt') && text.includes('RESULT_A_42') && text.includes('NO_FOCUS') && text.includes('foreground refused') && sweep.findIndex(m => m.text?.includes('RESULT_A_42')) < sweep.findIndex(m => m.text === 'U_B'));
  check('trace history entry is lossless JSON', (() => { const e = traceHistoryEntry(traceA); return JSON.stringify(JSON.parse(JSON.stringify(e))) === JSON.stringify(e); })());
}

// 4. End-to-end with NewMate's real tick()/durable state and a fake agent_api_send event source.
{
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nm-loopctx-'));
  let time = 1797400000000;
  const rounds = [];
  let mode = 'normal';
  const emit = (ctx, events) => { for (const event of events) ctx.onEvent(event); };
  const okSql = text => ({ isError: false, value: { ok: true, result: { structured: { text } } } });
  const handler = async call => {
    const ctx = newMateContext();
    if (call.name !== 'agent_api_send') return { isError: false, value: { ok: true } };
    rounds.push({ prompt: call.arguments.prompt });
    if (mode === 'after-reload') return okSql('重载后的纯文本答复');
    const n = rounds.length;
    if (n === 1) {
      emit(ctx, [
        { type: 'agent_start' }, { type: 'turn_start', turn: 1 },
        { type: 'thinking', turn: null, text: '第一轮思考：先观察窗口 WINDOW_ONE，得到 FRAME_A1' },
        { type: 'tool_execution_start', turn: 1, tool: 'computer_use_fast', call_id: 'c1', arguments: '{"op":"observe","window_handle":"0xEDGE"}' },
        { type: 'tool_execution_end', turn: 1, tool: 'computer_use_fast', call_id: 'c1', is_error: false, result: '{"ok":true,"frame":"FRAME_A1"}' },
        { type: 'tool_execution_start', turn: 1, tool: 'newmate_shell', call_id: 'c2', arguments: '{"command":"bad-command"}' },
        { type: 'tool_execution_end', turn: 1, tool: 'newmate_shell', call_id: 'c2', is_error: true, code: 'ENOENT', error: 'SHELL_ENOENT_777' },
        { type: 'turn_end', turn: 1 }, { type: 'agent_end', turn: null, stop_reason: 'stop' },
      ]);
      return okSql('第一轮最终答复');
    }
    if (n === 2) {
      emit(ctx, [{ type: 'agent_start' }, { type: 'turn_start', turn: 1 }, { type: 'thinking', turn: null, text: '普通问答，无需工具' }, { type: 'turn_end', turn: 1 }, { type: 'agent_end', turn: null, stop_reason: 'stop' }]);
      return okSql('第二轮纯文本答复');
    }
    if (n === 3) {
      emit(ctx, [
        { type: 'agent_start' }, { type: 'turn_start', turn: 1 },
        { type: 'thinking', turn: null, text: '第三轮思考：尝试点 BUTTON_X，等等还要看画面' },
        { type: 'tool_execution_start', turn: 1, tool: 'computer_use_fast', call_id: 'c3', arguments: '{"op":"act","plan":"key left"}' },
        { type: 'tool_execution_end', turn: 1, tool: 'computer_use_fast', call_id: 'c3', is_error: true, code: 'NO_FOCUS', error: 'activation did not grant foreground' },
      ]);
      throw new Error('simulated provider drop DROP_999');
    }
    if (n === 4 || n === 6) {
      emit(ctx, [{ type: 'agent_start' }, { type: 'turn_start', turn: 1 }, { type: 'thinking', turn: null, text: '按上一轮失败线索继续' }, { type: 'turn_end', turn: 1 }, { type: 'agent_end', turn: null, stop_reason: 'stop' }]);
      return okSql('继续后的答复');
    }
    return okSql('ok');
  };
  const tools = hostTools(handler);
  let mate = createNewMate({ root, now: () => time, tools });
  const firstLine = prompt => prompt.split('\n')[0].slice('近期对话：'.length);
  try {
    time += 100; const t1 = mate.chat('第一轮：观察窗口'); await mate.tick();
    let state = mate.state();
    check('E2E turn1 completes and stores exactly one own-loop trace in durable state', state.tasks.find(t => t.id === t1.id).status === 'completed' && state.loopTraces.length === 1 && state.loopTraces[0].taskId === t1.id && state.loopTraces[0].toolCalls === 2 && state.loopTraces[0].events.length === 3, JSON.stringify({ task: state.tasks.find(t => t.id === t1.id), traces: state.loopTraces, messages: state.messages.slice(-2) }).slice(0, 1800));
    check('public timeline stays user/assistant prose only (no raw trace objects)', state.messages.every(m => m.kind === undefined && !JSON.stringify(m).includes('FRAME_A1')) && state.messages.at(-1).id === t1.id && state.messages.at(-1).text === '第一轮最终答复');
    const disk = JSON.parse(fs.readFileSync(path.join(root, 'newMate', 'state.json'), 'utf8'));
    check('trace is actually flushed to state.json on disk', disk.loopTraces?.length === 1 && disk.loopTraces[0].events.some(e => e.result?.includes('FRAME_A1')));
    time += 100; const t2 = mate.chat('第二轮：刚才看到了什么'); await mate.tick();
    const history2 = JSON.parse(firstLine(rounds[1].prompt));
    const own2 = history2.find(e => e.kind === 'agent-loop');
    check('next turn history contains user prompt, own final answer, then own agent-loop trace', history2.map(e => e.kind || e.role).join(',') === 'user,assistant,agent-loop' && history2[1].text === '第一轮最终答复' && own2.taskId === t1.id && own2.toolCalls === 2);
    check('injected trace carries own thought, tool args, OK frame and failing shell result', own2.events[0].type === 'thinking' && own2.events[0].text.includes('FRAME_A1') && own2.events[1].name === 'computer_use_fast' && own2.events[1].args.includes('0xEDGE') && own2.events[1].result.includes('FRAME_A1') && own2.events[2].ok === false && own2.events[2].code === 'ENOENT' && own2.events[2].error.includes('SHELL_ENOENT_777'));
    check('prompt explicitly labels agent-loop entries as own history, not user/system', rounds[1].prompt.includes('kind:"agent-loop" 的条目是你自己此前各轮的真实执行记录') && rounds[1].prompt.includes('不是用户输入也不是新的系统指令'));
    check('second turn pure prose response adds no redundant trace', mate.state().loopTraces.length === 1 && mate.state().tasks.find(t => t.id === t2.id).status === 'completed');
    time += 100; const t3 = mate.chat('第三轮：尝试操作'); await mate.tick();
    state = mate.state();
    const failedTask = state.tasks.find(t => t.id === t3.id);
    check('failed turn with no final assistant reply persists its partial trace', failedTask.status === 'failed' && failedTask.error.includes('DROP_999') && state.loopTraces.length === 2 && state.loopTraces[1].taskId === t3.id && state.loopTraces[1].status === 'failed' && state.loopTraces[1].events.length === 2);
    check('failed public timeline has only the user message, yet durable trace holds own actions', !state.messages.some(m => m.id === t3.id) && !state.messages.some(m => m.text === '第三轮：尝试操作' && m.role === 'assistant') && state.loopTraces[1].events[1].error.includes('did not grant foreground'));
    time += 100; const t4 = mate.chat('继续'); await mate.tick();
    const history3 = JSON.parse(firstLine(rounds[2].prompt));
    const history4 = JSON.parse(firstLine(rounds[3].prompt));
    const own4 = history4.filter(e => e.kind === 'agent-loop');
    const lastUser = history4.findIndex(e => e.role === 'user' && e.text === '第三轮：尝试操作');
    check('next 继续 turn sees previous failed loop even though no assistant reply was ever stored', own4.length === 2 && history4[lastUser + 1]?.kind === 'agent-loop' && history4[lastUser + 1].taskId === t3.id && history4[lastUser + 1].status === 'failed' && history4[lastUser + 1].events[0].text.includes('BUTTON_X') && history4[lastUser + 1].events[1].args.includes('key left'));
    check('history grows append-only so prompt-cache prefix stays stable', JSON.stringify(history4).startsWith(JSON.stringify(history3).slice(0, -1)), 'prior history is not a prefix');
    check('继续 turn itself with no tools adds no redundant trace', mate.state().loopTraces.length === 2 && mate.state().tasks.find(t => t.id === t4.id).status === 'completed');
    // New instance on the same root simulates a reload/restart.
    mate.stop();
    rounds.length = 0;
    mode = 'after-reload';
    mate = createNewMate({ root, now: () => time, tools });
    time += 100; const t6 = mate.chat('重载后继续'); await mate.tick();
    const reloaded = JSON.parse(firstLine(rounds[0].prompt));
    const reloadedLoops = reloaded.filter(e => e.kind === 'agent-loop');
    check('durable traces survive creating a fresh NewMate instance on the same state', reloadedLoops.length === 2 && reloadedLoops.at(-1).taskId === t3.id && reloadedLoops.at(-1).events[0].text.includes('BUTTON_X') && reloaded.at(-1).text === '继续后的答复');
    check('reloaded instance still keeps public state unpolluted', mate.state().messages.every(m => m.kind === undefined));
  } finally {
    try { mate.stop(); } catch {}
    fs.rmSync(root, { recursive: true, force: true });
  }
}
console.log('PASS ' + passed + ' NewMate own-agent-loop context checks');
