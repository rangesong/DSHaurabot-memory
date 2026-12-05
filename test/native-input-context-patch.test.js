import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import {createHash,randomUUID} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import {createOwnerInputContextChannel,OWNER_INPUT_CONTEXT_PREFIX} from '../adapters/aurabot/native/input-context.js';
import {OWNER_RUNTIME_CONTEXT_PATCH,patchOwnerRuntimeContext,ownerRuntimeContextSource,ownerRuntimeContextTransforms} from '../scripts/lib/native-input-context-patch.js';
import {extractRuntime} from './helpers/extract-host-runtime.js';
import {nativeInputContextBaseline} from './helpers/native-input-context-baseline.js';
import {testRuntimeRoot,writeTestResult} from '../scripts/lib/test-workspace.js';

const sha=s=>createHash('sha256').update(s).digest('hex');
const host=process.env.AURABOT_SOURCE??'D:/DSH/profiles/desktop/node_modules/dsh-aurabot-qq';
const asar=process.env.DSH_ASAR??'D:/DeepSeek Harness/resources/app.asar';
const available=fs.existsSync(asar);
let sdk;
async function actualSdk(){
 if(!sdk)sdk=(async()=>{
  const dir=fs.mkdtempSync(path.join(testRuntimeRoot(null),'owner-input-sdk-'));
  const runtime=extractRuntime(asar,dir,['@deepseek-ai/dsh-agent-loop','@deepseek-ai/dsh-system-prompt','@deepseek-ai/dsh-agent','@deepseek-ai/dsh-scope']);
  const file=path.join(runtime,'node_modules/@deepseek-ai/dsh-agent-loop/lib/index.js');
  // Expose actual bundled classes for a closed component integration. Their bodies are unmodified.
  fs.appendFileSync(file,'\nexport { ReactLoopInbox, inboxProjectionDefinition, RuntimeContextProjection };\n');
  const load=rel=>import(pathToFileURL(path.join(runtime,'node_modules',rel,'lib/index.js')).href);
  const [cordis,session,prompt,agent,scope,loop]=await Promise.all(['@deepseek-ai/cordis','@deepseek-ai/dsh-session','@deepseek-ai/dsh-system-prompt','@deepseek-ai/dsh-agent','@deepseek-ai/dsh-scope','@deepseek-ai/dsh-agent-loop'].map(load));
  return{...cordis,...session,...prompt,...agent,...scope,...loop};
 })();return sdk;
}
const user=(id,text='SYNTHETIC ORIGINAL OWNER')=>({id,role:'user',source:{kind:'aurabot',speaker:{role:'owner',chat:'private'}},content:[{type:'text',text}]});
async function fixture(t){
 const sdk=await actualSdk(),root=new sdk.Context();t.after(()=>root.fiber.dispose());
 await root.plugin(sdk.SessionStore);await root.plugin(sdk.SystemPrompt,{includeHarnessIdentity:false,includeRuntimeContext:true});
 let parent;await root.plugin({inject:['systemPrompt'],apply(ctx){parent=ctx;}});
 const session=root.sessions.create('synthetic-input-'+Math.random().toString(36).slice(2)),agent={id:session.id,session};
 const scope=sdk.createScope(parent,agent);agent.ctx=scope.ctx;
 let identity='synthetic-persona-1',current=true,inboxState=sdk.inboxProjectionDefinition.init();
 const channel=createOwnerInputContextChannel({identity:()=>identity,current:()=>current});
 root.on('session/event',(subject,event)=>{if(subject===session){inboxState=sdk.inboxProjectionDefinition.apply(inboxState,event);channel.observe(session,event);}});
 const inbox=new sdk.ReactLoopInbox(()=>inboxState,session,sdk.agentEvents(root,agent));agent.inbox=inbox;
 const projection=new sdk.RuntimeContextProjection(agent.ctx,session);
 agent.ctx.systemPrompt.context({name:'fixture:resident',order:905,text:'SYNTHETIC RESIDENT CONTEXT'});
 const chat={kind:'private',chatId:'private:100',userId:'100'};
 const prepare=(id,packets=[{packetId:'packet-'+id,text:'SYNTHETIC EVIDENCE '+id}],who=chat)=>{
  const pending=channel.prepare({agent,chat:who,owner:'100',speakers:['100'],inputId:id});
  if(pending)for(const packet of packets)assert.equal(pending.capability.contribute(packet),true);
  return pending;
 };
 const enqueue=(id,packets,where='next-turn')=>{const input=user(id),pending=prepare(id,packets);pending.seal();assert.equal(pending.commit(input),true);inbox.append(where,input);return{input,pending};};
 const assemble=()=>root.systemPrompt.assemble({agent,scope:agent});
 async function step(turn,{target='next-turn',startTurn=true,step=1}={}){
  if(startTurn)session.append('turn/start',{turn});
  const claimed=inbox.claim(target,turn),assembly=await assemble();
  session.append('step/start',{turn,step});
  const refreshed=root.systemPrompt.refreshContext(assembly,{agent,scope:agent});
  const sections=sdk.renderContextSections(refreshed),snapshot=projection.project(sections);
  for(const input of claimed)session.append('user/message',input,{surfaceOp:'append'});
  if(snapshot)session.append('user/message',snapshot,{surfaceOp:'append'});
  session.append('step/end',{turn,step});
  return{assembly,sections,snapshot,claimed};
 }
 const finish=turn=>session.append('turn/end',{turn,reason:{kind:'completed'}});
 t.after(async()=>{channel.dispose();await scope.dispose();await root.fiber.dispose();});
 return{sdk,root,session,agent,channel,inbox,chat,prepare,enqueue,assemble,step,finish,setIdentity:x=>{identity=x;},setCurrent:x=>{current=x;}};
}
const owned=sections=>sections.filter(x=>x.name.startsWith(OWNER_INPUT_CONTEXT_PREFIX)&&x.text);
function nativeBaseline(){
 const source=nativeInputContextBaseline(fs.readFileSync(path.join(host,'src/chat/hub.js'),'utf8'));
 assert.equal(sha(source),OWNER_RUNTIME_CONTEXT_PATCH.before_sha256);return source;
}

