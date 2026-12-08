import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import assert from 'node:assert/strict';
import {createNewMate} from '../packages/newmark-core/components/newmate/component.js';
import {durableState} from '../packages/newmark-core/lib/durable-state.js';
import {newMateCalls,createNewMateMcp} from '../packages/newmark-core/components/newmate/lib/mcp.js';
import {hostTools} from './lib/host-call.mjs';
const root=fs.mkdtempSync(path.join(os.tmpdir(),'newmate-todo-')),file=path.join(root,'newMate/state.json');let time=Date.parse('2026-10-13T10:00:00Z'),checks=0,calls=0;const notices=[];
const make=()=>reminderOnly(createNewMate({root,now:()=>time,onNotify:async m=>notices.push(m),tools:{execute(){calls++;throw Error('Reminder must not call a model');}},agents:()=>null}));
function reminderOnly(mate){const add=mate.todoAdd;mate.todoAdd=(input,...rest)=>add({...input,mode:'reminder'},...rest);return mate;}
const change=fn=>{const s=JSON.parse(fs.readFileSync(file));fn(s);fs.writeFileSync(file,JSON.stringify(s));};const check=(name,value)=>{assert(value,name);console.log('ok '+(++checks)+' - '+name);},future=ms=>new Date(time+ms).toISOString();
let mate=make();await mate.configure({companion:true,initiative:false,quietStart:0,quietEnd:0});
check('legacy state gains a durable empty todo list',Array.isArray(mate.state().todos));
for(const input of [{content:'',activateAt:future(1000)},{content:'a',activateAt:'2026-10-14T10:00'},{content:'a',activateAt:new Date(time).toISOString()},{content:'a',activateAt:1},{content:'a',activateAt:'2027-02-30T10:00:00Z'},{content:'a',activateAt:'2027-02-03T25:00:00Z'}])assert.throws(()=>mate.todoAdd(input));check('empty content, missing zone, past time and invalid calendar dates rejected',true);
const tools=newMateCalls(mate),add=tools.find(t=>t.name==='newmate_todo_add'),list=tools.find(t=>t.name==='newmate_todo_list'),cancel=tools.find(t=>t.name==='newmate_todo_cancel');
const scheduled=add.execute({content:'带上证件，准备出发。',activateAt:future(1000)},{agent:{session:{id:'other-conversation'}}}).todo;check('any DSH conversation may create a reminder',scheduled.origin==='dsh-session:other-conversation'&&list.execute().todos.length===1);
await mate.tick();check('future reminder remains pending without model spend',mate.state().todos[0].status==='pending'&&calls===0&&notices.length===0);
time+=1001;mate.presence(true,'reader',1);await Promise.all([mate.tick(),mate.tick(),mate.tick()]);
check('due content is delivered exactly into the protected current thread',mate.state().messages.at(-1).text===scheduled.content&&mate.state().messages.at(-1).threadId==='default'&&mate.state().todos[0].status==='delivered');check('overlapping ticks emit one durable message and one bubble',mate.state().messages.filter(m=>m.todoId===scheduled.id).length===1&&notices.length===1&&calls===0);
assert.throws(()=>cancel.execute({id:scheduled.id}));check('delivered reminders cannot be cancelled or reactivated',true);
mate.stop();mate=make();await mate.tick();check('restart never repeats a delivered message or notification',notices.length===1&&mate.state().messages.filter(m=>m.todoId===scheduled.id).length===1);
const cancelled=mate.todoAdd({content:'不用投递',activateAt:future(1000)}).todo;cancel.execute({id:cancelled.id});time+=2000;await mate.tick();check('cancellation retains audit data without sending',mate.state().todos.find(t=>t.id===cancelled.id).status==='cancelled'&&!mate.state().messages.some(m=>m.todoId===cancelled.id));
const paused=mate.todoAdd({content:'开启后补送',activateAt:future(1000)},undefined,'user').todo;await mate.configure({companion:false});time+=2000;await mate.tick();check('companion off preserves overdue reminder',mate.state().todos.find(t=>t.id===paused.id).status==='pending');check('companion off names its reason instead of waiting silently',mate.state().todos.find(t=>t.id===paused.id).deferred?.code==='companion_off'&&mate.state().todos.find(t=>t.id===paused.id).deferred.reason==='陪伴未开启');await mate.configure({companion:true});await mate.tick();check('enabling companion delivers overdue item once',mate.state().todos.find(t=>t.id===paused.id).status==='delivered');check('delivery clears the deferral record',!mate.state().todos.find(t=>t.id===paused.id).deferred);
const recovered=mate.todoAdd({content:'重启未落盘消息的待办',activateAt:future(1000)}).todo;mate.stop();change(s=>{s.todos.find(t=>t.id===recovered.id).status='delivering';});time+=2000;mate=make();await mate.tick();check('interrupted claim without message safely resumes once',mate.state().todos.find(t=>t.id===recovered.id).status==='delivered'&&mate.state().messages.filter(m=>m.todoId===recovered.id).length===1);
mate.stop();change(s=>{s.todos.find(t=>t.id===recovered.id).status='delivering';});const noticeCount=notices.length;mate=make();await mate.tick();check('crash after message persistence reconciles without repeating bubble',mate.state().todos.find(t=>t.id===recovered.id).status==='delivered'&&notices.length===noticeCount);
change(s=>{s.messages.push({id:'old-user',threadId:s.activeThreadId,role:'user',text:'之前聊过',at:time-2*86400000});s.threads.find(t=>t.id===s.activeThreadId).created=time-2*86400000;s.attention={};s.initiative.lastTopic='work';s.initiative.unanswered=2;});
const oldThread=mate.state().activeThreadId,rotating=mate.todoAdd({content:'新的日程提醒',activateAt:future(1000)}).todo;time+=2000;await mate.tick();check('unified history keeps all todo deliveries in the single default timeline',mate.state().activeThreadId===oldThread&&mate.state().threads.length===1&&mate.state().todos.find(t=>t.id===rotating.id).threadId===oldThread);
const activeThread=mate.state().activeThreadId;change(s=>{s.lastThreadRotation=null;s.threads.find(t=>t.id===activeThread).created=time-2*86400000;s.messages.push({id:'old-2',threadId:activeThread,role:'user',text:'旧话题',at:time-2*86400000});s.attention[activeThread]={draftUntil:time+86400000};});const drafted=mate.todoAdd({content:'保留草稿的提醒',activateAt:future(1000)}).todo;time+=2000;await mate.tick();check('draft attention keeps delivering into unified timeline',mate.state().todos.find(t=>t.id===drafted.id).threadId===activeThread);
const delayed=mate.todoAdd({content:'用户回复结束后提醒',activateAt:future(1000)}).todo;change(s=>{s.tasks.push({id:'pending-chat',kind:'chat',status:'pending',threadId:activeThread,destination:'not-newmate',prompt:'fixture'});});time+=2000;await mate.tick();check('pending user chat takes priority over reminder delivery',mate.state().todos.find(t=>t.id===delayed.id).status==='pending');check('and that wait is named, not silent',mate.state().todos.find(t=>t.id===delayed.id).deferred?.code==='newmate_busy');change(s=>{s.tasks=s.tasks.filter(t=>t.id!=='pending-chat');});await mate.tick();check('due reminder continues after user chat finishes',mate.state().todos.find(t=>t.id===delayed.id).status==='delivered');
// --- the user's rule: a reminder waits only for the companion switch and NewMate's own idle ---
mate.stop();
const isoRoot=fs.mkdtempSync(path.join(os.tmpdir(),'newmate-todo-iso-')),isoFile=path.join(isoRoot,'newMate/state.json');
let isoTime=Date.parse('2026-10-28T06:00:00Z'),isoCalls=0;const isoNotices=[];
const isoEnv={ready:true,readerFocused:false,busy:false,idleMs:120000};
const isoMake=()=>reminderOnly(createNewMate({root:isoRoot,now:()=>isoTime,agents:()=>()=>({}),environment:()=>isoEnv,onNotify:async m=>isoNotices.push(m),tools:{execute(){isoCalls++;throw Error('Reminder must not call a model');}}}));
const isoCheck=(name,value)=>check(name,value);
let iso=isoMake();await iso.configure({companion:true,initiative:false,quietStart:0,quietEnd:0});
const due=()=>new Date(isoTime+1000).toISOString();

