import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { executeWithObservation } from '../packages/newmark-core/components/computeruse/lib/desktop-actions.js';
import { visualToolContent } from '../packages/newmark-core/components/agent-api/lib/visual.js';
import { publicDesktopTool } from '../packages/newmark-core/components/computeruse/lib/public-desktop.js';

const root=path.join(os.tmpdir(),'newmark2dsh-computer-use');
fs.mkdirSync(root,{recursive:true});
const dir=fs.mkdtempSync(path.join(root,'context-test-'));
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/L5sAAAAASUVORK5CYII=','base64');
const shot=path.join(dir,'screen.png'); fs.writeFileSync(shot,png);
const observed=path.join(dir,'observed.png'); fs.writeFileSync(observed,png);
const checks=[]; const check=(name,cond,detail='')=>{assert.ok(cond,name+(detail?' '+detail:'')); checks.push(name);};
const oldNow=Date.now; let clock=oldNow(); Date.now=()=>clock+=5;
const shotResult=()=>({ok:true,image_path:shot,image_mime:'image/png',width:1280,height:800,image_width:1280,image_height:800,image_bytes:png.length,capture_scope:'virtual-screen',target_scope:'screen',capture_method:'mock-full-screen'});
const trace=[];
function toolWithCapture(mode='ok'){
 return {
  async captureFullScreen(request){ trace.push('capture:'+request.phase); if(mode==='throw')throw Error('capture exploded'); if(mode==='fail')return {ok:false,error_code:'mock_capture_failed',error:'no eye'}; return shotResult(); },
  async execute(request){
   trace.push('deliver:'+request.action);
   if(request.action==='app_observe')return {ok:true,image_path:observed,image_mime:'image/png',width:640,height:400};
   if(mode==='input-fail')return {ok:false,queued:false,error_code:'mock_delivery_failed'};
   return {ok:true,action:request.action,queued:true,foreground_verified:true,button:request.button||'left',x:request.x,y:request.y,lease_owner:'newmate'};
  }
 };
}
const reset=()=>trace.length=0;
const click={action:'app_click',mouse_mode:'real',window_handle:'0xB605BC',x:0.25,y:0.25,button:'left'};

// 1 — one delivered input: both captures are separate from any requested read.
reset(); let r=await executeWithObservation(toolWithCapture(),click);
assert.deepEqual(trace,['capture:before','deliver:app_click','capture:after']);
let p=r.auto_screen_context.pairs[0];
check('single pair captured around delivery',r.auto_screen_context.pairs.length===1&&p.before.ok&&p.after.ok);
check('pair is independent full-screen context',r.auto_screen_context.independent_of_instruction===true&&p.before.capture_scope==='virtual-screen'&&p.after.capture_scope==='virtual-screen'&&r.image_path===undefined);
check('timestamps bracket the click',p.before.at_ms<=p.at_ms&&p.at_ms<=p.delivery_returned_at_ms&&p.delivery_returned_at_ms<=p.after.at_ms,JSON.stringify([p.before.at_ms,p.at_ms,p.delivery_returned_at_ms,p.after.at_ms]));
check('captions explain before and after',/BEFORE/.test(p.before.caption)&&/AFTER/.test(p.after.caption)&&/Independent of the task instructions/.test(p.before.caption)&&p.before.explanation&&p.after.explanation);
check('delivery timestamp is ISO',new Date(p.at_ms).toISOString()===p.at_iso);

// 2 — requested observe_after is a separate extra read and never replaces the automatic after capture.
reset(); r=await executeWithObservation(toolWithCapture(),{...click,observe_after:true});
assert.deepEqual(trace,['capture:before','deliver:app_click','capture:after','deliver:app_observe']);
p=r.auto_screen_context.pairs[0];
check('observe_after stays a third, requested read',r.observation_ok===true&&r.image_path===observed&&p.after.image_path===shot&&p.after.image_path!==r.image_path);

