import assert from 'node:assert/strict';
import fs from 'node:fs';
import { newMateCalls, NEWMATE_TOOL_DESCRIPTIONS, NEWMATE_WAKE_TASK_DESCRIPTION } from '../packages/newmark-core/components/newmate/lib/mcp.js';

let passed=0; const check=(name,cond,detail='')=>{assert.ok(cond,name+(detail?': '+detail:''));passed++;console.log('ok '+passed+' - '+name);};
const unused=()=>{throw Error('unused');};
const stub={todoAdd:unused,todoList:unused,todoCancel:unused,chat:()=>({ok:true,id:'fixture',mode:'start'}),message:unused,memoryContext:unused,state:()=>({messages:[],tasks:[]}),loopStatus:unused};
const defs=newMateCalls(stub); const by=Object.fromEntries(defs.map(d=>[d.name,d]));
const chat=NEWMATE_TOOL_DESCRIPTIONS.newmate_chat, status=NEWMATE_TOOL_DESCRIPTIONS.newmate_task_status, note=NEWMATE_TOOL_DESCRIPTIONS.newmate_message;
const includesAll=(text,parts)=>parts.every(p=>text.includes(p));

check('shared MCP and host chat/status tools carry the new guidance verbatim', by.newmate_chat.description===chat && by.newmate_task_status.description===status && by.newmate_message.description===note);
check('newmate_chat says it is an explicit, asynchronous conversation with persistent NewMate', includesAll(chat,['persistent NewMate companion','explicitly wants','asynchronous, not a synchronous subagent','returns immediately with {ok,id,mode,...}']));
check('newmate_chat teaches the full request → poll → relay choreography without duplicate send', includesAll(chat,['Keep the returned id','poll newmate_task_status until that task reaches a terminal status','relay the companion','Never resend']));
check('newmate_chat tells DSH to write a self-contained prompt because NewMate has separate context', includesAll(chat,['self-contained message',"NewMate's own conversation","own persona, memory, and history",'cannot see your current transcript']));
check('newmate_chat distinguishes DSH conversation source and forbids inventing source/target args', includesAll(chat,['host records the calling session as origin','"dsh_conversation" ("DSH 对话")','"chat_input"','there is no source or target argument']));
check('newmate_chat separates companion conversation from one-way message and self wake task', includesAll(chat,['one-way notification (newmate_message)','schedule a follow-up into your own DSH conversation (newmate_task)']));
check('newmate_chat exposes only prompt; no model-controlled source/channel/origin fields', Object.keys(by.newmate_chat.parameters.properties).join(',')==='prompt' && by.newmate_chat.parameters.additionalProperties===false && by.newmate_chat.parameters.properties.prompt.description.includes('self-contained') && by.newmate_chat.parameters.properties.prompt.description.includes('cannot see this DSH conversation'));

check('status says exact id, terminal states, polling without resend, and intentional silence', includesAll(status,['exact id','pending, running, completed, failed, paused, or interrupted','source and origin','wait briefly and poll again','do not resend','latest assistant message','noReply:true with an empty messages list','intentionally chose silence, not that the call failed']));
check('status tool schema still only accepts id', Object.keys(by.newmate_task_status.parameters.properties).join(',')==='id' && by.newmate_task_status.parameters.additionalProperties===false);

check('newmate_message is one-way bubble, not companion chat, and not duplicated', includesAll(note,['one-way notification','desktop pet bubble','not a chat with NewMate','yields no companion reply','not a substitute for newmate_chat','explicitly asks','Never send unsolicited capability, permission, or progress reports']));
check('newmate_message retains user text and dedup id schema', Object.keys(by.newmate_message.parameters.properties).join(',')==='text,id,summary,topic' && by.newmate_message.parameters.properties.id.description.includes('dedup'));

check('wake task description is distinct from chat and explains host-bound target and no deletion', includesAll(NEWMATE_WAKE_TASK_DESCRIPTION,['durable follow-up through NewMate','trusted originating DSH conversation','delivered as a user-role follow-up','host identity','cannot be selected with an argument','NOT a message to the NewMate companion (use newmate_chat)','NOT a desktop notice (use newmate_message)','grants no deletion, cancellation, or retargeting permission']));
const index=fs.readFileSync(new URL('../packages/newmark-core/components/newmate/index.js',import.meta.url),'utf8');
check('installed host registration actually wires the shared guidance', index.includes('NEWMATE_WAKE_TASK_DESCRIPTION') && index.includes("description: toolName === 'newmate_task' ? NEWMATE_WAKE_TASK_DESCRIPTION") && index.includes('does not send a message to NewMate'));

const sizes={newmate_chat:chat.length,newmate_task_status:status.length,newmate_message:note.length,newmate_task:NEWMATE_WAKE_TASK_DESCRIPTION.length};
check('guidance stays bounded for every tool', Object.values(sizes).every(n=>n>=250&&n<=1500),JSON.stringify(sizes));
console.log('PASS '+passed+' DSH-facing NewMate tool guidance checks '+JSON.stringify(sizes));
