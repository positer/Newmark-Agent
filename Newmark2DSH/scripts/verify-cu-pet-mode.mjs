import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { writeDesktopPetMode } from '../packages/newmark-core/components/computeruse/lib/desktop-pet.js';

const dir=fs.mkdtempSync(path.join(os.tmpdir(),'nm-pet-mode-test-'));
const file=path.join(dir,'mode.json'); fs.writeFileSync(file,JSON.stringify({old:true}));
function locker(ms){
 const child=spawn('pwsh',['-NoProfile','-NonInteractive','-Command',"$s=[System.IO.File]::Open('"+file+"',[System.IO.FileMode]::Open,[System.IO.FileAccess]::ReadWrite,[System.IO.FileShare]::None); [Console]::Out.WriteLine('LOCKED'); [Console]::Out.Flush(); Start-Sleep -Milliseconds "+ms+"; $s.Dispose()"],{stdio:['ignore','pipe','pipe'],windowsHide:true});
 let output=''; child.stdout.on('data',d=>output+=d);
 return {child,ready:new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(Error('lock helper did not start '+output)),5000); const poll=setInterval(()=>{if(output.includes('LOCKED')){clearInterval(poll);clearTimeout(timer);resolve();}},10); child.once('error',reject);})};
}
// 1: a short exclusive reader holding mode.json must not lose the update or throw.
let lock=await locker(180); await lock.ready; const t0=performance.now(); let ok=writeDesktopPetMode(file,{cu:true,stamp:1}); const waited=Math.round(performance.now()-t0);
await new Promise(r=>lock.child.once('exit',r));
assert.equal(ok,true); assert.deepEqual(JSON.parse(fs.readFileSync(file,'utf8')),{cu:true,stamp:1});
const leftovers=fs.readdirSync(dir).filter(n=>n.includes('.tmp-')); assert.deepEqual(leftovers,[]);
// 2: a reader that outlives the retry budget yields false, never an exception, and keeps old JSON intact.
const before=fs.readFileSync(file,'utf8'); lock=await locker(900); await lock.ready; const t1=performance.now(); let second; let threw=null; try{second=writeDesktopPetMode(file,{cu:false,stamp:2});}catch(e){threw=e} const blocked=Math.round(performance.now()-t1);
assert.equal(threw,null); assert.equal(second,false);
await new Promise(r=>lock.child.once('exit',r));
assert.equal(fs.readFileSync(file,'utf8'),before);
// 3: after the long reader leaves, the next update succeeds with no lingering temp file.
assert.equal(writeDesktopPetMode(file,{cu:true,stamp:3}),true); assert.deepEqual(JSON.parse(fs.readFileSync(file,'utf8')),{cu:true,stamp:3}); assert.deepEqual(fs.readdirSync(dir).filter(n=>n.includes('.tmp-')),[]);
fs.rmSync(dir,{recursive:true,force:true});
console.log(JSON.stringify({pass:true,short_lock_ms:waited,long_lock_returned_ms:blocked,nonthrowing:true,atomic:true,leftovers:[]}));