// 3 — a batch records every click with its own before/after pair and returns all pairs together.
const clicks=[[0.25,0.25,'left'],[0.75,0.75,'right'],[0.75,0.25,'left'],[0.25,0.75,'left']].map(([x,y,button])=>({x,y,button}));
reset(); r=await executeWithObservation(toolWithCapture(),{action:'app_click',mouse_mode:'real',window_handle:'0xB605BC',clicks});
check('four clicks share one tool call',r.ok===true&&r.dispatched===4&&r.receipts.length===4&&r.auto_screen_context.pairs.length===4);
check('each click has before, delivery and after in order',trace.length===12&&trace.every((x,i)=>x===['capture:before','deliver:app_click','capture:after'][i%3]));
check('receipts carry per-click timestamps and buttons',r.receipts.every((row,i)=>Number.isFinite(row.at_ms)&&row.at_iso&&row.at_ms<=row.delivered_at_ms&&row.button===clicks[i].button));
check('pairs preserve click order and bracket their own click',r.auto_screen_context.pairs.every((row,i)=>row.index===i+1&&row.at_ms===r.receipts[i].at_ms&&row.before.at_ms<=row.at_ms&&row.at_ms<=row.after.at_ms&&(i===r.auto_screen_context.pairs.length-1||row.at_ms<r.auto_screen_context.pairs[i+1].at_ms)));
check('last pair is the final click',r.auto_screen_context.pairs[3].button==='left'&&r.auto_screen_context.pairs[3].x===0.25&&r.auto_screen_context.pairs[3].y===0.75);

// 3b — stray whitespace around a decoder's object keys is normalised before preflight, never guessed.
reset(); r=await executeWithObservation(toolWithCapture(),{action:'app_click',mouse_mode:'real',window_handle:'0xB605BC',clicks:[{' x':0.25,' y ':0.25,'button ':'left'},{x:0.75,y:0.75,button:'right'}]});
check('whitespace-edged click keys are accepted',r.ok===true&&r.dispatched===2&&r.receipts.length===2&&r.auto_screen_context.pairs[0].before.ok);
reset(); r=await executeWithObservation(toolWithCapture(),{action:'app_click',mouse_mode:'real',window_handle:'0xB605BC',clicks:[{' x':0.25,x:0.25}]});
check('conflicting whitespace aliases are refused before input',r.ok===false&&r.code==='invalid_clicks'&&trace.length===0);

// 4 — observe_after on a batch is only the final requested window read.
reset(); r=await executeWithObservation(toolWithCapture(),{action:'app_click',mouse_mode:'real',window_handle:'0xB605BC',clicks,observe_after:true});
check('batch plus requested read ends with one observe',trace.at(-1)==='deliver:app_observe'&&trace.filter(x=>x==='deliver:app_observe').length===1&&r.image_path===observed&&r.auto_screen_context.pairs.length===4);

// 5 — failed or throwing automatic capture never prevents or repeats input.
for(const mode of ['fail','throw']){
 reset(); r=await executeWithObservation(toolWithCapture(mode),click);
 check('capture '+mode+' keeps delivered input',r.ok===true&&r.queued===true&&trace.filter(x=>x==='deliver:app_click').length===1);
 p=r.auto_screen_context.pairs[0];
 check('capture '+mode+' is reported on both phases',p.before.ok===false&&p.after.ok===false&&p.before.error_code&&p.after.error_code&&p.delivered===true);
}

// 6 — an input the backend refused still has its before/after record, marked not delivered, with no requested read.
reset(); r=await executeWithObservation(toolWithCapture('input-fail'),{...click,observe_after:true});
check('failed input is never observed or replayed',r.ok===false&&r.delivered===undefined&&r.auto_screen_context.pairs[0].delivered===false&&trace.filter(x=>x==='deliver:app_click').length===1&&trace.filter(x=>x==='deliver:app_observe').length===0);

// 7 — abort before dispatch performs no capture and no input.
reset(); const ac=new AbortController(); ac.abort();
await assert.rejects(()=>executeWithObservation(toolWithCapture(),click,{signal:ac.signal})); check('pre-dispatch abort touches nothing',trace.length===0);

