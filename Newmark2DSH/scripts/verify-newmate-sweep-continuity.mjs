import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createNewMate } from '../packages/newmark-core/components/newmate/component.js';
import { newMateContext } from '../packages/newmark-core/lib/newmate-context.js';
import { createShortMemory } from '../packages/newmark-core/components/memorylab/lib/short-memory.js';
import { retrieveLongTermMemory } from '../packages/newmark-core/components/newmate/lib/memory-context.js';
import { hostTools } from './lib/host-call.mjs';

const root=fs.mkdtempSync(path.join(os.tmpdir(),'nm-handoff-'));
let time=Date.now(), round=0;
const short=createShortMemory(root,()=>time);
short.add({content:'remove-me'});
short.add({content:'edit-me'});
const rows=JSON.parse(fs.readFileSync(short.file));
const sweeps=[], turns=[], failures=[];
const check=(name,condition)=>{if(!condition) failures.push(name);};
const done=structured=>({isError:false,value:{ok:true,result:{structured}}});
const fixture=createNewMate({root,now:()=>time,tools:hostTools(async call=>{
  const ctx=newMateContext();
  if(call.name!=='agent_api_send')return {isError:false,value:{ok:true}};
  if(ctx.sweeping){
    sweeps.push(call.arguments.prompt);
    const n=sweeps.length;
    if(n===3)return done({summary:'  '});
    fs.writeFileSync(short.file,JSON.stringify([{...rows[1],content:'edit-'+n},{...rows[1],seq:3,content:'added-'+n}]));
    return done({summary:'summary-'+n,keyFacts:['fact-'+n],openItems:['todo-'+n],ragHints:['hint-'+n]});
  }
  if(!round)return done({notify:true,text:'response'});
  const prior=ctx.pollMemory();
  turns.push({prefix:ctx.prefix,prior:prior?.content[0].text});
  if(round<=2){
    const messages=[{role:'user',content:[{type:'text',text:call.arguments.prompt}]}];
    if(prior)messages.push(prior);
    const args={context:{messages},trigger:'loop_context_near_limit',tokens:810,windowTokens:1000,signal:call.signal};
    time+=100;
    const result=await ctx.onContextNearLimit(args);
    check('background pending',result.pending);
    for(let i=0;i<100 && !turns.at(-1).delta;i++){
      await new Promise(r=>setImmediate(r));
      const delta=ctx.pollMemory();
      if(delta){turns.at(-1).delta=delta.content[0].text; messages.push(delta);}
    }
    check('delta consumed once',ctx.pollMemory()===null);
    ctx.onContextBudget({tokens:890,windowTokens:1000,thresholdTokens:800});
    check('old usage not charged to new epoch',!fixture.contextBudgetStatus().nearLimit);
    if(round===2){
      messages.push({role:'toolResult',toolName:'read',content:[{type:'text',text:'POST_SNAPSHOT_RECEIPT'}]},
        {role:'user',content:[{type:'text',text:'POST_SNAPSHOT_STEER'}]});
      const hard=await ctx.onContextNearLimit({...args,tokens:960});
      const payload=JSON.stringify(hard.messages);
      check('hard handoff retains late tool and steer',payload.includes('POST_SNAPSHOT_RECEIPT')&&payload.includes('POST_SNAPSHOT_STEER'));
      check('hard handoff has fresh memory',hard.systemPrompt?.includes('edit-2')&&!hard.systemPrompt.includes('remove-me'));
    }
  }
  return done({notify:true,text:'answer-'+round});
})});
async function chat(text){
  time+=100;
  const task=fixture.chat(text);
  await fixture.tick();
  assert.equal(fixture.state().tasks.find(t=>t.id===task.id).status,'completed');
}
try{
  for(let i=0;i<12;i++) await chat(i===6?'MIDDLE_MUST_KEEP':'filler '+i+'x'.repeat(300));
  for(round=1;round<=3;round++)await chat('继续第'+round+'项');
  check('middle history reaches sweep',sweeps[0].includes('MIDDLE_MUST_KEEP'));
  check('two sweeps only',sweeps.length===2);
  check('first delta adds edits deletes',turns[0].delta.includes('short:1')&&turns[0].delta.includes('added-1')&&turns[0].delta.includes('edit-1'));
  check('prefix and delta carry once',turns[1].prefix===turns[0].prefix&&turns[1].prior===turns[0].delta);
  check('incremental in same live context',turns[1].delta.includes('added-2')&&!turns[1].delta.includes('short:1'));
  check('two consecutive sweeps keep baseline',turns[2].prefix===turns[0].prefix&&turns[2].prior?.includes('short:1')&&turns[2].prior.includes('edit-2'));
  const unpack = text=>JSON.parse(text.slice(text.indexOf('{')));
  const cumulative=unpack(turns[2].prior);
  check('cumulative patch reconstructs latest rows', cumulative.shortMemoryTotal===2 &&
    cumulative['删'].join(',')==='short:1' && cumulative['改'].some(r=>r.key==='short:2'&&r.value.content==='edit-2')
    && cumulative['增'].some(r=>r.key==='short:3'&&r.value.content==='added-2'));
  short.add({content:'external-change'});
  await chat('继续，核对最新内容');
  check('external edits invalidate old prefix and patch',turns.at(-1).prefix.includes('external-change')
    && !turns.at(-1).prefix.includes('remove-me') && !turns.at(-1).prior);
  const epoch=fixture.state().contextEpoch.id;
  await fixture.refreshContext().catch(()=>{});
  check('previous summary feeds next sweep',sweeps[2].includes('summary-2')&&sweeps[2].includes('todo-2'));
  check('blank summary cannot advance epoch',fixture.state().contextEpoch.id===epoch);
  let query='';
  await retrieveLongTermMemory(hostTools(async call=>{query=call.arguments.query;return {isError:false,value:{mode:'rag',matches:[]}};}),
    {prompt:'继续',id:'recall'},new AbortController().signal,{epoch:{sweep:{keyFacts:['FACT_ONLY_589']}}});
  check('recall uses key facts',query.includes('FACT_ONLY_589'));
  const marker = name => name + 'x'.repeat(800);
  await retrieveLongTermMemory(hostTools(async call=>{query=call.arguments.query;return {isError:false,value:{mode:'rag',matches:[]}};}),
    {prompt:'继续',id:'long'},new AbortController().signal,{
      epoch:{sweep:{ragHints:[marker('HINT')],keyFacts:[marker('FACT')],openItems:[marker('TODO')],
        anchors:[marker('ANCHOR')],summary:marker('SUMMARY')}},
      shortMemory:[{content:marker('STALE'),expired:true},{content:marker('CURRENT')}],
    });
  check('bounded query retains all cue families',query.length<=1000 && !query.includes('STALE')
    && ['继续','HINT','FACT','TODO','ANCHOR','SUMMARY','CURRENT'].every(key=>query.includes(key)));
  assert.deepEqual(failures,[]);
  console.log('PASS sweep snapshot, cache, delta, hard handoff, recall and empty-summary rollback');
}finally{fixture.stop();fs.rmSync(root,{recursive:true,force:true});}
