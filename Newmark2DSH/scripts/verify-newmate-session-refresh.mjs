import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createNewMate, UNIFIED_THREAD_ID } from '../packages/newmark-core/components/newmate/component.js';
import {
  MEMORY_SWEEP_TOOLS,
  MEMORY_SWEEP_OUTPUT_SCHEMA,
  activeEpochMessages,
  contextHistorySize,
  formatSweepTranscript,
  buildMemorySweepPrompt,
} from '../packages/newmark-core/components/newmate/lib/memory-sweep.js';
import { createShortMemory } from '../packages/newmark-core/components/memorylab/lib/short-memory.js';
import { coreMemoryDefinition } from '../packages/newmark-core/components/newmate/lib/core-memory.js';
import { createMemoryLab } from '../packages/newmark-core/components/memorylab/component.js';
import { runAgentLoop } from '../packages/newmark-core/components/agent-api/lib/loop.js';
import { newMateContext } from '../packages/newmark-core/lib/newmate-context.js';
import { hostTools } from './lib/host-call.mjs';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'newmate-sweep-refresh-'));
let time = Date.parse('2026-10-12T04:00:00Z');
let checks = 0;
const check = (name, ok, detail) => {
  assert.ok(ok, name + (detail ? ' :: ' + detail : ''));
  console.log(`ok ${++checks} - ${name}`);
};

// 1. Pure memory-sweep helper invariants
check(
  'memory sweep tool list covers all three tiers without deletion or side-effect tools',
  MEMORY_SWEEP_TOOLS.includes('shortMemory_add') &&
    MEMORY_SWEEP_TOOLS.includes('newmate_core_memory') &&
    MEMORY_SWEEP_TOOLS.includes('memory_lab_update') &&
    MEMORY_SWEEP_TOOLS.includes('memory_lab_reindex') &&
    !MEMORY_SWEEP_TOOLS.some((name) => /delete|computer_use|newmate_task/.test(name)),
);

{
  const state = {
    contextEpoch: { id: 2, at: 1000 },
    messages: [
      { id: 'm1', role: 'user', text: '旧时代消息', at: 500 },
      { id: 'm2', role: 'assistant', text: '旧时代回复', at: 999 },
      { id: 'm3', role: 'user', text: '新时代消息', at: 1000 },
      { id: 'm4', role: 'assistant', text: 'y'.repeat(48000) , at: 1200 },
    ],
  };
  const epochMsgs = activeEpochMessages(state);
  check('activeEpochMessages retains only messages at/after current contextEpoch', epochMsgs.length === 2 && epochMsgs[0].id === 'm3');
  const b = contextHistorySize(state);
  check('timeline character counts remain available for display', b.messages === 2 && b.chars === 48005);
}

{
  const transcript = formatSweepTranscript([
    { role: 'user', text: '第一条需要扫掠' },
    { role: 'assistant', text: '第一条回答' },
  ]);
  const prompt = buildMemorySweepPrompt({ transcript, reason: 'manual_refresh', source: 'user', localTime: '2026-10-12 12:00:00 +08:00' });
  check('sweep prompt instructs 3-tier memory sweep in chronological order', transcript.includes('[用户] 第一条需要扫掠') && prompt.includes('shortMemory_add') && prompt.includes('newmate_core_memory') && prompt.includes('memory_lab_'));
}

