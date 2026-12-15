import assert from 'node:assert/strict';
import { executeToolCalls } from '../packages/newmark-core/components/agent-api/lib/loop.js';
import { setTimeout as pause } from 'node:timers/promises';

const call=(id,action='app_observe',more={})=>({name:'computer_use',id,
  arguments:JSON.stringify({action,window_handle:id,mouse_mode:'virtual',...more})});
const tasks=[call('slow'),call('fast'),call('third'),call('write','app_click'),
  call('same1','app_observe',{window_handle:'A'}),call('same2','app_observe',{window_handle:'A'}),
  call('activate','app_observe',{activate_for_observation:true}),call('end','takeover_stop')];
async function test(policy,priv){
  const events=[],active=new Set(),start=performance.now();
  let peak=0;
  const tool={name:'computer_use',privateDesktop:priv,prepareArguments:JSON.parse,
    async execute(id,args){
      if(args.action!=='app_observe'||args.activate_for_observation)assert.equal(active.size,0);
      assert.equal(active.has(args.window_handle),false);
      active.add(args.window_handle);
      peak=Math.max(peak,active.size);
      events.push('start '+id);
      await pause(id==='slow'?100:15);
      active.delete(args.window_handle);
      events.push('end '+id);
      return {content:id};
    }};
  const rows=await executeToolCalls(tasks,{tools:[tool]},{toolExecution:policy});
  assert.deepEqual(rows.map(r=>r.toolCallId),tasks.map(t=>t.id));
  assert.ok(rows.every(r=>!r.isError));
  assert.equal(peak,policy==='cu'&&priv?2:1);
  if(peak===2)assert.ok(events.indexOf('start third')<events.indexOf('end slow'));
  assert.ok(events.indexOf('start write')>events.indexOf('end slow'));
  assert.ok(events.indexOf('start same1')>events.indexOf('end write'));
  console.log({policy,priv,peak,elapsed:Math.round(performance.now()-start),events});
}
await test('serial',true);
await test('cu',true);
await test('cu',false);
const controller=new AbortController(),started=[];
await assert.rejects(executeToolCalls(tasks,{tools:[{name:'computer_use',privateDesktop:true,prepareArguments:JSON.parse,
  async execute(id){started.push(id);controller.abort();return {content:id};}}]},
  {toolExecution:'cu'},controller.signal));
assert.ok(!started.includes('third')&&!started.includes('write'));
console.log('PASS two read slots, handoff, serial barriers, ordered replies, abort and isolation');