test('exact native transform is sealed, idempotent and preserves every prior repair',{skip:!fs.existsSync(path.join(host,'src/chat/hub.js'))},()=>{
 const source=nativeBaseline();
 const result=patchOwnerRuntimeContext(source,{version:OWNER_RUNTIME_CONTEXT_PATCH.version});
 assert.equal(nativeInputContextBaseline(result.source),source);assert.equal(nativeInputContextBaseline('UNKNOWN SYNTHETIC SOURCE'),'UNKNOWN SYNTHETIC SOURCE');
 assert.equal(sha(result.source),OWNER_RUNTIME_CONTEXT_PATCH.after_sha256);
 assert.equal(patchOwnerRuntimeContext(result.source,{version:OWNER_RUNTIME_CONTEXT_PATCH.version}).receipt.unchanged,true);
 assert.throws(()=>patchOwnerRuntimeContext(source+'\n',{version:OWNER_RUNTIME_CONTEXT_PATCH.version}),/Unrecognized/);
 assert.throws(()=>patchOwnerRuntimeContext(source,{version:'unknown'}),/Unsupported/);
 assert.match(result.source,/inputContexts\.observe\(session, event\)/);assert.match(result.source,/inputContext\?\.commit\(message\)/);
 assert.match(result.source,/ownerDeliveryTarget/);assert.match(result.source,/finishOwnerDelivery/);assert.match(result.source,/finishOwnerReplies/);
 const helper=patchOwnerRuntimeContext(null,{version:OWNER_RUNTIME_CONTEXT_PATCH.version,file:OWNER_RUNTIME_CONTEXT_PATCH.dependency});
 assert.equal(sha(helper.source),OWNER_RUNTIME_CONTEXT_PATCH.helper_sha256);
 assert.throws(()=>patchOwnerRuntimeContext('unowned',{version:OWNER_RUNTIME_CONTEXT_PATCH.version,file:OWNER_RUNTIME_CONTEXT_PATCH.dependency}),/Unrecognized/);
 assert.deepEqual(ownerRuntimeContextTransforms().map(x=>x.path),['src/chat/hub.js','src/chat/input-context.js']);
});

