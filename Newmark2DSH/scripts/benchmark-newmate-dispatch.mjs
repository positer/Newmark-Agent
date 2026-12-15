import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { hostTools } from './lib/host-call.mjs';
import { createNewMate } from '../packages/newmark-core/components/newmate/component.js';

const root = fs.mkdtempSync(path.join(os.tmpdir(),'nm-start-'));
let now=Date.UTC(2026,11,15,6), start, previous='', common=0;
const times=[];
const mate=createNewMate({ root,now:()=>now,tools:hostTools(async call=>{
  if(call.name!=='agent_api_send')return {isError:false,value:{ok:true}};
  times.push(performance.now()-start);
  const prompt=call.arguments.prompt;
  assert.ok(prompt.includes('fixture-0:') && prompt.includes('fixture-173:'));
  common=0;
  while(common<previous.length && previous[common]===prompt[common])common++;
  previous=prompt;
  return {isError:false,value:{ok:true,result:{structured:{notify:true,text:'ok',plain:'ok'}}}};
})});
try {
  const file=path.join(root,'newMate','state.json');
  const state=mate.state();
  state.messages=Array.from({length:564},(_,i)=>({id:String(i),role:i%2?'assistant':'user',threadId:'default',
    text:'fixture-'+(i-390)+':'+ 'x'.repeat(i<390?2300:180),at:now+i}));
  state.contextEpoch.at=now+390;
  fs.writeFileSync(file,JSON.stringify(state));
  for(let i=0;i<25;i++){
    now+=2000;
    start=performance.now();
    const task=mate.chat('probe '+i);
    await mate.tick();
    assert.equal(mate.state().tasks.find(t=>t.id===task.id).status,'completed');
  }
  const sorted=times.slice(5).sort((a,b)=>a-b);
  assert.equal(sorted.length,20);
  console.log(JSON.stringify({stateBytes:fs.statSync(file).size,n:sorted.length,medianMs:sorted[10],p95Ms:sorted[18],sharedUserPrefixChars:common}));
}finally{mate.stop();fs.rmSync(root,{recursive:true,force:true});}