// 1) a DSH session running elsewhere is NOT NewMate working: the reminder must go out anyway
isoEnv.busy=true;isoEnv.idleMs=0;isoEnv.readerFocused=true;isoEnv.ready=false;
const busyHost=iso.todoAdd({content:'宿主忙也要发',activateAt:due()}).todo;isoTime+=2000;await iso.tick();
isoCheck('a host session, a reader, an unavailable desktop and a keystroke do not hold a reminder',iso.state().todos.find(t=>t.id===busyHost.id).status==='delivered');
isoCheck('reminder delivery still spends no model call',isoCalls===0&&isoNotices.filter(m=>m.text==='宿主忙也要发').length===1);

// 2) NewMate's own queue does hold it - and says so
isoEnv.busy=false;isoEnv.idleMs=120000;isoEnv.readerFocused=false;isoEnv.ready=true;
const queued=iso.todoAdd({content:'NewMate 自己的队列',activateAt:due()}).todo;
const isoChange=fn=>{const s=JSON.parse(fs.readFileSync(isoFile));fn(s);fs.writeFileSync(isoFile,JSON.stringify(s));};
isoChange(s=>{s.tasks.push({id:'iso-chat',kind:'chat',status:'pending',threadId:s.activeThreadId,destination:'newmate',prompt:'fixture'});});
isoTime+=2000;await iso.tick();
isoCheck('NewMate own pending chat holds the reminder',iso.state().todos.find(t=>t.id===queued.id).status==='pending'&&iso.state().todos.find(t=>t.id===queued.id).deferred?.code==='newmate_busy');
isoChange(s=>{s.tasks=s.tasks.filter(t=>t.id!=='iso-chat');});await iso.tick();
isoCheck('the reminder goes out the moment NewMate is idle again',iso.state().todos.find(t=>t.id===queued.id).status==='delivered'&&iso.state().messages.some(m=>m.todoId===queued.id&&m.text==='NewMate 自己的队列'));
isoCheck('a second reminder inside the 30-minute bubble cooldown is stored but does not pop up',isoNotices.filter(m=>m.text==='NewMate 自己的队列').length===0);