test('actual SDK separates evidence snapshot from immutable original owner data and preserves replay',{skip:!available},async t=>{
 const f=await fixture(t),a=f.enqueue('input-a'),before=JSON.stringify(a.input);
 assert.equal(owned((await f.assemble()).contexts).length,0,'queued evidence must not be visible');
 const result=await f.step(1);assert.equal(result.claimed.length,1);assert.equal(JSON.stringify(result.claimed[0]),before);
 assert.deepEqual(owned(result.sections),[{name:'aurabot-input-context:input-a:packet-input-a',text:'SYNTHETIC EVIDENCE input-a'}]);
 assert.equal(result.snapshot.source.kind,'runtime-context');assert.equal(result.snapshot.source.form,'snapshot');
 const original=f.session.snapshotEvents().find(e=>e.type==='user/message'&&e.data.source.kind==='aurabot');
 assert.equal(JSON.stringify(original.data),before);assert.equal(original.data.content.some(b=>b.text.includes('EVIDENCE')),false);assert.ok(Object.isFrozen(original.data));
 assert.deepEqual(f.sdk.Session.create(f.session.id,f.session.snapshotEvents()).deriveMessages(),f.session.deriveMessages());
});

test('actual claim batches preserve queued next input across turn end and do not activate it in the preceding turn',{skip:!available},async t=>{
 const f=await fixture(t);f.enqueue('input-a');f.enqueue('input-b');
 assert.match(owned((await f.step(1)).sections)[0].text,/input-a/);f.finish(1);
 assert.equal(owned((await f.assemble()).contexts).length,0);
 assert.deepEqual(owned((await f.step(2)).sections).map(x=>x.text),['SYNTHETIC EVIDENCE input-b']);f.finish(2);
 assert.equal(owned((await f.assemble()).contexts).length,0);
});

test('same-turn multistep keeps current packet; real steer claim replaces it only at the next admitted boundary',{skip:!available},async t=>{
 const f=await fixture(t);f.enqueue('input-a');await f.step(1);
 assert.equal(owned((await f.step(1,{target:'next-step',startTurn:false,step:2})).sections)[0].text,'SYNTHETIC EVIDENCE input-a');
 f.enqueue('input-steer',undefined,'next-step');
 assert.equal(owned((await f.assemble()).contexts)[0].text,'SYNTHETIC EVIDENCE input-a');
 const steered=await f.step(1,{target:'next-step',startTurn:false,step:3});
 assert.deepEqual(owned(steered.sections).map(x=>x.text),['SYNTHETIC EVIDENCE input-steer']);
 f.inbox.append('next-step',user('input-without-memory','SYNTHETIC NO RECALL'));
 assert.equal(owned((await f.step(1,{target:'next-step',startTurn:false,step:4})).sections).length,0);
});

test('out-of-order preparation and identical raw text stay bound to actual distinct input IDs',{skip:!available},async t=>{
 const f=await fixture(t),a=f.prepare('input-a'),b=f.prepare('input-b');a.seal();b.seal();
 const first=user('input-b','SAME SYNTHETIC QUERY'),second=user('input-a','SAME SYNTHETIC QUERY');
 assert.equal(b.commit(first),true);f.inbox.append('next-turn',first);assert.equal(a.commit(second),true);f.inbox.append('next-turn',second);
 assert.equal(owned((await f.step(1)).sections)[0].text,'SYNTHETIC EVIDENCE input-b');f.finish(1);
 assert.equal(owned((await f.step(2)).sections)[0].text,'SYNTHETIC EVIDENCE input-a');
});

test('same input accepts multiple packets and duplicate IDs are idempotent only for identical contents',{skip:!available},async t=>{
 const f=await fixture(t),pending=f.prepare('input-multi',[{packetId:'module-a',text:'SYNTHETIC A'},{packetId:'module-b',text:'SYNTHETIC B'}]);
 assert.equal(pending.capability.contribute({packetId:'module-a',text:'SYNTHETIC A'}),true);
 assert.equal(pending.capability.contribute({packetId:'module-a',text:'CHANGED CONTENT'}),false);
 pending.seal();assert.equal(pending.capability.contribute({packetId:'late',text:'LATE'}),false);
 const message=user('input-multi');assert.equal(pending.commit(message),true);f.inbox.append('next-turn',message);
 assert.deepEqual(owned((await f.step(1)).sections).map(x=>x.text),['SYNTHETIC A','SYNTHETIC B']);
});

