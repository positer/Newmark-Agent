import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';

const baseline = process.argv.includes('--baseline');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nm-cu-check-'));
process.env.NEWMARK_USER_ROOT = root;
const src = baseline ? path.join(os.homedir(), '.dsh/profiles/desktop/node_modules/newmark2dsh')
  : process.env.NEWMARK_TEST_PACKAGE_ROOT || fileURLToPath(new URL('../packages/newmark-core', import.meta.url));
const core = path.join(root, 'core');
for (const item of ['package.json','lib','components']) {
  fs.cpSync(path.join(src,item),path.join(core,item),{recursive:true,
    filter: file => !['.runtime','node_modules'].includes(path.basename(file))});
}
const load = name => import(pathToFileURL(path.join(core,name)));
const {createComputerUse} = await load('components/computeruse/component.js');
const {withComputerUseOwner} = await load('lib/cu-caller.js');
const backend = await load('components/computeruse/lib/win32.js');
const cu = createComputerUse({ root });
const tool = baseline ? cu.tools(false)[0] : (await load('components/computeruse/lib/mate-desktop.js')).mateDesktopTool(cu.tools(false)[0],process.platform,cu.tools(true)[0]);
const log = path.join(root,'buttons.txt');
const exe = path.join(root,'probe.exe');
fs.writeFileSync(exe+'.cs',`using System;
using System.IO;
using System.Windows.Forms;
class Probe: Form {
  protected override void WndProc(ref Message m) {
    if (m.Msg==513 || m.Msg==516) File.AppendAllText(@"${log}",m.Msg+" ");
    base.WndProc(ref m);
  }
  [STAThread] static void Main(){
    var f = new Probe {Text="NewmarkCuBench",Width=1280,Height=720};
    f.Controls.Add(new Label {Text="ControlProbe"});
    Application.Run(f);
  }
}`);
execFileSync(path.join(process.env.WINDIR,'Microsoft.NET/Framework64/v4.0.30319/csc.exe'),
  ['/nologo','/target:winexe','/out:'+exe,exe+'.cs'],{windowsHide:true});
const call = (action, args={}) => withComputerUseOwner('newmate',()=>tool.execute({action,mouse_mode:'virtual',...args}));
let started=false, real=false;
const callReal = action => call(action,{mouse_mode:'real'});
try {
  if (!baseline) {
    real=(await callReal('takeover_start')).ok;
    assert.ok(real, 'real lease unavailable');
  }
  const start=await call('takeover_start',{desktop:'hidden',launch:'"'+exe+'"'});
  started=start.ok;
  assert.ok(started,JSON.stringify(start).slice(0,900));
  if(!baseline)assert.deepEqual(Object.keys(cu.leaseView().slots).sort(),['real','virtual']);
  let win;
  for(let i=0;i<40&&!win;i++){
    await sleep(150);
    win=(await call('app_list')).applications?.find(w=>w.title==='NewmarkCuBench');
  }
  assert.ok(win,'missing probe');
  const target={window_handle:win.handle};
  if(!baseline){
    const [ordinary]=cu.tools(true);
    const other={agent:{session:{id:'different-session'}}};
    assert.equal((await ordinary.execute({action:'app_observe',...target,owner_id:'newmate'},other)).ok,false);
    assert.equal((await ordinary.execute({action:'takeover_stop'},other)).ok,false);
    assert.equal((await ordinary.execute({action:'takeover_start',mouse_mode:'real'},other)).ok,false);
    assert.equal((await ordinary.execute({action:'mode_report'},other)).held,false);
  }
  const times=[];
  for(let i=0;i<13;i++){
    const t=performance.now();
    const shot=await call('app_observe',{...target,format:'png'});
    if(i)times.push(Math.round(performance.now()-t));
    assert.ok(shot.ok && shot.image_mime==='image/png' && shot.control_count>0,JSON.stringify(shot).slice(0,600));
    assert.equal(fs.statSync(shot.image_path).size,shot.image_bytes);
  }
  const feedback=[];
  for(let round=0;round<(baseline?1:4);round++)for(const button of ['left','right']){
    const start=performance.now();
    const click=await call('app_click',{...target,button,x:0.5,y:0.5,observe_after:!baseline});
    feedback.push(Math.round(performance.now()-start));
    if(!baseline)assert.ok(click.observation_ok && click.image_path && click.control_count>0,JSON.stringify(click).slice(0,450));
    assert.ok(click.ok && click.queued && !click.action_completed,JSON.stringify(click).slice(0,500));
  }
  await sleep(250);
  const buttons=fs.readFileSync(log,'utf8').trim();
  console.log(JSON.stringify({root,baseline,times,buttons,feedback,median:times.toSorted((a,b)=>a-b).slice(5,7).reduce((a,b)=>(a+b)/2)}));
  if(!baseline)assert.equal(buttons,Array(4).fill('513 516').join(' '));
} finally {
  try {
    if(started){
      const end=await call('takeover_stop');
      console.log('teardown',end.ok,end.hidden_desktop?.desktop_gone,end.hidden_desktop?.all_processes_gone);
      assert.ok(end.ok && end.hidden_desktop?.desktop_gone && end.hidden_desktop?.all_processes_gone);
    }
  } finally {
    try {
      if(real){
        const remaining=cu.leaseView();
        const stopped=await callReal('takeover_stop');
        assert.deepEqual(Object.keys(remaining.slots),['real']);
        assert.ok(stopped.ok && stopped.released_mode==='real' && !cu.leaseView().held);
        console.log('dual lease cleanup passed');
      }
    } finally {backend.stopAll();}
  }
}
