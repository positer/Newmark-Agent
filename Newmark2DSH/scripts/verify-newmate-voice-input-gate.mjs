// Regression: voice rolling settlement / overlay correction may rewrite the NewMate PAGE input
// only while voice is recording or transcribing. Late results and idle polling must not refresh
// the controlled textarea or break an active IME composition.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { apply as applyNewMate } from '../packages/newmark-core/components/newmate/index.js';

let passed=0;
const check=(name,cond,detail='')=>{assert.ok(cond,name+(detail?': '+detail:''));passed++;console.log('ok '+passed+' - '+name);};
const clientPath=new URL('../packages/newmark-core/client.js',import.meta.url);
const indexUrl=new URL('../packages/newmark-core/components/newmate/index.js',import.meta.url);
const clientSrc=fs.readFileSync(clientPath,'utf8').replace(/\r\n/g,'\n');
const indexSrc=fs.readFileSync(indexUrl,'utf8').replace(/\r\n/g,'\n');

// 1. Execute the REAL page voice controller snippet (pure lexical scope, no copies) with mocked timers/fetch.
{
  const a=clientSrc.indexOf('          function applyVoiceOverlay(');
  const b=clientSrc.indexOf('          function NewMatePanel()',a);
  assert.ok(a>0&&b>a,'cannot extract voice controller from client.js');
  const snippet=clientSrc.slice(a,b);
  const timers=new Map(); let nextTimer=1;
  const fakeSetTimeout=(fn,ms)=>{const id=nextTimer++;timers.set(id,{fn,ms});return id;};
  const fakeClearTimeout=id=>timers.delete(id);
  const fetchCalls=[];
  const fakeFetch=async(url,opts)=>{fetchCalls.push({url,body:opts?.body?JSON.parse(opts.body):null});return{ok:true,json:async()=>({ok:true})};};
  const tr=(zh,_en)=>zh;
  const build=new Function('tr','setTimeout','clearTimeout','fetch','window','navigator',snippet+'\nreturn { applyVoiceOverlay, globalVoiceController };');
  const {applyVoiceOverlay,globalVoiceController:ctrl}=build(tr,fakeSetTimeout,fakeClearTimeout,fakeFetch,{}, {});
  check('real client controller loads in isolation',typeof ctrl.syncFromServer==='function'&&typeof ctrl.reportDraft==='function'&&ctrl.voiceDraftWindowOpen()===false);

  const snaps=[];const unsubscribe=ctrl.subscribe(s=>snaps.push(s));
  // Idle snapshot carrying a stale voice settlement: no emit, no draft mutation.
  ctrl.syncFromServer({globalVoice:{active:false,phase:'idle',rev:2,source:'',sessionId:'old'},sharedDraft:{text:'迟到的语音尾包',rev:50,source:'voice'}});
  check('voice-off late STT draft is ignored (only idle voice state updates, draft untouched)',snaps.length===1&&snaps[0].voice.active===false&&snaps[0].draft.text===''&&ctrl.state.draft.rev===-1);
  // Ordinary page/pet draft sync while voice is off still works.
  ctrl.syncFromServer({globalVoice:{active:false,phase:'idle',rev:2},sharedDraft:{text:'手工输入',rev:51,source:'page'}});
  check('non-voice shared draft still syncs normally when idle',snaps.length===2&&snaps.at(-1).draft.text==='手工输入'&&snaps.at(-1).draft.rev===51&&snaps.at(-1).draft.source==='page');
  ctrl.syncFromServer({sharedDraft:{text:'语音迟到2',rev:52,source:'voice'}});
  check('repeated idle voice snapshots never refresh page input',snaps.length===2&&ctrl.state.draft.text==='手工输入');

  // Recording opens the window: rolling partials refine the same overlay, revisions advance.
  ctrl.syncFromServer({globalVoice:{active:true,phase:'recording',rev:3,source:'pet-native',sessionId:'vs-1'},sharedDraft:{text:'手工输入',rev:51,source:'page'}});
  check('active recording opens voice draft window',ctrl.voiceDraftWindowOpen()===true&&ctrl.state.voice.active===true&&snaps.length===3);
  ctrl.syncFromServer({globalVoice:{active:true,phase:'recording',rev:3},sharedDraft:{text:'手工输入 你好',rev:53,source:'voice'}});
  ctrl.syncFromServer({globalVoice:{active:true,phase:'recording',rev:3},sharedDraft:{text:'手工输入 你好世界',rev:54,source:'voice'}});
  check('rolling partial voice settlements update draft while recording',snaps.length===5&&ctrl.state.draft.text==='手工输入 你好世界'&&ctrl.state.draft.rev===54&&ctrl.state.draft.source==='voice');

  // Stop + late result in the SAME response: voice state must be applied first so the late draft is rejected.
  ctrl.syncFromServer({globalVoice:{active:false,phase:'idle',rev:4},sharedDraft:{text:'停止后不应上屏',rev:55,source:'voice'}});
  check('same-payload stop is judged before its late draft (no final refresh after idle)',ctrl.state.voice.active===false&&ctrl.voiceDraftWindowOpen()===false&&snaps.length===6&&snaps.at(-1).voice.active===false&&snaps.at(-1).draft.rev===54&&ctrl.state.draft.text==='手工输入 你好世界');

  // Finishing ring (explicit transcribing phase) may settle the one final commit.
  ctrl.syncFromServer({globalVoice:{active:false,phase:'transcribing',rev:5},sharedDraft:{text:'手工输入 你好世界。',rev:56,source:'voice'}});
  check('transcribing finishing phase allows final overlay correction',ctrl.voiceDraftWindowOpen()===true&&snaps.length===7&&ctrl.state.draft.text==='手工输入 你好世界。'&&ctrl.state.draft.rev===56);
  ctrl.syncFromServer({globalVoice:{active:false,phase:'idle',rev:6},sharedDraft:{text:'完成后的迟到尾包',rev:57,source:'voice'}});
  check('after transcribing→idle no further voice settlement is applied',ctrl.state.draft.text==='手工输入 你好世界。'&&ctrl.state.draft.rev===56&&snaps.length===8&&snaps.at(-1).draft.rev===56);
  // A new user draft is accepted after idle and is not overwritten by old voice revs.
  ctrl.syncFromServer({globalVoice:{active:false,phase:'idle',rev:6},sharedDraft:{text:'再次手工输入',rev:58,source:'page'}});
  check('idle manual draft resumes normally after voice session',ctrl.state.draft.text==='再次手工输入'&&ctrl.state.draft.rev===58&&snaps.length===9&&snaps.at(-1).draft.source==='page');

  // Local page reporting remains debounced and tagged page, never voice.
  ctrl.reportDraft('本地编辑');
  const pending=[...timers.entries()].find(([,t])=>t.ms===130);
  check('page typing uses its own debounced page-source draft report',Boolean(pending)&&fetchCalls.length===0);
  pending[1].fn(); await Promise.resolve(); await Promise.resolve();
  check('page report posts source=page only after the debounce (not on every poll)',fetchCalls.length===1&&fetchCalls[0].body.action==='draft'&&fetchCalls[0].body.text==='本地编辑'&&fetchCalls[0].body.source==='page');

  // Overlay correction itself remains a pure replacement of only the prior spoken span.
  const ov={start:2,len:2,lastText:'你好'};
  const refined=applyVoiceOverlay('前缀你好尾',ov,'你好呀',false);
  check('overlay refinement replaces only previous spoken span and tracks new span',refined==='前缀你好呀尾'&&ov.start===2&&ov.len===3&&ov.lastText==='你好呀');
  const committed=applyVoiceOverlay(refined,ov,'你好呀！',true);
  check('committed overlay resets pending span for next utterance',committed==='前缀你好呀！尾'&&ov.len===0&&ov.start===committed.indexOf('尾'));
  unsubscribe();
}