// 3) quiet hours keep the message and only mute the bubble - the reminder is still delivered
const quiet=iso.todoAdd({content:'静默时段照样到账',activateAt:due()}).todo;
{const hour=Number(new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Shanghai',hour:'2-digit',hourCycle:'h23'}).format(new Date(isoTime)));await iso.configure({quietStart:hour*60,quietEnd:((hour+1)%24)*60});}
isoTime+=2000;await iso.tick();
const quietRow=iso.state().todos.find(t=>t.id===quiet.id);
isoCheck('quiet hours do not delay the message itself',quietRow.status==='delivered');
isoCheck('quiet hours still suppress the bubble',isoNotices.filter(m=>m.text==='静默时段照样到账').length===0);
await iso.configure({quietStart:0,quietEnd:0});

// 4) the same rule, in the user's own words (2026-10-29): an item that activates a NewMate
// conversation "应该和 dsh 本体的会话没有任何关系，只需要投递给 newMate 并激活 newMate 的对话即可".
iso.stop();const convRoot=fs.mkdtempSync(path.join(os.tmpdir(),'newmate-todo-conv-'));
const convEnv={ready:false,readerFocused:true,busy:true,idleMs:0};
const conv=createNewMate({root:convRoot,now:()=>isoTime,agents:()=>()=>({}),environment:()=>convEnv,onNotify:async()=>{},tools:hostTools(async()=>({isError:false,value:{ok:true,result:{output:'ok'}}}))});
await conv.configure({companion:true,initiative:false,quietStart:0,quietEnd:0});
const convTodo=conv.todoAdd({content:'激活一轮对话',activateAt:new Date(isoTime+1000).toISOString()}).todo;
isoTime+=2000;await conv.tick();
const convRow=conv.state().todos.find(t=>t.id===convTodo.id);
isoCheck('a host session, a reader, the keyboard and the desktop do not hold an activation',convRow.status!=='pending'&&!convRow.deferred);
isoCheck('the activation is delivered into NewMate and runs one turn',convRow.status==='completed'&&conv.state().messages.some(m=>m.todoId===convTodo.id));
// the ONE thing that still holds it is NewMate's own turn, and the record names it
const convQueued=conv.todoAdd({content:'队列占着时激活',activateAt:new Date(isoTime+1000).toISOString()}).todo;
const convFile=path.join(convRoot,'newMate/state.json');
const convChange=fn=>{const s=JSON.parse(fs.readFileSync(convFile));fn(s);fs.writeFileSync(convFile,JSON.stringify(s));};
convChange(s=>{s.tasks.push({id:'conv-chat',kind:'chat',status:'running',threadId:s.activeThreadId,destination:'newmate',prompt:'fixture'});});
isoTime+=2000;await conv.tick();
const convParked=conv.state().todos.find(t=>t.id===convQueued.id);
isoCheck('NewMate own turn in flight still holds an activation, and says so',convParked.status==='pending'&&convParked.deferred?.code==='newmate_busy'&&convParked.deferred.reason==='NewMate 队列未空');
convChange(s=>{s.tasks.find(t=>t.id==='conv-chat').status='completed';});
await conv.tick();
isoCheck('the activation runs the moment NewMate is idle again',conv.state().todos.find(t=>t.id===convQueued.id).status==='completed');
conv.stop();
mate=make();

const mcp=createNewMateMcp({root,mate});const rpc=await mcp.rpc({jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'newmate_todo_add',arguments:{content:'MCP 外部 Agent',activateAt:future(10000)}}});check('MCP exposes the same reminder creation implementation',rpc.result.structuredContent.todo.content==='MCP 外部 Agent');
check('all scheduled delivery and management spent zero model calls',calls===0);mate.stop();
let self;self=createNewMate({root:path.join(root,'self'),now:()=>time,agents:()=>null,tools:hostTools(async call=>{assert(call.arguments.tools.allow.includes('newmate_todo_add'));newMateCalls(self).find(t=>t.name==='newmate_todo_add').execute({content:'NewMate 创建的待办',activateAt:future(60000)});return{isError:false,value:{ok:true,result:{output:'已经安排好了。'}}};})});self.chat('请安排一个定时提醒');await self.tick();check('NewMate actual dispatch grants reminder creation and reaches the durable store',self.state().todos[0]?.content==='NewMate 创建的待办'&&self.state().messages.at(-1).text==='已经安排好了。');self.stop();

function assertLosslessJson(value, where = '$') {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') return;
  if (typeof value === 'number') {
    assert.ok(Number.isFinite(value) && !Object.is(value, -0), `non-lossless number at ${where}`);
    return;
  }
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) assertLosslessJson(value[i], `${where}[${i}]`);
    return;
  }
  assert.ok(typeof value === 'object', `non-lossless type ${typeof value} at ${where}`);
  for (const [k, v] of Object.entries(value)) {
    assert.notEqual(v, undefined, `undefined property at ${where}.${k}`);
    assertLosslessJson(v, `${where}.${k}`);
  }
}

const ljRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'newmate-todo-lossless-'));
const ljMate = createNewMate({ root: ljRoot, now: () => time, agents: () => null, tools: hostTools(async () => ({ isError: false, value: { ok: true, result: { output: 'ok' } } })) });
const ljCalls = newMateCalls(ljMate);
const ljAdd = ljCalls.find((t) => t.name === 'newmate_todo_add');
const ljList = ljCalls.find((t) => t.name === 'newmate_todo_list');
const ljCancel = ljCalls.find((t) => t.name === 'newmate_todo_cancel');
const addNoExec = ljAdd.execute({ content: '无 execution 创建待办', activateAt: future(120000) });
assertLosslessJson(addNoExec, 'addNoExec');
assert.ok(!Object.hasOwn(addNoExec.todo, 'origin'), 'origin key omitted when execution absent');
const addRepeat = ljAdd.execute({ content: '无指定钟点重复待办', activateAt: future(180000), repeat: { every: 2, unit: 'h' } });
assertLosslessJson(addRepeat, 'addRepeat');
assert.ok(!Object.hasOwn(addRepeat.todo.repeat, 'minuteOfDay'), 'minuteOfDay omitted when unset');
const listOut = ljList.execute();
assertLosslessJson(listOut, 'listOut');
assert.equal(listOut.todos.length, 2);
const cancelOut = ljCancel.execute({ id: addNoExec.todo.id });
assertLosslessJson(cancelOut, 'cancelOut');
check('todo_add/list/cancel outputs are strictly lossless JSON even without execution or clock repeat', true);
ljMate.stop();

const dsStore = durableState(path.join(ljRoot, 'ds-lossless.json'), { items: [] }, { compact: true });
const dsChanged = dsStore.change((s) => { s.items.push({ a: 1, dropMe: undefined, nested: { b: 2, alsoDrop: undefined } }); });
assertLosslessJson(dsChanged, 'dsChanged');
assertLosslessJson(dsStore.read(), 'dsRead');
assertLosslessJson(dsStore.peek(), 'dsPeek');
check('durableState change/read/peek cache matches lossless JSON on disk', !Object.hasOwn(dsStore.peek().items[0], 'dropMe'));
fs.rmSync(ljRoot, { recursive: true, force: true });

console.log('PASS '+checks+' durable todo scheduling, attention, restart and MCP checks');