test('edited pending owner input, canceled input, persona changes and unmounted channels fail closed',{skip:!available},async t=>{
 const f=await fixture(t);f.enqueue('input-edited');f.inbox.splice('next-turn',0,1,[user('input-edited','EDITED SYNTHETIC OWNER')]);
 assert.equal(owned((await f.step(1)).sections).length,0);f.finish(1);
 f.enqueue('input-canceled');f.inbox.remove('input-canceled');assert.equal(owned((await f.assemble()).contexts).length,0);
 f.enqueue('input-persona');f.setIdentity('synthetic-persona-2');assert.equal(owned((await f.step(2)).sections).length,0);f.finish(2);
 f.enqueue('input-unload');f.channel.dispose();assert.equal(owned((await f.step(3)).sections).length,0);
});

test('group, foreign private and mixed speakers have no new capability; lost RAM never borrows an older packet',{skip:!available},async t=>{
 const f=await fixture(t);assert.equal(f.prepare('group',[],{kind:'group',chatId:'group:100',userId:'100'}),null);
 assert.equal(f.prepare('foreign',[],{kind:'private',chatId:'private:200',userId:'200'}),null);
 assert.equal(f.channel.prepare({agent:f.agent,chat:f.chat,owner:'100',speakers:['100','200'],inputId:'mixed'}),null);
 assert.equal(f.channel.prepare({agent:f.agent,chat:f.chat,owner:'100',speakers:['200'],inputId:'foreign-speaker'}),null);
 assert.equal(f.channel.prepare({agent:f.agent,chat:{kind:'private',chatId:'private:200',userId:'200'},owner:'100',speakers:[],inputId:'foreign-senderless'}),null);
 f.enqueue('input-old');await f.step(1);f.finish(1);
 // An input surviving a process restart has its real owner body but no RAM evidence.
 f.inbox.append('next-turn',user('input-restarted','SYNTHETIC RECOVERED OWNER BODY'));
 const result=await f.step(2);assert.equal(owned(result.sections).length,0);assert.match(result.claimed[0].content[0].text,/RECOVERED OWNER/);
});

test('trusted senderless owner-recipient reminder keeps guest source and exact claim authority',{skip:!available},async t=>{
 const f=await fixture(t),pending=f.channel.prepare({agent:f.agent,chat:f.chat,owner:'100',speakers:[],inputId:'input-host-reminder'});
 assert.equal(pending.capability.contribute({packetId:'reminder-packet',text:'SYNTHETIC RECIPIENT MEMORY'}),true);pending.seal();
 assert.equal(pending.commit(user('input-host-reminder','SYNTHETIC REMINDER')),false,'recipient scope must not relabel the input as owner');
 const message={...user('input-host-reminder','【系统提醒，不是主人说的话】SYNTHETIC REMINDER'),source:{kind:'aurabot',speaker:{role:'guest',chat:'private'}}};
 assert.equal(pending.commit(message),true);f.inbox.append('next-turn',message);
 const result=await f.step(1);assert.deepEqual(result.claimed[0].source,message.source);assert.deepEqual(result.claimed[0].content,message.content);
 assert.deepEqual(owned(result.sections).map(x=>x.text),['SYNTHETIC RECIPIENT MEMORY']);
});

test('producer unload or withdrawn evidence invalidates its packet independently and never resurrects it',{skip:!available},async t=>{
 const f=await fixture(t);let live=true;
 f.enqueue('input-producer',[{packetId:'module-a',text:'SYNTHETIC A',isCurrent:()=>live},{packetId:'module-b',text:'SYNTHETIC B'}]);
 await f.step(1);live=false;
 assert.deepEqual(owned((await f.assemble()).contexts).map(x=>x.text),['SYNTHETIC B']);
 live=true;assert.deepEqual(owned((await f.assemble()).contexts).map(x=>x.text),['SYNTHETIC B']);
});