// 2. Page React input: IME safety + source-order guards.
{
  check('page textarea declares composition ownership and defers voice snapshots',clientSrc.includes('onCompositionStart:()=>{composingRef.current=true;}')&&clientSrc.includes("const composingRef=React.useRef(false);")&&clientSrc.includes("const pendingVoiceRef=React.useRef(null);")&&clientSrc.includes('if(composingRef.current){')&&clientSrc.includes('if(fromVoice)pendingVoiceRef.current=snap;'));
  check('compositionend flushes only an open-voice pending transcript, never a stale idle one',clientSrc.includes('if(pending&&globalVoiceController.voiceDraftWindowOpen()){lastDraftRevRef.current=pending.draft.rev;setText(pending.draft.text);'));
  check('page does not report half-composed IME text to the server',clientSrc.includes('if(!composingRef.current)globalVoiceController.reportDraft(v);')&&!clientSrc.includes('onChange:e=>{setText(e.target.value);drafts.current[threadId]=e.target.value;globalVoiceController.reportDraft(e.target.value);}'));
  check('applySnap explicitly drops voice-sourced drafts unless voice is active/transcribing',clientSrc.includes("const fromVoice=snap.draft.source==='voice';")&&clientSrc.includes("const voiceOn=snap.voice.active===true||snap.voice.phase==='transcribing';")&&clientSrc.includes('if(fromVoice&&!voiceOn){pendingVoiceRef.current=null;return;}'));
  const pageRecorder=clientSrc.slice(clientSrc.indexOf('const startPageFallbackRecorder'),clientSrc.indexOf('const toggleVoice',clientSrc.indexOf('const startPageFallbackRecorder')));
  check('page rolling recorder tick and delayed STT result both recheck the voice window',pageRecorder.includes("if (!(state.voice.active === true || state.voice.phase === 'transcribing')) return;\n                      const spoken")&&pageRecorder.includes("if (!(state.voice.active === true || state.voice.phase === 'transcribing')) return;\n                  const now = Date.now();"));
  const syncBlock=clientSrc.slice(clientSrc.indexOf('const syncFromServer = (payload)'),clientSrc.indexOf('const postDraftNow',clientSrc.indexOf('const syncFromServer = (payload)')));
  check('client applies globalVoice before sharedDraft and skips only voice-sourced drafts when closed',syncBlock.indexOf('payload.globalVoice')<syncBlock.indexOf('payload.sharedDraft')&&syncBlock.includes("source !== 'voice' || voiceDraftWindowOpen()"));
}

