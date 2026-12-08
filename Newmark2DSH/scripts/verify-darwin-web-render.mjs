/** Real client.js + React DOM browser rendering. Host/model endpoints are explicit fixtures. */
import fs from 'node:fs';import path from 'node:path';import http from 'node:http';import {createRequire} from 'node:module';import {fileURLToPath} from 'node:url';import assert from 'node:assert/strict';
const dependency=process.env.NEWMARK_WEB_DEPS;if(!dependency)throw Error('Isolated browser dependencies directory required');const require=createRequire(path.join(dependency,'package.json')),{chromium,webkit}=require('playwright');
const engineFilter=process.env.NEWMARK_WEB_ENGINE, executablePath=process.env.NEWMARK_WEB_EXECUTABLE;
const engines=Object.entries({chromium,webkit}).filter(([name])=>!engineFilter||name===engineFilter);
assert.ok(engines.length,'Unknown NEWMARK_WEB_ENGINE');
const interactiveOnly=process.env.NEWMARK_WEB_CHECK==='interactive';
const scrollOnly=process.env.NEWMARK_WEB_CHECK==='scroll';
const sourceOnly=process.env.NEWMARK_WEB_CHECK==='source';
const sourceRoot=fs.existsSync(fileURLToPath(new URL('../packages/newmark-core/client.js',import.meta.url)))?fileURLToPath(new URL('../packages/newmark-core/',import.meta.url)):fileURLToPath(new URL('../',import.meta.url)),evidence=process.env.NEWMARK_EVIDENCE_DIR;fs.mkdirSync(evidence,{recursive:true});
const checks=[],requests=[],stamp=Date.now(),html='<h2>计划小卡片</h2><button id="count" onclick="this.textContent=String(Number(this.textContent)+1)">0</button><label>完成度<input type="range" value="30"></label><canvas width="50" height="50"></canvas><script>const canvas=document.querySelector("canvas").getContext("2d");let frames=0;function draw(){canvas.fillRect(frames%50,0,1,1);if(++frames%3===0)parent.postMessage("fixture-frame","*");requestAnimationFrame(draw)}requestAnimationFrame(draw);setInterval(()=>parent.postMessage("fixture-timer","*"),40)</script>';
let state={ok:true,activeThreadId:'current',settings:{companion:false,pace:'balanced'},tasks:[],threads:[{id:'current',title:'当前对话',updated:stamp},{id:'past',title:'历史只读样例',updated:stamp-86400000}],messages:[{id:'u',threadId:'current',role:'user',at:stamp,text:'一起安排今天'},{id:'a',threadId:'current',role:'assistant',at:stamp,text:'先完成最重要的一件事。\n\n[计划.md](/tmp/newmark-fixture-plan.md)\n[附件](/tmp/newmark-fixture.bin)\n\n```html\n'+html+'\n```'},{id:'past-u',threadId:'past',role:'user',at:stamp-86400000,text:'历史内容'}],interaction:{running:false}};
const scrollHistory=Array.from({length:170},(_,index)=>({id:'scroll-'+index,threadId:'current',role:'user',at:stamp+index,text:'滚动夹具 '+index+'\n'+('一段可辨认的历史记录。\n'.repeat(5))}));
const sourceFixtureState={
  ok:true,
  activeThreadId:'current',
  settings:{companion:false,pace:'balanced'},
  tasks:[],
  threads:[{id:'current',title:'当前对话',updated:stamp}],
  messageSources:{
    version:1,
    sources:[
      {id:'proactive_self_activation',label:'主动自激活',kind:'automatic',displayInPage:false,aliases:['self_activation','forced_proactive','measurement','proactive','auto']},
      {id:'chat_input',label:'聊天输入',kind:'user',displayInPage:true,aliases:['page','web','chat','user_chat','ui']},
      {id:'wechat_clawbot',label:'微信 ClawBot',kind:'user',displayInPage:true,aliases:['wechat','clawbot','wechat-clawbot','wx']},
      {id:'feishu_bot',label:'飞书机器人',kind:'user',displayInPage:true,aliases:['feishu']},
    ],
  },
  messages:[
    {id:'src-legacy',threadId:'current',role:'user',at:stamp-5000,text:'历史无来源消息'},
    {id:'src-chat',threadId:'current',role:'user',source:'chat_input',at:stamp-4000,text:'来自页面聊天框'},
    {id:'src-wechat',threadId:'current',role:'user',source:'wechat_clawbot',at:stamp-3000,text:'来自微信 ClawBot'},
    {id:'src-feishu',threadId:'current',role:'user',source:'feishu_bot',at:stamp-2000,text:'来自注册的飞书渠道'},
    {id:'src-discord',threadId:'current',role:'user',source:'discord_dm',sourceLabel:'Discord',at:stamp-1000,text:'来自未注册的未来渠道'},
    {id:'src-proactive-hidden',threadId:'current',role:'user',source:'proactive_self_activation',at:stamp-500,text:'自激活防御样本'},
    {id:'src-assistant-auto',threadId:'current',role:'assistant',proactive:true,autonomous:true,source:'proactive_self_activation',at:stamp-200,text:'主动提醒正文'},
  ],
  interaction:{running:false},
};
const boot=`window.__NEWMARK_CORE__={platform:'darwin',components:{memoryLab:false,computerUse:true,newMate:true}};window.__NEWMARK_NEWMATE__={};window.__ModuleLoader__={load(spec){window.clientSpec=spec;}};window.previewActivity={frame:0,timer:0};window.addEventListener('message',e=>{if(e.data==='fixture-frame')previewActivity.frame++;if(e.data==='fixture-timer')previewActivity.timer++});`;
const mount=`const seats=[];const plugin=clientSpec.factory(n=>{if(n==='react')return React;throw Error('Optional host module unavailable: '+n)});const nativeFixture={options:{key:'fixture-native'},component:props=>{props.useStore(v=>v);return React.createElement('div',{'data-native-fixture':''},props.content.text)}};plugin.apply({effect:cb=>cb(),get:name=>name==='documentPreviews'?{candidates:path=>path.endsWith('.md')?[{id:'fixture-native',loading:'text-pages'}]:[]}:undefined,slots:{inject:(name,cb)=>{seats.push(cb());return()=>{}},register:(options,Component)=>({options,Component}),entries:()=>[nativeFixture]}});const entry=seats.find(e=>e.options.key==='newmate');if(!entry)throw Error('Missing NewMate main seat');ReactDOM.createRoot(document.getElementById('root')).render(React.createElement(entry.Component));`;
const server=http.createServer(async(req,res)=>{const url=new URL(req.url,'http://localhost');let data;
 if(url.pathname==='/react.js')data=fs.readFileSync(path.join(path.dirname(require.resolve('react/package.json')),'umd/react.development.js'));
 else if(url.pathname==='/react-dom.js')data=fs.readFileSync(path.join(path.dirname(require.resolve('react-dom/package.json')),'umd/react-dom.development.js'));
 else if(url.pathname==='/client.js')data=fs.readFileSync(path.join(sourceRoot,'client.js'));
 else if(url.pathname==='/newmark-newmate/avatar.png'){res.setHeader('content-type','image/png');data=fs.readFileSync(path.join(sourceRoot,'components/computeruse/assets/desktop-pet.png'));}
 else if(url.pathname==='/newmark-newmate/events'){res.setHeader('content-type','application/json');data=JSON.stringify({openChat:{id:''}});}
 else if(url.pathname==='/newmark-newmate'){let response=state;if(req.method==='POST'){let b='';for await(const chunk of req)b+=chunk;const body=JSON.parse(b);requests.push(body);if(body.action==='settings')state.settings={...state.settings,...body.settings};if(body.action==='chat'){const created={id:'srv-'+Date.now(),threadId:'current',role:'user',source:'chat_input',at:Date.now(),text:body.text};state.messages=[...state.messages,created];response={ok:true,id:'task-srv',mode:'start',inputId:created.id,message:created,source:'chat_input'};}if(body.action==='file-target')response={ok:true,path:body.path};if(body.action==='file-content')response={ok:true,data:Buffer.from('原生注册槽位测试').toString('base64'),version:'fixture-1'};}res.setHeader('content-type','application/json');data=JSON.stringify(response);}
 else{res.setHeader('content-type','text/html');data=`<!doctype html><html><head><meta charset="utf-8"><style>html,body,#root{height:100%;margin:0}body{font:14px system-ui;background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary)}:root{--dsw-alias-bg-base:#141414;--dsw-alias-bg-elevated:#252525;--dsw-alias-bg-layer-2:#202020;--dsw-alias-label-primary:#eee;--dsw-alias-label-secondary:#aaa;--dsw-alias-border-secondary:#444;--dsw-alias-border-primary:#555;--dsw-alias-brand-primary:#548bea}html.light{--dsw-alias-bg-base:#fff;--dsw-alias-bg-elevated:#f3f3f3;--dsw-alias-bg-layer-2:#f9f9f9;--dsw-alias-label-primary:#222;--dsw-alias-label-secondary:#555;--dsw-alias-border-secondary:#ddd;--dsw-alias-border-primary:#ccc}</style></head><body><div id="root"></div><script>${boot}</script><script src="/react.js"></script><script src="/react-dom.js"></script><script src="/client.js"></script><script>${mount}</script></body></html>`;}
 res.end(data);
});await new Promise(r=>server.listen(0,'127.0.0.1',r));const url='http://127.0.0.1:'+server.address().port;
function pass(name){checks.push(name);console.log('PASS '+name);fs.writeFileSync(path.join(evidence,'web-checks.json'),JSON.stringify(checks,null,2));}
async function verifyTimeline(page,name){
  const feed=page.locator('.nm-feed');
  const atBottom=()=>page.waitForFunction(()=>{
    const node=document.querySelector('.nm-feed');
    return node?.clientHeight>0&&node.scrollHeight>node.clientHeight&&node.scrollHeight-node.scrollTop-node.clientHeight<=2;
  },null,{timeout:4000});
  const backToBottom=page.getByRole('button',{name:'回到底部',exact:true});
  await feed.getByText('滚动夹具 169', {exact:false}).waitFor();
  await atBottom();
  assert.equal(await backToBottom.count(),0);
  pass(name+' long history opens at the latest message');

  await page.getByRole('button',{name:'Newmark 插件设置'}).click();
  await feed.waitFor({state:'detached'});
  await page.getByRole('button',{name:'返回 NewMate',exact:true}).click();
  await atBottom();
  pass(name+' returning from settings resets the remounted timeline to its bottom');

  state.messages=[...scrollHistory.slice(0,-1),{...scrollHistory.at(-1),text:'滚动夹具尾条扩展\n'+('补充同一条消息的内容\n'.repeat(75))}];
  await feed.getByText('滚动夹具尾条扩展',{exact:false}).waitFor();
  await atBottom();
  pass(name+' content growing at the same message count stays pinned to bottom');

  await feed.evaluate(node=>{node.scrollTop-=900;});
  await backToBottom.waitFor();
  const getAnchor=top=>feed.evaluate((node,scrollTop)=>{
    if(scrollTop!==null)node.scrollTop=scrollTop;
    const edge=node.getBoundingClientRect().top;
    const entry=[...node.querySelectorAll('article')].find(row=>row.getBoundingClientRect().bottom>edge);
    return {text:entry.querySelector('.nm-message-body').textContent,offset:entry.getBoundingClientRect().top-edge};
  },top);
  const checkAnchor=async(anchor,label)=>{
    const offset=await feed.evaluate((node,text)=>[...node.querySelectorAll('article')].find(row=>row.querySelector('.nm-message-body').textContent===text).getBoundingClientRect().top-node.getBoundingClientRect().top,anchor.text);
    assert.ok(Math.abs(offset-anchor.offset)<3,`${label} moved reading anchor by ${offset-anchor.offset}px`);
  };
  const reading=await getAnchor(null);
  state.messages=[...state.messages,{...scrollHistory.at(-1),id:'next',at:stamp+200,text:'用户翻阅时收到的新消息'}];
  await feed.getByText('用户翻阅时收到的新消息').waitFor();
  await checkAnchor(reading,'incoming message');
  pass(name+' new messages do not pull a reader back from history');

  const anchor=await getAnchor(75);
  await feed.getByText('滚动夹具 40',{exact:false}).waitFor();
  await checkAnchor(anchor,'prepend');
  pass(name+' prepend preserves the visible history anchor');

  await page.evaluate(()=>window.dispatchEvent(new CustomEvent('newmark-newmate-open-chat')));
  await atBottom();
  assert.equal(await backToBottom.count(),0);
  pass(name+' an explicit return to an already mounted conversation opens at bottom');

  await page.setViewportSize({width:1000,height:690});
  await atBottom();
  await feed.evaluate(node=>{node.scrollTop-=950;});
  await backToBottom.click();
  await atBottom();
  assert.equal(await backToBottom.count(),0);
  pass(name+' viewport changes and the explicit jump keep the viewport at bottom');
}
async function verifySources(page,name){
  const feed=page.locator('.nm-feed');
  await feed.getByText('来自页面聊天框').waitFor();
  const row=text=>feed.locator('article').filter({hasText:text});
  assert.equal(await row('来自页面聊天框').locator('.nm-source[data-source="chat_input"]').innerText(),'聊天输入');
  assert.equal(await row('来自微信 ClawBot').locator('.nm-source[data-source="wechat_clawbot"]').innerText(),'微信 ClawBot');
  assert.equal(await row('来自注册的飞书渠道').locator('.nm-source[data-source="feishu_bot"]').innerText(),'飞书机器人');
  assert.equal(await row('来自未注册的未来渠道').locator('.nm-source[data-source="discord_dm"]').innerText(),'Discord');
  assert.equal(await row('自激活防御样本').locator('.nm-source').count(),0);
  assert.equal(await row('历史无来源消息').locator('.nm-source').count(),0);
  assert.equal(await row('主动提醒正文').locator('.nm-source').count(),0);
  pass(name+' message source badges render for all input channels and stay hidden for proactive/legacy');

  await page.locator('.nm-composer textarea').fill('实时发送测试');
  await page.locator('.nm-send').click();
  await row('实时发送测试').locator('.nm-source[data-source="chat_input"]').waitFor();
  assert.equal(await row('实时发送测试').locator('.nm-source[data-source="chat_input"]').innerText(),'聊天输入');
  pass(name+' optimistic and server-reconciled chat_input message displays source badge');
}
try{for(const [name,engine] of engines){state.settings.companion=false;if(scrollOnly)state.messages=scrollHistory;if(sourceOnly)state=structuredClone(sourceFixtureState);const browser=await engine.launch(executablePath?{executablePath}:{});try{const page=await browser.newPage({viewport:{width:1280,height:900}}),errors=[];page.on('pageerror',e=>errors.push(e.message));await page.goto(url);await page.locator('.nm-composer textarea').waitFor();
 if(scrollOnly){await verifyTimeline(page,name);assert.deepEqual(errors,[]);continue;}
 if(sourceOnly){await verifySources(page,name);assert.deepEqual(errors,[]);continue;}
 const currentUser=page.locator('.nm-message.user').filter({hasText:'一起安排今天'});
 assert.equal((await currentUser.locator('.nm-message-label').innerText()).trim(),new Date(stamp).toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit',hour12:false}));assert.equal(await currentUser.locator('.nm-avatar').count(),0);pass(name+' actual user label time only');
 const card=page.locator('.nm-inline-ui'),iframe=card.locator('iframe'),expand=card.getByRole('button',{name:'展开',exact:true}),sourceButton=card.getByRole('button',{name:'源码',exact:true});
 await expand.waitFor();
 assert.equal(await iframe.count(),0,'the collapsed card must not mount an iframe');
 assert.deepEqual(await page.evaluate(()=>previewActivity),{frame:0,timer:0});
 await sourceButton.click();
 assert.match(await card.locator('pre').innerText(),/计划小卡片/);
 assert.equal(await iframe.count(),0);
 assert.equal(await card.getByRole('button',{name:'复制代码'}).count(),1);
 await card.getByRole('button',{name:'隐藏源码'}).click();
 pass(name+' collapsed preview starts idle and exposes source without executing it');
 await expand.click();
 await page.waitForFunction(()=>previewActivity.frame>1&&previewActivity.timer>1);
 const frame=page.frameLocator('.nm-inline-ui iframe');await frame.locator('#count').click();assert.equal(await frame.locator('#count').innerText(),'1');assert.equal(await page.locator('.nm-preview').count(),0);pass(name+' generated UI executes inline without side panel');
 assert.equal(await page.locator('.nm-inline-ui iframe').getAttribute('sandbox'),'allow-scripts');const inaccessible=await page.locator('.nm-inline-ui iframe').evaluate(node=>{try{return node.contentWindow.document.body!==null}catch{return false}});assert.equal(inaccessible,false);pass(name+' iframe origin isolation');
 const previousFrame=await (await iframe.elementHandle()).contentFrame();
 await sourceButton.click();
 const collapse=card.getByRole('button',{name:'收起',exact:true});
 assert.equal(await collapse.getAttribute('aria-expanded'),'true');
 await collapse.click();
 await iframe.waitFor({state:'detached'});
 assert.equal(previousFrame.isDetached(),true);
 assert.equal(await card.locator('pre').count(),0);
 assert.equal(await expand.getAttribute('aria-expanded'),'false');
 await page.waitForTimeout(150); // Allow already queued postMessage tasks to settle.
 const stopped=await page.evaluate(()=>({...previewActivity}));
 await page.waitForTimeout(300);
 assert.deepEqual(await page.evaluate(()=>previewActivity),stopped);
 pass(name+' collapse detaches the frame and stops both the timer and canvas animation');
 await expand.click();
 await frame.locator('#count').waitFor();
 assert.equal(await frame.locator('#count').innerText(),'0');
 await page.waitForFunction(previous=>previewActivity.frame>previous.frame&&previewActivity.timer>previous.timer,stopped);
 await collapse.click();
 await iframe.waitFor({state:'detached'});
 pass(name+' re-open mounts a fresh frame that can be stopped again');
 if(interactiveOnly){assert.deepEqual(errors,[]);continue;}
 await expand.click();
 await frame.locator('#count').waitFor();
 for(const light of [false,true]){await page.evaluate(light=>document.documentElement.classList.toggle('light',light),light);for(const width of [1280,760]){await page.setViewportSize({width,height:900});await page.screenshot({path:path.join(evidence,'newmate-'+name+'-'+(light?'light':'dark')+'-'+width+'.png')});const geometry=await page.locator('.nm-composer').evaluate(form=>{const f=form.getBoundingClientRect(),b=form.querySelector('button[type=submit]').getBoundingClientRect();return{right:f.right-b.right,bottom:f.bottom-b.bottom,overflow:document.documentElement.scrollWidth>innerWidth}});assert(geometry.right<40&&geometry.right>=0&&!geometry.overflow,JSON.stringify(geometry));pass(name+' '+(light?'light':'dark')+' '+width+' composer geometry');}}
 await page.setViewportSize({width:1280,height:900});const button=page.getByRole('switch');const before=await page.locator('.nm-send').boundingBox();await button.click();await page.waitForFunction(()=>document.querySelector('[role=switch]').getAttribute('aria-checked')==='true');const after=await page.locator('.nm-send').boundingBox();assert(Math.abs(before.x-after.x)<1);pass(name+' companion toggle does not displace send button');
 assert.equal(await page.locator('.nm-feed').getByText('历史内容',{exact:true}).count(),1);assert.equal(await page.locator('.nm-composer textarea').isEditable(),true);pass(name+' history remains in the unified timeline with an editable composer');
 await page.locator('.nm-file-link').filter({hasText:'计划.md'}).click();await page.locator('[data-native-fixture]').waitFor();assert.equal(await page.locator('.nm-page .nm-preview [data-native-fixture]').innerText(),'原生注册槽位测试');pass(name+' file preview mounts registered renderer in NewMate itself (host fixture)');await page.screenshot({path:path.join(evidence,'newmate-'+name+'-native-fixture-preview.png')});await page.locator('.nm-preview').getByRole('button',{name:'关闭预览',exact:true}).click();const revealResponse=page.waitForResponse(r=>r.url().endsWith('/newmark-newmate')&&r.request().method()==='POST'&&r.request().postDataJSON().action==='reveal-file');await page.locator('.nm-file-link').filter({hasText:'附件'}).click();await revealResponse;assert(requests.some(r=>r.action==='reveal-file'&&r.path.endsWith('.bin')));pass(name+' unsupported file delegates reveal via host fixture');
 await page.locator('.nm-composer textarea').fill('补充一下');const chatResponse=page.waitForResponse(r=>r.url().endsWith('/newmark-newmate')&&r.request().method()==='POST'&&r.request().postDataJSON().action==='chat');await page.locator('.nm-send').click();await chatResponse;assert(requests.some(r=>r.action==='chat'&&r.text==='补充一下'));pass(name+' actual form dispatch reaches fixture host');assert.deepEqual(errors,[]);pass(name+' no renderer exceptions');
 }finally{await browser.close();}}fs.writeFileSync(path.join(evidence,'web-result.json'),JSON.stringify({ok:true,checks:checks.length,actual_client_source:true,actual_react_dom:true,host_backend:'explicit fixture',actual_dsh_container:false},null,2));}catch(e){fs.writeFileSync(path.join(evidence,'web-failure.txt'),e.stack);throw e;}finally{await new Promise(r=>server.close(r));}