// 8 — a call without the capture capability preserves the old path exactly.
reset(); const legacy={execute:async a=>{trace.push('deliver:'+a.action);return {ok:true,queued:true};}};
r=await executeWithObservation(legacy,click); check('legacy tool without capture stays one backend call',trace.length===1&&r.auto_screen_context===undefined);

// 9 — the model receives both images WITH captions, in BEFORE/AFTER order, on the next turn.
const saved=[]; const view={llm:{resolveModelInfo:async()=>({provider:'p',id:'m',inputModalities:['image']})},attachments:{saveImages:async inputs=>{saved.push(inputs.map(x=>({type:x.mediaType,bytes:x.data.length})));return inputs.map((_,i)=>({id:'att'+saved.flat().length+i,mediaType:inputs[i].mediaType}))}}};
reset(); r=await executeWithObservation(toolWithCapture(),click);
let blocks=await visualToolContent('computer_use',r,view,{provider:'p',model:'m'});
check('single click delivers two images and captions',blocks.length===5&&blocks.filter(b=>b.type==='image').length===2&&saved[0].length===2&&saved[0][0].bytes===png.length);
check('image captions are explicit and adjacent',/BEFORE/.test(blocks[1].text)&&blocks[2].type==='image'&&/AFTER/.test(blocks[3].text)&&blocks[4].type==='image');
check('receipt text still carries timestamps',JSON.parse(blocks[0].text).auto_screen_context.pairs[0].at_ms===r.auto_screen_context.pairs[0].at_ms);
reset(); r=await executeWithObservation(toolWithCapture(),{...click,observe_after:true});
saved.length=0; blocks=await visualToolContent('computer_use',r,view,{provider:'p',model:'m'});
check('requested observe_after adds an extra image after both auto images',blocks.filter(b=>b.type==='image').length===3&&saved.flat().length===3);
checks.push('single click marked no requested read');
// text-only model gets metadata and a legible note, never a broken attachment.
const blind={...view,llm:{resolveModelInfo:async()=>({provider:'p',id:'m',inputModalities:['text']})}};
saved.length=0; blocks=await visualToolContent('computer_use',r,blind,{provider:'p',model:'m'});
check('text-only model receives metadata only',blocks.every(b=>b.type==='text')&&saved.length===0&&/自动前后全屏截图仅返回元数据/.test(blocks.map(b=>b.text).join('\n')));

// 10 — ordinary DSH public virtual tool carries the same captions/images through its renderer.
reset(); const batchResult=await executeWithObservation(toolWithCapture(),{action:'app_click',mouse_mode:'real',window_handle:'0xB605BC',clicks});
const rawVirtual={description:'fixture',parameters:{type:'object'},output:{schema:{type:'object'},render:(a,v)=>[{type:'text',text:JSON.stringify(v)}]},async execute(){return batchResult;}};
const ctx={get:(name)=>name==='llm'?view.llm:name==='attachments'?view.attachments:undefined};
const pub=publicDesktopTool(rawVirtual,ctx); saved.length=0;
const value=await pub.execute({action:'app_click'}, {agent:{options:{provider:'p',model:'m'}}});
check('public tool attaches all automatic images',value.context_blocks.filter(b=>b.type==='image').length===8&&saved.flat().length===8&&value.context_image_error===undefined);
const rendered=pub.output.render({},value);
check('public renderer emits receipt then captioned images',rendered.length===1+16&&rendered[1].type==='text'&&/BEFORE/.test(rendered[1].text)&&rendered[2].type==='image'&&rendered[3].type==='text'&&/AFTER/.test(rendered[3].text)&&rendered[4].type==='image'&&rendered.filter(b=>b.type==='image').length===8&&!JSON.parse(rendered[0].text).context_blocks);
const noAttachments=publicDesktopTool(rawVirtual,{get:()=>undefined}); const bare=await noAttachments.execute({action:'app_click'}, {});
check('public missing attachment view stays metadata-only',bare.context_image_delivery==='metadata_only'&&bare.context_blocks===undefined);
Date.now=oldNow;
try{fs.rmSync(dir,{recursive:true,force:true})}catch{}
console.log('PASS '+checks.length+' screen-context checks\n - '+checks.join('\n - '));
