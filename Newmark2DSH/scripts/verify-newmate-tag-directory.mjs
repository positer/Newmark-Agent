import { memoryDelta } from '../packages/newmark-core/components/newmate/lib/memory-delta.js';
import assert from 'node:assert/strict';
import fs, { mkdtempSync } from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import crypto from 'node:crypto';
import { MemoryLabStore } from '../packages/newmark-core/components/memorylab/lib/memory-store.js';
import { createMemoryContext, memoryRows } from '../packages/newmark-core/components/newmate/lib/memory-context.js';
import { createNewMate } from '../packages/newmark-core/components/newmate/component.js';
import { hostTools } from './lib/host-call.mjs';
let passed=0; const check=(name,cond,detail='')=>{assert.ok(cond,name+(detail?': '+detail:''));passed++;console.log('ok '+passed+' - '+name);};
const digest=p=>crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
const tmp=mkdtempSync(path.join(os.tmpdir(),'nm-tag-directory-')); const corruptRoot=mkdtempSync(path.join(os.tmpdir(),'nm-tag-corrupt-')); const now=1797331000000;
try{
 const store=new MemoryLabStore(tmp); const indexPath=path.join(tmp,'Memory Lab','index.json');
 const missing=store.tagDirectory();
 check('missing index reports an empty complete directory without creating files',missing.ok&&missing.readOnly&&missing.status==='missing'&&missing.count===0&&missing.names.length===0&&!fs.existsSync(indexPath));
 const reader=createMemoryContext(tmp,()=>now,{toolSchemas:()=>({schemas:[],names:[]})}); const empty=reader();
 check('empty store injects a complete empty tagDirectory into prefix',empty.tagDirectory.complete===true&&empty.tagDirectory.status==='missing'&&empty.tagDirectory.count===0&&empty.tagDirectory.names.length===0&&empty.prefix.includes('"tagDirectory":{"complete":true,"status":"missing","count":0,"names":[]}')&&!fs.existsSync(indexPath));
 const secretRa='ZZ_TAGDIR_BODY_ALPHA_731'; const secretNameA='ZZ_TAGDIR_NAME_ALPHA_731'; const secretDescA='ZZ_TAGDIR_DESC_ALPHA_731';
 store.update({name:secretNameA,description:secretDescA,tags:['#单测标签'],content:secretRa,reason:'tag directory gate A',source:'verify-newmate-tag-directory'});
 store.update({name:'ZZ_TAGDIR_NAME_BETA_731',description:'ZZ_TAGDIR_DESC_BETA_731',tags:['#另一个标签'],tagPaths:[['#研究','#新方法','#子方法']],content:'ZZ_TAGDIR_BODY_BETA_731',reason:'tag directory gate B',source:'verify-newmate-tag-directory'});
 const normalized=store.loadIndex().index; const expected=Object.keys(normalized.tags).sort();
 const dir=store.tagDirectory();
 check('tagDirectory returns every canonical tag name in the whole normalized tree, sorted and unique',dir.ok&&dir.readOnly&&dir.status==='ok'&&dir.count===expected.length&&JSON.stringify(dir.names)===JSON.stringify(expected)&&new Set(dir.names).size===dir.names.length&&dir.names.every(n=>n.startsWith('#'))&&dir.names.every((n,i)=>i===0||dir.names[i-1]<n));
 check('directory includes roots, intermediate tags and leaves rather than only roots or only leaves',expected.length>=4&&dir.names.includes('#单测标签')&&dir.names.includes('#research')&&dir.names.includes('#新方法')&&dir.names.includes('#子方法'));
 check('directory object carries names only, never bodies, descriptions, component names, slugs or counts per tag',JSON.stringify(Object.keys(dir).sort())==='["count","names","ok","readOnly","status"]'&&!/ZZ_TAGDIR_(BODY|DESC|NAME)|components|description/.test(JSON.stringify(dir)));
 const beforeHash=digest(indexPath); store.tagDirectory();store.tagDirectory(); check('reading the directory does not mutate the MemoryLab index',digest(indexPath)===beforeHash);
 const mem=reader(); const pre=mem.prefix;
 check('memory prefix embeds the exact directory and every tag name',JSON.stringify(mem.tagDirectory)===JSON.stringify({complete:true,status:'ok',count:expected.length,names:expected})&&pre.includes('"tagDirectory":'+JSON.stringify(mem.tagDirectory))&&expected.every(n=>pre.includes(n))&&JSON.stringify(memoryRows(mem).tagDirectory)===JSON.stringify(mem.tagDirectory));
 check('bootstrap contains no memory body, component name or description',!/ZZ_TAGDIR_(BODY|DESC|NAME)/.test(pre));
 check('bootstrap teaches tool-free discovery then direct passage retrieval and read',pre.includes('无需调用 memory_lab_root_tags 或 memory_lab_subtag_tree')&&pre.includes('memory_lab_query(mode=rag)')&&pre.includes('memory_lab_read')&&pre.includes('不需要为了枚举某标签下的组件或数量')&&pre.includes('complete=false')&&pre.indexOf('tagDirectory：')>pre.indexOf('shortMemory：'));
 const again=reader(); check('unchanged tag directory and memory return the exact cached context',again===mem&&again.cacheHits()===1);
 const bodyOnly=store.update({name:secretNameA,description:secretDescA,tags:['#单测标签'],content:'ZZ_TAGDIR_BODY_ALPHA_NEW_731',reason:'tag directory gate body-only',source:'verify-newmate-tag-directory'});
 check('changed memory body without changed tag names does not churn the tag directory cache',bodyOnly&&reader()===mem);
 store.update({name:'ZZ_TAGDIR_NAME_GAMMA_731',description:'hidden gamma',tags:['#新增标签'],content:'ZZ_TAGDIR_BODY_GAMMA_731',reason:'tag directory gate C',source:'verify-newmate-tag-directory'});
 const fresh=reader(); check('a newly created long-term tag invalidates prefix cache and appears without exposing its body',fresh!==mem&&fresh.key!==mem.key&&fresh.tagDirectory.names.includes('#新增标签')&&fresh.prefix.includes('#新增标签')&&!fresh.prefix.includes('ZZ_TAGDIR_BODY_GAMMA_731')&&!mem.tagDirectory.names.includes('#新增标签'));
 const mate=createNewMate({root:tmp,now:()=>now,agents:()=>null,tools:hostTools(async()=>({isError:false,value:{}}))});
 try{const pub=mate.memoryContext();const snapshot=JSON.stringify(pub.tagDirectory);check('public initialization payload exposes tagDirectory to callers',JSON.stringify(pub.tagDirectory)===JSON.stringify(fresh.tagDirectory));pub.tagDirectory.names.push('#mutated');pub.tagDirectory.names.reverse();check('public inspection returns a clone and cannot mutate the cached directory',JSON.stringify(mate.memoryContext().tagDirectory)===snapshot);check('public payload adds no body or component fields',JSON.stringify(pub.tagDirectory).includes('#新增标签')&&!Object.hasOwn(pub.tagDirectory,'components')&&!JSON.stringify(pub).includes('ZZ_TAGDIR_BODY_GAMMA_731'));}finally{mate.stop();}
 // Unreadable index: explicitly incomplete, no invented names, no throw, no rewriting evidence.
 fs.mkdirSync(path.join(corruptRoot,'Memory Lab'),{recursive:true});const badPath=path.join(corruptRoot,'Memory Lab','index.json');fs.writeFileSync(badPath,'{broken-json');const badStore=new MemoryLabStore(corruptRoot).tagDirectory();
 check('unreadable index yields ok:false, status:error and no names',badStore.ok===false&&badStore.readOnly===true&&badStore.status==='error'&&badStore.count===0&&badStore.names.length===0&&typeof badStore.error==='object');
 const badCtx=createMemoryContext(corruptRoot,()=>now,{toolSchemas:()=>({schemas:[],names:[]})})(),badPre=badCtx.prefix;
 check('unreadable directory is explicitly incomplete in prompt, not falsely empty',badCtx.tagDirectory.complete===false&&badCtx.tagDirectory.status==='error'&&badCtx.tagDirectory.count===0&&badCtx.tagDirectory.names.length===0&&badPre.includes('"tagDirectory":{"complete":false,"status":"error","count":0,"names":[]}')&&fs.readFileSync(badPath,'utf8')==='{broken-json');
 const throwing=createMemoryContext(tmp,()=>now,{toolSchemas:()=>({schemas:[],names:[]}),tagDirectory:()=>{throw Error('reader offline')}})();
 check('a throwing directory reader degrades to incomplete metadata without failing native memory context',throwing.tagDirectory.complete===false&&throwing.tagDirectory.status==='error'&&Array.isArray(throwing.shortMemory)&&Boolean(throwing.longTermMemory)&&throwing.prefix.includes('"status":"error"'));
 const huge=Array.from({length:4017},(_,i)=>'#T'+String(i).padStart(5,'0'));
 const largeRoot=path.join(tmp,'large');
 const largeStore=new MemoryLabStore(largeRoot);
 fs.mkdirSync(largeStore.root,{recursive:true});
 fs.writeFileSync(largeStore.indexPath,JSON.stringify({version:2,
   tags:Object.fromEntries(huge.map(name=>[name,{}])),
   components:huge.map((tag,i)=>({slug:'sample-'+i,name:'sample-'+i,tags:[tag]}))}));
 const large=createMemoryContext(largeRoot,()=>now,{toolSchemas:()=>({schemas:[],names:[]})})();
 check('no 4000-name cut in the actual persona prefix',large.tagDirectory.complete&&large.tagDirectory.count===huge.length&&large.prefix.includes(JSON.stringify(huge)));
 const delta=memoryDelta(large,mem,{}).content[0].text;
 check('cached-prefix sweep replaces the directory and drops deleted tags',delta.includes('"key":"tagDirectory","value":'+JSON.stringify(mem.tagDirectory))&&!delta.includes('#T04016'));
 fs.writeFileSync(badPath+'.bak',JSON.stringify(normalized));
 check('persona read never repairs a broken index from backup',new MemoryLabStore(corruptRoot).tagDirectory().status==='error'&&fs.readFileSync(badPath,'utf8')==='{broken-json');
 const raw=fs.readFileSync(indexPath,'utf8'),mtime=fs.statSync(indexPath).mtime;
 store.tagDirectory().names.splice(0);
 check('warm directory returns independent arrays',store.tagDirectory().names.length>0);
 fs.writeFileSync(indexPath,raw.replaceAll('新增标签','改名标签'));
 fs.utimesSync(indexPath,mtime,mtime);
 const changed=reader();
 check('same-size rename invalidates the cached prefix',changed.tagDirectory.names.includes('#改名标签')&&!changed.tagDirectory.names.includes('#新增标签'));
}finally{fs.rmSync(tmp,{recursive:true,force:true});fs.rmSync(corruptRoot,{recursive:true,force:true});}
console.log('PASS '+passed+' NewMate tag-directory metadata checks');