// 3. Server settlement authority: real mounted HTTP routes + real timers/events.
{
  const provider={info:{id:'mock-asr',name:'Mock ASR',location:'host-local',languages:['auto','zh','en']},preparation:{snapshot:()=>({phase:'ready'})},async transcribe(){return{text:'模拟转写',audioSeconds:.2,inferenceSeconds:.01};}};
  const speech={snapshot:()=>({providers:[{...provider.info,preparation:{phase:'ready'}}],selection:{mode:'auto',providerId:'mock-asr',language:'zh'}}),prepare(){},resolve(req){return{provider,audio:req.audio,language:req.language||'zh'};},transcribe(spec){return spec.provider.transcribe({audio:spec.audio,language:spec.language});}};
  const routes=new Map(),timers=[];
  const ctx={logger:{info(){},warn(){}},get(k){return k==='speechToText'?speech:undefined;},on(){return()=>{};},effect(fn){const d=fn();if(typeof d==='function')timers.push(d);return d;},tools:{register(){return()=>{};},get(){return undefined;}},webServer:{tapIndex(){},register(e){routes.set(e.path,e.handler);return()=>routes.delete(e.path);}}};
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'nm-voice-gate-'));
  try{
    applyNewMate(ctx,{root,watchEnabled:false});
    const call=async(route,{method='GET',body=null}={})=>{const h=routes.get(route);assert.ok(h,'missing route '+route);const req=Readable.from(body?[Buffer.from(body)]:[]);req.method=method;req.headers={'x-newmark-newmate':'1','content-type':'application/json'};req.complete=true;let statusCode=0,raw='';const res={writeHead(c){statusCode=c;},end(c){raw+=c?String(c):'';}};await h(req,res);return{statusCode,body:JSON.parse(raw)};};
    const post=(action,payload={})=>call('/newmark-newmate',{method:'POST',body:JSON.stringify({action,...payload})});
    const initial=(await call('/newmark-newmate')).body;
    check('server starts with idle voice and empty draft',initial.ok&&initial.globalVoice?.active===false&&initial.globalVoice?.phase==='idle'&&initial.sharedDraft?.rev===0&&initial.sharedDraft?.text==='');
    let r=await post('draft',{source:'voice',text:'关机时迟到转写'});
    check('server rejects voice-source draft settlement while voice is idle',r.body.ok&&r.body.sharedDraft.rev===0&&r.body.sharedDraft.text===''&&r.body.sharedDraft.source!=='voice');
    r=await post('draft',{source:'page',text:'手工输入'});
    check('server accepts ordinary page draft while voice is idle',r.body.sharedDraft.rev===1&&r.body.sharedDraft.text==='手工输入'&&r.body.sharedDraft.source==='page');
    r=await post('voice',{active:true});
    check('voice ON opens server settlement window',r.body.ok&&r.body.globalVoice.active===true&&r.body.globalVoice.phase==='recording');
    r=await post('draft',{source:'voice',text:'语音一'});
    check('server accepts rolling voice partial while active',r.body.sharedDraft.rev===2&&r.body.sharedDraft.text==='语音一'&&r.body.sharedDraft.source==='voice');
    r=await post('voice',{active:false,phase:'transcribing'});
    check('explicit transcribing keeps finishing window open',r.body.globalVoice.active===false&&r.body.globalVoice.phase==='transcribing');
    r=await post('draft',{source:'voice',text:'语音一，完成'});
    check('server accepts final voice correction while transcribing',r.body.sharedDraft.rev===3&&r.body.sharedDraft.text==='语音一，完成'&&r.body.sharedDraft.source==='voice');
    r=await post('voice',{active:false,phase:'idle'});
    check('voice OFF returns to idle',r.body.globalVoice.active===false&&r.body.globalVoice.phase==='idle');
    r=await post('draft',{source:'voice',text:'结束后迟到尾包'});
    check('server rejects late voice tail after idle without moving rev or text',r.body.ok&&r.body.sharedDraft.rev===3&&r.body.sharedDraft.text==='语音一，完成'&&r.body.sharedDraft.source==='voice',JSON.stringify(r.body.sharedDraft));
    r=await post('draft',{source:'page',text:'手工继续输入'});
    check('server accepts manual draft again after voice ended',r.body.sharedDraft.rev===4&&r.body.sharedDraft.text==='手工继续输入'&&r.body.sharedDraft.source==='page');
    // Page clicked stop while the native pet recorder owns the mic: it may still settle one final tail.
    r=await post('voice',{active:true,source:'pet-native'});
    check('pet-native recording identified as such',r.body.globalVoice.active===true&&r.body.globalVoice.phase==='recording'&&r.body.globalVoice.source==='pet-native');
    r=await post('voice',{active:false});
    check('native stop without explicit phase enters finishing transcribing window',r.body.globalVoice.active===false&&r.body.globalVoice.phase==='transcribing');
    r=await post('draft',{source:'voice',text:'原生语音尾包'});
    check('native final tail is accepted during finishing window',r.body.sharedDraft.rev===5&&r.body.sharedDraft.text==='原生语音尾包'&&r.body.sharedDraft.source==='voice');
    r=await post('voice',{active:false,phase:'idle'});
    check('native idle acknowledgement closes window',r.body.globalVoice.active===false&&r.body.globalVoice.phase==='idle');
    r=await post('draft',{source:'voice',text:'原生结束后迟到'});
    check('late native partial after idle is rejected',r.body.sharedDraft.rev===5&&r.body.sharedDraft.text==='原生语音尾包');
    r=await post('draft',{source:'page',text:'最终手工输入'});
    check('manual page typing accepted after native finishing idle',r.body.sharedDraft.rev===6&&r.body.sharedDraft.text==='最终手工输入'&&r.body.sharedDraft.source==='page');
    const g=(await call('/newmark-newmate')).body,e=(await call('/newmark-newmate/events')).body;
    check('GET and events snapshots agree on closed voice + latest manual draft',g.sharedDraft.rev===6&&g.sharedDraft.text==='最终手工输入'&&g.globalVoice.active===false&&e.sharedDraft.rev===6&&e.globalVoice.phase==='idle');
    check('server source guards both draft settlement and overlay correction',indexSrc.includes("if (source === 'voice' && !voiceDraftWindowOpen()) return snapshotSharedDraft();")&&indexSrc.includes("const applyServerVoiceOverlay = (spoken, { sessionId = '', seq = -1, commit = true } = {}) => {\n    if (!voiceDraftWindowOpen()) return snapshotSharedDraft();"));
    check('server window means recording OR finishing transcription only',indexSrc.includes("const voiceDraftWindowOpen = () => globalInput.voiceActive === true || globalInput.voicePhase === 'transcribing';"));
    check('only a stopping pet-native session is held in transcribing automatically',indexSrc.includes("const wasRecordingNative = globalInput.voiceActive === true && globalInput.voiceSource === 'pet-native';")&&indexSrc.includes("(wasRecordingNative && !phase ? 'transcribing' : 'idle')"));
  }finally{for(const d of timers){try{d();}catch{}}try{fs.rmSync(root,{recursive:true,force:true});}catch{}}
}

console.log('PASS '+passed+' NewMate page voice-input settlement gates');