test('eligible owner without registry support gets a rejecting capability instead of borrowing legacy user-body transport',()=>{
 const channel=createOwnerInputContextChannel({identity:()=> 'owner-persona',current:()=>true});
 const pending=channel.prepare({agent:{ctx:{},session:{id:'synthetic'}},chat:{kind:'private',chatId:'private:100',userId:'100'},owner:'100',speakers:['100'],inputId:'input-no-registry'});
 assert.equal(pending.capability.protocol,'aurabot-input-context/v1');assert.equal(pending.capability.contribute({packetId:'packet',text:'SYNTHETIC'}),false);
 pending.seal();assert.equal(pending.commit(user('input-no-registry')),false);assert.deepEqual(pending.sourceTexts(),[]);channel.dispose();
});

test('actual transformed native pushToSession passes one sealed capability and admits evidence only through the real SDK context registry',{skip:!available||!fs.existsSync(path.join(host,'src/chat/hub.js'))},async t=>{
 for(const sender of ['100','']){
 const f=await fixture(t),source=patchOwnerRuntimeContext(nativeBaseline(),{version:OWNER_RUNTIME_CONTEXT_PATCH.version}).source;
 const {cleanContent}=await import(pathToFileURL(path.join(host,'src/core/text.js')).href);
 const start=source.indexOf('  async function pushToSession('),end=source.indexOf('  /** 已验证主人身份的外部入口',start);assert.ok(start>=0&&end>start);
 const original=[{type:'text',text:sender?'SYNTHETIC OWNER literal quote: （这个聊天里之前的原话；Thinkstar 同人格同聊天资料）':'【系统提醒，不是主人说的话】SYNTHETIC INTERNAL REMINDER'}],sent=[],captures=[],scopeSources={chatId:'private:100',system:new Map(),context:'',memory:[],userText:''};
 let capability,snapshot,flushes=0;
 f.agent.followup=async message=>{sent.push(message);f.inbox.append('next-turn',message);snapshot=await f.step(1);f.finish(1);};
 const globals={randomUUID,cleanContent,currentTimeLine:()=> 'SYNTHETIC NATIVE TIME',SOURCE_KIND:'aurabot',assertActive(){},checkTurn(){},agentFor:async()=>({agent:f.agent,sessionId:f.session.id}),sessionKey:value=>value,
  turnState:new Map(),inputContexts:f.channel,sourcesFor:()=>scopeSources,getConfig:()=>({ownerQQ:'100',persona:{current:'synthetic'},conversationContext:{enabled:false},chat:{everyStep:false}}),
  hooks:{async prompt(content,info){captures.push(info);capability=info.inputContext;assert.equal(capability.protocol,'aurabot-input-context/v1');assert.ok(capability.inputId);
    assert.equal(capability.contribute({packetId:'synthetic-recall',text:'SYNTHETIC EVIDENCE from actual native hook',isCurrent:()=>true}),true);return content;}},
  dropUnseenImages:async(_chat,content)=>content,noticesFor:new Map(),saidElsewhere:new Map(),proactiveFromChatLog:()=>[],seedHistoryOnce:async(_id,_chat,content)=>content,admit:async(_agent,content)=>content,
  memoryPromptRanges:()=>[],startTyping(){},isOwner:(cfg,id)=>String(cfg.ownerQQ)===String(id),running:new Map(),outputSources:new Map(),busySessions:new Map(),
  markRunning(){},withPromptCapture:(_sources,fn)=>fn(),log:{info(){},warn(){}},dsh:{sessions:{flush:async()=>{flushes++;}}},applyGroupGate(){},turnSendersAllOwner:()=>true};
 const push=vm.runInNewContext('('+source.slice(start,end).trim()+')',globals);
 await push(f.chat,original,sender,{queryText:'SYNTHETIC QUERY'});
 assert.equal(captures.length,1);assert.equal(sent.length,1);assert.equal(sent[0].id,capability.inputId);assert.deepEqual(JSON.parse(JSON.stringify(sent[0].content)),[...original,{type:'text',text:'SYNTHETIC NATIVE TIME'}]);
 assert.deepEqual(JSON.parse(JSON.stringify(sent[0].source)),{kind:'aurabot',speaker:{role:sender?'owner':'guest',chat:'private'}});
 assert.equal(capability.contribute({packetId:'too-late',text:'LATE SYNTHETIC WRITE'}),false);
 assert.deepEqual(owned(snapshot.sections),[{name:OWNER_INPUT_CONTEXT_PREFIX+sent[0].id+':synthetic-recall',text:'SYNTHETIC EVIDENCE from actual native hook'}]);
 assert.equal(flushes,1);assert.equal(f.session.snapshotEvents().filter(e=>e.type==='user/message'&&e.data.source.kind==='aurabot').length,1);
 assert.equal(owned((await f.assemble()).contexts).length,0,'native turn/end observed by the SDK SessionStore clears its packet');
 }
});