// 2. Manual refreshContext & near-limit auto-refresh across 3 memory tiers
{
  const liveRoot = path.join(root, 'live');
  fs.mkdirSync(liveRoot, { recursive: true });
  const lab = createMemoryLab({ root: liveRoot });
  const short = createShortMemory(liveRoot, () => time);
  let mateRef = null;
  const coreDef = coreMemoryDefinition({ services: { core: () => mateRef.coreMemory } });
  const calls = [];

  let beforeIdle, afterIdle;
  const mate = createNewMate({
    root: liveRoot,
    now: () => time,
    agents: () => null,
    onNotify: async () => {},
    trustedWorkspaceRoots: async () => [liveRoot],
    tools: hostTools(async (call) => {
      calls.push(call);
      const native = newMateContext();
      if (call.arguments?.output_schema?.properties?.shortUpdated) {
        await short.add({ content: '扫掠沉淀临时焦点：完成统一上下文重构' });
        await coreDef.execute({ action: 'write', section: 'preference', content: '核心行为准则：按时间连续回答并保留长期偏好' });
        await lab.tools().find((t) => t.name === 'memory_lab_update').execute({
          name: '统一历史档案',
          content: '用户取消分类历史并改用刷新按钮与全量三层扫掠。',
          tags: ['#架构'],
          reason: 'memory sweep test',
        });
        return {
          isError: false,
          value: {
            ok: true,
            result: {
              structured: {
                shortUpdated: true,
                coreUpdated: true,
                ragUpdated: true,
                summary: '三层记忆已完成扫掠更新并注入新上下文。',
              },
            },
          },
        };
      }
      if (call.name === 'agent_api_send' && call.arguments.prompt.includes('下一段新上文')) {
        afterIdle = {prefix:native.prefix,delta:native.pollMemory()?.content[0].text};
      } else if (call.name === 'agent_api_send' && call.arguments.prompt.includes('消息 #19')) {
        beforeIdle = native.prefix;
      }
      if (call.arguments?.prompt?.includes('消息 #19')) native.onContextBudget({ tokens: 80100, thresholdTokens: 80000, windowTokens: 100000 });
      // Also verify mid-loop onContextNearLimit hook if triggered during runAgentLoop
      if (call.arguments?.prompt?.includes('触发单轮上限')) {
        const events = [];
        let loopTurn = 0;
        const loopRes = await runAgentLoop(
          [{ role: 'user', content: [{ type: 'text', text: '触发多轮上限扫掠' }] }],
          {
            state: {
              model: { provider: 'mock', model: 'm' },
              tools: [{ name: 'big_read', execute: async () => ({ content: [{ type: 'text', text: 'X'.repeat(260) }] }) }],
            },
            maxSteps: 4,
            contextNearLimitChars: 120,
            onContextNearLimit: native.onContextNearLimit,
            onEvent: (ev) => events.push(ev),
            streamFn: async function* () {
              loopTurn += 1;
              if (loopTurn === 1) {
                yield { type: 'done', message: { role: 'assistant', content: [{ type: 'tool-call', id: 'tc-1', name: 'big_read', arguments: {} }], stopReason: 'tool-calls' } };
              } else {
                yield { type: 'done', message: { role: 'assistant', content: [{ type: 'text', text: '基于刷新后上下文作答' }], stopReason: 'stop' } };
              }
            },
          },
          call.signal,
        );
        return {
          isError: false,
          value: {
            ok: true,
            result: {
              output: loopRes.messages.at(-1).content[0].text,
              events,
            },
          },
        };
      }
      return {
        isError: false,
        value: { ok: true, result: { output: '收到：' + (native?.prefix?.includes('统一时间线') ? 'unified' : 'ok') } },
      };
    }),
  });
  mateRef = mate;

  // The final foreground model turn reports usage greater than 80%.
  const preAt = time;
  const turnsToReachBudget = 20;
  for (let i = 0; i < turnsToReachBudget; i += 1) {
    mate.chat('消息 #' + i);
    await mate.tick();
    time += 1000;
  }
  const callsBeforeAuto = calls.length;
  time += 60 * 1000;
  await mate.tick(); // idle -> maybeAutoRefreshContext() triggers automatic memory sweep!
  const afterAuto = mate.state();
  check(
    'crossing 80% of the model window triggers automatic 3-tier memory sweep on idle tick',
    calls.length === callsBeforeAuto + 1 &&
      afterAuto.contextEpoch.id >= 2 &&
      afterAuto.contextEpoch.reason === 'context_near_limit' &&
      afterAuto.messages.length >= turnsToReachBudget * 2 &&
      afterAuto.messages.every((m) => m.threadId === UNIFIED_THREAD_ID),
  );
  const smLen = mate.memoryContext().shortMemory.length;
  const cmHas = JSON.stringify(mate.coreMemory.snapshot()).includes('按时间连续回答');
  const mlRes = await lab.tools().find((t) => t.name === 'memory_lab_query').execute({ query: '统一历史档案' });
  check(
    '3-tier memory sweep writes persist to shortMemory, coreMemory, and MemoryLab',
    smLen >= 1 && cmHas && (mlRes.matches?.length || 0) >= 1,
    JSON.stringify({ smLen, cmHas, cmSnap: mate.coreMemory.snapshot(), mlMatches: mlRes.matches?.length }),
  );

  // Trigger manual refresh after another chat turn
  mate.chat('下一段新上文');
  await mate.tick();
  check('idle sweep preserves the last foreground prefix with a three-tier patch',
    !!beforeIdle && afterIdle?.prefix===beforeIdle && afterIdle.delta?.includes('扫掠沉淀临时焦点')
      && afterIdle.delta.includes('核心行为准则') && afterIdle.delta.includes('tagDirectory'));
  const manual = await mate.refreshContext({ reason: 'manual_refresh', source: 'user' });
  check(
    'manual refresh advances epoch, preserves all history chronologically, and updates startupChecks',
    manual.ok === true &&
      manual.epoch.reason === 'manual_refresh' &&
      manual.epoch.source === 'user' &&
      Array.isArray(manual.startupChecks?.checks) &&
      mate.state().messages[0].at >= preAt &&
      mate.state().contextEpochs.length >= 2,
  );

  // Trigger mid-loop onContextNearLimit hook inside a chat run
  const epochsBeforeLoop = mate.state().contextEpochs.length;
  mate.chat('请触发单轮上限');
  await mate.tick();
  check(
    'approaching limit inside runAgentLoop invokes onContextNearLimit and advances context epoch mid-run',
    mate.state().contextEpochs.length === epochsBeforeLoop + 1 &&
      mate.state().contextEpoch.reason === 'loop_context_near_limit' &&
      mate.state().messages.at(-1).text === '基于刷新后上下文作答',
  );

  // A slow sweep must not delay the current turn or replace the original prefix.
  for (const cancel of [false, true]) {
    const dir = path.join(root, 'parallel-' + cancel);
    const release = Promise.withResolvers(), started = Promise.withResolvers();
    const store = createShortMemory(dir, () => time);
    let sweeps = 0, foreground = false, sweepSignal;
    const fixture = createNewMate({
      root: dir, now: () => time, agents: () => null, onNotify: async () => {},
      tools: hostTools(async call => {
        const ctx = newMateContext();
        if (ctx.sweeping) {
          sweeps++;
          sweepSignal = call.signal;
          await release.promise;
          call.signal.throwIfAborted();
          await store.add({content:'delta-only'});
          return {isError:false,value:{ok:true,result:{structured:{summary:'summary-only',shortUpdated:true}}}};
        }
        const before = ctx.prefix;
        const args = {context:{messages:[]},trigger:'loop_context_near_limit',tokens:810,windowTokens:1000,signal:call.signal};
        const early = await ctx.onContextNearLimit(args);
        assert.equal(early.pending, true);
        await ctx.onContextNearLimit(args);
        assert.equal(ctx.pollMemory(), null);
        foreground = true;
        started.resolve();
        if (cancel) {
          await new Promise(resolve => call.signal.addEventListener('abort',resolve,{once:true}));
          call.signal.throwIfAborted();
        }
        release.resolve();
        for(let n=0;n<100 && fixture.refreshStatus().running;n++) await new Promise(r=>setImmediate(r));
        const msg=ctx.pollMemory();
        assert.ok(msg?.content[0].text.includes('delta-only'));
        assert.equal(ctx.prefix,before);
        assert.equal(ctx.pollMemory(),null);
        return {isError:false,value:{ok:true,result:{output:'foreground complete'}}};
      }),
    });
    const id = fixture.chat('test').id;
    const finished = fixture.tick();
    const timeout = setTimeout(()=>{release.resolve();fixture.interrupt(id);started.reject(Error('sweep blocked model'));},3000);
    try {
      await started.promise;
      assert.ok(foreground && sweeps===1);
      if(cancel){
        assert.equal(fixture.interrupt('stale-task').interrupted,false);
        assert.equal(fixture.interrupt(id).interrupted,true);
        assert.equal(sweepSignal.aborted,true);
        release.resolve();
      }
      await finished;
      const task=fixture.state().tasks.find(t=>t.id===id);
      check(cancel?'interrupt aborts foreground and paired sweep':'background sweep runs once and appends one delta',
        task.status===(cancel?'interrupted':'completed'),task.error);
    } finally {clearTimeout(timeout);fixture.stop();}
  }
  mate.stop();
}

