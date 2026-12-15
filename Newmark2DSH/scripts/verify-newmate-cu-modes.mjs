import assert from 'node:assert/strict';
import { mateDesktopTool } from '../packages/newmark-core/components/computeruse/lib/mate-desktop.js';
import { createComputerUse } from '../packages/newmark-core/components/computeruse/component.js';
import { withComputerUseOwner } from '../packages/newmark-core/lib/cu-caller.js';
import { newMateRunTools } from '../packages/newmark-core/components/newmate/component.js';

const cu = createComputerUse();
const [host] = cu.tools(true);
const [desktop, capture] = cu.tools(false).map(tool => mateDesktopTool({
  ...tool, execute: async args => ({ok:true, args}),
}, 'win32'));
assert.deepEqual(host.parameters.properties.mouse_mode.enum,['virtual']);
assert.deepEqual(desktop.parameters.properties.mouse_mode.enum,['real','virtual']);
assert.deepEqual(capture.parameters.properties.mouse_mode.enum,['real']);
assert.equal(desktop.parameters.properties.owner_id, undefined);
assert.ok(desktop.parameters.required.includes('mouse_mode'));
assert.ok(capture.parameters.required.includes('mouse_mode'));
assert.ok(!newMateRunTools({automatic:true}).some(n=>['computer_use','screen_capture','cua','cua_run_code'].includes(n)));
const real={mouse_mode:'real'}, virtual={mouse_mode:'virtual'};
for(const [tool, args] of [
  [desktop,{action:'click'}],
  [desktop,{action:'takeover_start',...virtual}],
  [desktop,{action:'takeover_start',...real,desktop:'hidden'}],
  [desktop,{action:'takeover_start',...real,launch:'ignored'}],
  [desktop,{action:'observe',...virtual}],
  [desktop,{action:'app_drag',...virtual}],
  [desktop,{action:'process_pull',...real}],
  [capture,{}], [capture,virtual],
]){
  const value=await tool.execute(args);
  assert.equal(value.code,'newmate_desktop_mode_invalid');
  assert.equal(value.action_applied,false);
}
for(const args of [
  {...real,action:'takeover_start'}, {...virtual,action:'takeover_start',desktop:'hidden'},
  {...real,action:'observe'}, {...virtual,action:'app_observe'},
  {...virtual,action:'process_push'}, {...virtual,action:'process_pull'},
  {...real,action:'takeover_stop'}, {...virtual,action:'takeover_stop'},
])assert.deepEqual((await desktop.execute(args)).args,args);
assert.equal((await capture.execute(real)).ok,true);
if(process.platform==='win32'){
  const actual=mateDesktopTool(cu.tools(false)[0],process.platform,host);
  const result=await withComputerUseOwner('newmate',()=>actual.execute({...virtual,action:'app_list'}));
  assert.equal(result.error_code || result.code,'virtual_desktop_required');
  assert.equal(result.fallback_to_real_delivery,false);
}
console.log('PASS NewMate desktop modes, public isolation and missing hidden lease');
import { executeWithObservation } from '../packages/newmark-core/components/computeruse/lib/desktop-actions.js';
import { mateDesktopTools } from '../packages/newmark-core/components/computeruse/lib/mate-desktop.js';
import { createSpaceDispatch } from '../packages/newmark-core/components/computeruse/lib/darwin-space.js';

const input = {action:'app_click',...virtual,observe_after:true,window_handle:'42',x:20,y:30};
const sent=[];
const dispatch=async args=>{
  sent.push(args);
  if(args.action==='app_observe')return {ok:true,image_path:'fixture.png',action_completed:false};
  return {ok:true,queued:true,action_completed:true};
};
const combined=await executeWithObservation({execute:dispatch},input);
assert.deepEqual(sent.map(a=>a.action),['app_click','app_observe']);
assert.equal(sent[1].window_handle,'42');
assert.equal(sent[1].mouse_mode,'virtual');
assert.equal(combined.action_completed,true);
assert.equal(combined.image_path,'fixture.png');
for(const fail of ['throw','refuse','cancel']){
  const abort=new AbortController();
  let inputs=0;
  const result=await executeWithObservation({async execute(args){
    if(args.action==='app_click'){
      inputs++;
      if(fail==='cancel')abort.abort();
      return {ok:true,queued:true};
    }
    if(fail==='throw')throw Error('window closed');
    assert.notEqual(fail,'cancel');
    return {ok:false,code:'stale_handle'};
  }},input,{signal:abort.signal});
  assert.equal(inputs,1);
  assert.equal(result.ok,true);
  assert.equal(result.observation_ok,false);
}
const rejected=await executeWithObservation({execute:dispatch},{...input,window_handle:''});
assert.equal(rejected.action_applied,false);
assert.equal(sent.length,2);
for(const platform of ['win32','linux','darwin']){
  const routed=[];
  const shared={execute:async args=>{routed.push(args);return {ok:true};}};
  const tools=mateDesktopTools(cu.tools(false).map(t=>({...t,execute:async()=>({ok:true,private:true})})),shared,platform);
  const [tool]=tools;
  assert.equal(tools.length,platform==='darwin'?1:2);
  assert.deepEqual(tool.parameters.properties.desktop.enum,[platform==='darwin'?'space':'hidden']);
  assert.equal(tool.parameters.properties.action.enum.includes('sweep'),platform==='win32');
  assert.equal(tool.parameters.properties.action.enum.includes('process_pull'),platform!=='darwin');
  assert.equal((await tool.execute({...real,action:'observe'})).private,true);
  await tool.execute({...virtual,action:'app_list'});
  assert.deepEqual(routed,[{...virtual,action:'app_list'}]);
}
const space=createSpaceDispatch(async()=>({ok:true,windows:[{window_handle:'mac:1:2'},{window_handle:'mac:3:4'}]}));
const bound={ownerId:'fixture',mouseMode:'virtual',virtualDesktopOnly:true};
await space.run({...bound,action:'takeover_start',desktop:'space',windowHandle:'mac:1:2'});
assert.equal((await space.run({...bound,action:'app_list'})).windows.length,1);
assert.equal((await space.run({action:'app_click',ownerId:'fixture',mouseMode:'real'})).error_code,'space_lease_active');
assert.equal((await space.run({...bound,action:'takeover_stop'})).ok,true);
const report=await host.execute({action:'mode_report'});
assert.ok(!report.slots && !report.desktop_transfers && !report.actions.includes('process_push'));
assert.equal((await host.execute({...input,dry_run:true})).action_applied,false);
console.log('PASS public inventory, three platform catalogs, Space isolation, cancellation and no input replay');