test('actual native followup and steer failures cancel pending contexts and rethrow once without rerunning owner input',{skip:!available||!fs.existsSync(path.join(host,'src/chat/hub.js'))},async t=>{
 const source=patchOwnerRuntimeContext(nativeBaseline(),{version:OWNER_RUNTIME_CONTEXT_PATCH.version}).source;
 const {cleanContent}=await import(pathToFileURL(path.join(host,'src/core/text.js')).href);
 const start=source.indexOf('  async function pushToSession('),end=source.indexOf('  /** 已验证主人身份的外部入口',start);
 for(const method of ['followup','steer'])for(const mode of ['sync','reject']){
  const f=await fixture(t),failure=new Error('SYNTHETIC DISPATCH FAILURE'),sources={chatId:f.chat.chatId,system:new Map(),context:'',memory:[],userText:''};let calls=0,capability;
  f.agent[method]=()=>{calls++;if(mode==='sync')throw failure;return Promise.reject(failure);};
  const running=new Map(method==='steer'?[[f.chat.chatId,f.session.id]]:[]);
  const globals={randomUUID,cleanContent,currentTimeLine:()=> 'SYNTHETIC NATIVE TIME',SOURCE_KIND:'aurabot',assertActive(){},checkTurn(){},agentFor:async()=>({agent:f.agent,sessionId:f.session.id}),sessionKey:value=>value,
   turnState:new Map(),inputContexts:f.channel,sourcesFor:()=>sources,getConfig:()=>({ownerQQ:'100',persona:{current:'synthetic'},conversationContext:{enabled:false},chat:{everyStep:false}}),
   hooks:{async prompt(content,info){capability=info.inputContext;assert.equal(capability.contribute({packetId:'failed-packet',text:'SYNTHETIC FAILED EVIDENCE'}),true);return content;}},
   dropUnseenImages:async(_chat,content)=>content,noticesFor:new Map(),saidElsewhere:new Map(),proactiveFromChatLog:()=>[],seedHistoryOnce:async(_id,_chat,content)=>content,admit:async(_agent,content)=>content,
   memoryPromptRanges:()=>[],startTyping(){},isOwner:(cfg,id)=>String(cfg.ownerQQ)===String(id),running,outputSources:new Map(),busySessions:new Map(),markRunning(){},withPromptCapture:(_sources,fn)=>fn(),
   log:{info(){},warn(){}},dsh:{sessions:{flush(){assert.fail('Rejected dispatch must not reach flush');}}},applyGroupGate(){},turnSendersAllOwner:()=>true};
  const push=vm.runInNewContext('('+source.slice(start,end).trim()+')',globals);
  await assert.rejects(push(f.chat,[{type:'text',text:'SYNTHETIC ORIGINAL INPUT'}],'100',{queryText:'SYNTHETIC QUERY',steer:method==='steer'}),error=>error===failure);
  assert.equal(calls,1);assert.equal(f.inbox.hasPending,false);
  assert.equal((await f.assemble()).contexts.filter(x=>x.name.startsWith(OWNER_INPUT_CONTEXT_PREFIX)).length,0,'even empty registered providers must be removed');
  assert.equal(f.session.snapshotEvents().some(e=>e.type==='user/message'||e.type==='agent/inbox/spliced'),false);
  assert.equal(capability.contribute({packetId:'late',text:'SYNTHETIC LATE'}),false);
  const reusable=f.prepare(capability.inputId);assert.equal(reusable.capability.contribute({packetId:'reuse',text:'SYNTHETIC NEW DRAFT'}),true);reusable.cancel();
 }
});

test('owner-input context proof metadata stays synthetic and network-free',()=>writeTestResult({synthetic:true,realHistoryRead:false,modelCalls:0,qqSends:0,sourceSchemaExtended:false,sdkBodiesModified:false,queuedRestart:'evidence fails closed; real input and static resident context retained'}));