{
  // Execute the actual panel listener with a controlled clock, including cleanup.
  const source = fs.readFileSync(new URL('../packages/newmark-core/client.js',import.meta.url),'utf8');
  const start=source.indexOf('React.useEffect(',source.indexOf('const interruptId ='));
  const body=source.slice(start,source.indexOf('}, [interruptId]);',start)+'}, [interruptId]);'.length);
  const events = new EventTarget(), posted=[];
  let cleanup, clock=0;
  Function('React','window','performance','interruptId','post',body)(
    {useEffect:fn=>{cleanup=fn();}},events,{now:()=>clock},'live-id',async input=>posted.push(input));
  function press(at,key='Escape',extra={}) {
    clock=at;
    events.dispatchEvent(Object.assign(new Event('keydown'),{key,...extra}));
  }
  press(0);press(300,'Escape',{repeat:true});press(550);press(600,'a');press(700);
  assert.equal(posted.length,0);
  press(1100);
  assert.deepEqual(posted,[{action:'interrupt',id:'live-id'}]);
  cleanup();press(1200);press(1300);
  check('double Escape requires consecutive key presses and releases its listener',posted.length===1);
}
{
  const {createLlmStreamFn}=await import('../packages/newmark-core/components/agent-api/lib/llm-seam.js');
  const selection={provider:'test',model:'delayed'};
  for (const stage of ['prepare','stream']) {
    const ctrl=new AbortController(), entered=Promise.withResolvers();
    let calls=0;
    const stall=()=>{calls++;entered.resolve();return new Promise(()=>{});};
    const llm={
      ...(stage==='prepare'?{prepareCall:stall}:{}),
      async *stream(){await stall();},
    };
    const stream=createLlmStreamFn(llm,selection);
    const finished=(async()=>{for await(const _ of await stream(selection,{messages:[]},{signal:ctrl.signal})) {} })();
    await entered.promise;
    ctrl.abort();
    let timeout;
    try{
      await Promise.race([finished,new Promise((_,fail)=>{timeout=setTimeout(()=>fail(Error('abort timeout')),500);})]);
      check('non-cooperative '+stage+' stops locally without retry',calls===1);
    }finally{clearTimeout(timeout);}
  }
}
{
  const messages=[], prefix='immutable';
  let pending=null;
  const result=await runAgentLoop([{role:'user',content:[{type:'text',text:'request'}]}],{
    state:{model:{provider:'test',model:'test'},systemPrompt:prefix,tools:[{name:'read',execute:async()=>{
      pending={role:'user',content:[{type:'text',text:'delta'}]};
      return {content:[{type:'text',text:'receipt'}]};
    }}]},
    pollMemory:()=>{const value=pending;pending=null;return value;},
    streamFn:async function*(_,request){
      assert.equal(request.systemPrompt,prefix);
      messages.push(request.messages.map(m=>m.role));
      const first=messages.length===1;
      yield {type:'done',message:{role:'assistant',stopReason:first?'tool-calls':'stop',
        content:[first?{type:'tool-call',id:'call',name:'read',arguments:{}}:{type:'text',text:'done'}]}};
    },
  });
  assert.deepEqual(messages,[['user'],['user','assistant','toolResult','user']]);
  check('append-only memory follows paired results and does not start an extra model turn',result.stopReason==='stop');
}
fs.rmSync(root, { recursive: true, force: true });
console.log(`PASS ${checks} NewMate 3-tier memory sweep and context refresh checks`);
