import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as pause } from 'node:timers/promises';
import { createComputerUse } from '../packages/newmark-core/components/computeruse/component.js';
import { publicDesktopTool } from '../packages/newmark-core/components/computeruse/lib/public-desktop.js';
import { mateDesktopTools } from '../packages/newmark-core/components/computeruse/lib/mate-desktop.js';
import { withComputerUseOwner } from '../packages/newmark-core/lib/cu-caller.js';
import { stopAll } from '../packages/newmark-core/components/computeruse/lib/linux.js';

const root = fs.mkdtempSync(path.join(os.tmpdir(),'nm-cu-session-'));
const cu = createComputerUse({root});
const [shared] = cu.tools(true);
const [mate] = mateDesktopTools(cu.tools(false),shared);
const services = {
  llm: {async resolveModelInfo(provider,id){return {provider,id,inputModalities:['image']};}},
  attachments: {async saveImages([{data}]) {
    assert.equal(data.toString('ascii',1,4),'PNG');
    return [{id:'fixture',size:data.length}];
  }},
};
const tool = publicDesktopTool(shared,{get:key=>services[key]});
const session=id=>({agent:{session:{id},options:{provider:'test',model:'vision'}}});
const run=(id,action,args={})=>tool.execute({action,...args},session(id));
const fixture=fileURLToPath(new URL('./lib/linux-desktop-fixture.py',import.meta.url));
const state=path.join(root,'app.json');
let held=false;
try {
  const start=await run('one','takeover_start',{mouse_mode:'virtual',desktop:'hidden',launch:'python3 '+JSON.stringify(fixture)+' '+JSON.stringify(state)});
  assert.ok(start.ok,JSON.stringify(start));
  held=true;
  for(let i=0;i<50&&!fs.existsSync(state);i++)await pause(100);
  const read=()=>JSON.parse(fs.readFileSync(state,'utf8'));
  const window_handle=String(read().xid);
  assert.equal((await run('one','mode_report')).held,true);
  assert.equal((await run('two','mode_report')).held,false);
  assert.equal((await run('two','app_observe',{window_handle,owner_id:'one'})).ok,false);
  assert.equal((await run('two','takeover_stop')).ok,false);
  assert.equal((await run('one','takeover_start',{mouse_mode:'real'})).ok,false);
  assert.equal((await run('one','process_pull',{window_handle})).ok,false);
  const result=await run('one','app_click',{window_handle,x:120,y:100,observe_after:true});
  assert.ok(result.ok && result.observation_ok && result.image_attachment?.size,JSON.stringify(result));
  const blocks=tool.output.render({},result);
  assert.deepEqual(blocks.map(b=>b.type),['text','image']);
  await pause(150);
  assert.equal(read().clicks,1);
  assert.equal((await run('one','takeover_stop')).ok,true);
  held=false;
  const fromMate=(action,args={})=>withComputerUseOwner('newmate',()=>mate.execute({action,mouse_mode:'virtual',...args}));
  assert.equal((await fromMate('takeover_start',{desktop:'hidden'})).ok,true);
  try { assert.equal((await fromMate('app_list')).ok,true); }
  finally { assert.equal((await fromMate('takeover_stop')).ok,true); }
  console.log('PASS Linux X11 public session isolation, one click + PNG attachment, NewMate shared executor');
} finally {
  if(held)await run('one','takeover_stop');
  stopAll();
}
