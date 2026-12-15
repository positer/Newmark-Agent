import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {execFileSync,spawn} from 'node:child_process';
import {once} from 'node:events';
import {fileURLToPath,pathToFileURL} from 'node:url';
import assert from 'node:assert/strict';
import {setTimeout as sleep} from 'node:timers/promises';
const out=path.resolve(process.argv[2]);
fs.mkdirSync(out,{recursive:true});
const pkg=process.env.NEWMARK_TEST_PACKAGE_ROOT || fileURLToPath(new URL('../packages/newmark-core',import.meta.url));
const {captureWindow,stopAll,sparseObservation,runComputerUse}=await import(pathToFileURL(path.join(pkg,'components/computeruse/lib/win32.js')));
const exe=path.join(fs.mkdtempSync(path.join(os.tmpdir(),'nm-dpi-')),'pixel.exe');
execFileSync(path.join(process.env.WINDIR,'Microsoft.NET/Framework64/v4.0.30319/csc.exe'),
  ['/nologo','/out:'+exe,fileURLToPath(new URL('lib/cu-dpi-probe.cs',import.meta.url))],{windowsHide:true});
let failures=0;
try {
  for(const mode of [-1,-4,-2]){
    const child=spawn(exe,[String(mode)],{windowsHide:true,stdio:['pipe','pipe','inherit']});
    const exited=once(child,'exit');
    try {
      const [line]=await once(child.stdout,'data');
      const [handle,...numbers]=String(line).trim().split(' ');
      const [width,height,x,y,cw,ch]=numbers.map(Number);
      const args={handle,processId:child.pid};
      await sleep(180);
      for(const limit of [2048,400]){
        const file=path.join(out,'dpi'+mode+'-'+limit+'.png');
        const shot=await captureWindow({...args,maxWidth:limit,maxHeight:2048,imagePath:file});
        assert.ok(shot.ok,JSON.stringify(shot).slice(0,400));
        const facts={mode,limit,width,height,x,y,cw,ch,actual:[shot.width,shot.height],png:[shot.image_width,shot.image_height],client:shot.image_client_rect};
        fs.writeFileSync(file+'.json',JSON.stringify(facts));
        console.log(JSON.stringify(facts));
        if(shot.width!==width||shot.height!==height)failures++;
      }
      if (mode===-1) {
        const samples={both:[],visual:[]};
        for(let i=0;i<7;i++) for(const observationChannel of ['both','visual']) {
          const start=performance.now();
          const shot=JSON.parse(await runComputerUse({action:'app_observe',mouseMode:'real',windowHandle:handle,observationChannel}));
          if(i)samples[observationChannel].push(Math.round(performance.now()-start));
          assert.equal(shot.ok,true,JSON.stringify(shot).slice(0,350));
          if(shot.frame_id){
            assert.equal(shot.observation_channel,observationChannel);
            assert.equal(shot.image_client_rect.width,cw);
            assert.equal(shot.telemetry.uia_lane,observationChannel==='both'?'uia':null);
            if(observationChannel==='both')assert.ok(!shot.telemetry.uia_error,shot.telemetry.uia_error);
          }
        }
        fs.writeFileSync(path.join(out,'latency.json'),JSON.stringify(samples));
        console.log(samples);
      }
      const sparse=await sparseObservation({...args,windowHandle:handle,sparseWaitMs:0});
      assert.equal(sparse.ok,true,JSON.stringify(sparse).slice(0,300));
    } finally {child.stdin.end();await exited;}
  }
} finally {stopAll();}
assert.equal(failures,0,'window bitmap must match the target DPI window rectangle');
