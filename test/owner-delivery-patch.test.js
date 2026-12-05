import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {spawnSync} from 'node:child_process';
import {writeTestResult} from '../scripts/lib/test-workspace.js';
import {OWNER_DELIVERY_PATCH,patchOwnerDelivery,ownerDeliveryTransforms} from '../scripts/lib/owner-delivery-patch.js';
import {ownerReceiptId,ownerReceiptContent,summarizeOwnerReceipts} from '../adapters/aurabot/native/owner-delivery.js';
import {nativeInputContextBaseline} from './helpers/native-input-context-baseline.js';
import {ownerDeliveryHubBaseline} from './helpers/owner-delivery-baseline.js';

const host=process.env.AURABOT_SOURCE,scratch=process.env.THINKSTAR_TEST_TMP;
const available=!!host&&fs.existsSync(path.join(host,'src/chat/hub.js'));
const active={skip:!available},OWNER='10000001',OTHER='10000002',GROUP='30000003';
const version=OWNER_DELIVERY_PATCH.version,chatId='private:'+OWNER;
let createHub,createOriginalHub,createOutbox,qqTools,createFakeDsh,normalize,OneBotError;
const originals=new Map(),patched=new Map();
const sourceManifest=[];
if(available){
  assert.ok(scratch,'Run through scripts/run-tests.js');
  const root=path.join(scratch,'owner-delivery-host');fs.mkdirSync(root,{recursive:true});
  const helper=path.join(root,'owner-delivery.mjs');
  fs.writeFileSync(helper,patchOwnerDelivery(null,{file:'src/chat/owner-delivery.js',version}).source);
  const rewrite=(source,file)=>source.replace(/from\s+(['"])(\.\.?\/[^'"]+)\1/g,(m,quote,spec)=>'from '+quote+(spec.endsWith('/owner-delivery.js')?pathToFileURL(helper).href:new URL(spec,pathToFileURL(path.join(host,file))).href)+quote);
  for(const file of Object.keys(OWNER_DELIVERY_PATCH.files)){
    const installed=fs.readFileSync(path.join(host,file),'utf8'),source=file==='src/chat/hub.js'?nativeInputContextBaseline(installed):installed,result=patchOwnerDelivery(source,{file,version});
    originals.set(file,file==='src/chat/hub.js'?ownerDeliveryHubBaseline(source):source);patched.set(file,result.source);
    const stat=fs.statSync(path.join(host,file));sourceManifest.push({file,bytes:stat.size,mtime:stat.mtime.toISOString(),fixtureBaselineNormalized:source!==installed,...result.receipt});
    const syntax=spawnSync(process.execPath,['--check','--input-type=module'],{input:result.source,encoding:'utf8',windowsHide:true});
    assert.equal(syntax.status,0,file+': '+syntax.stderr);
  }
  for(const [label,file,source]of [['hub','src/chat/hub.js',patched.get('src/chat/hub.js')],['original','src/chat/hub.js',originals.get('src/chat/hub.js')],['outbox','src/onebot/outbox.js',patched.get('src/onebot/outbox.js')],['tools','src/modules/qq-tools/index.js',patched.get('src/modules/qq-tools/index.js')]])fs.writeFileSync(path.join(root,label+'.mjs'),rewrite(source,file));
  ({createHub}=await import(pathToFileURL(path.join(root,'hub.mjs')).href));
  ({createHub:createOriginalHub}=await import(pathToFileURL(path.join(root,'original.mjs')).href));
  ({createOutbox}=await import(pathToFileURL(path.join(root,'outbox.mjs')).href));
  ({default:qqTools}=await import(pathToFileURL(path.join(root,'tools.mjs')).href));
  ({createFakeDsh}=await import(pathToFileURL(path.join(host,'test/helpers/fake-dsh.js')).href));
  ({normalize}=await import(pathToFileURL(path.join(host,'src/core/config.js')).href));
  ({OneBotError}=await import(pathToFileURL(path.join(host,'src/onebot/client.js')).href));
  writeTestResult({schema:1,synthetic:true,hostVersion:version,marker:OWNER_DELIVERY_PATCH.marker,sourceManifest});
}
const binding={version:1,owner:OWNER,persona:'synthetic-persona',own:true};
const queuedInput=(text='合成等待文字')=>({action:'send_private_msg',chatId,params:{user_id:Number(OWNER),message:[{type:'text',data:{text}}]},ownerDelivery:binding});
const transport=()=>new OneBotError('send_private_msg',{message:'synthetic offline'},{transport:true});
const uncertain=()=>new OneBotError('send_private_msg',{message:'synthetic timeout'},{uncertain:true});

function fixture(t,{original=false,send,items,sendHook}={}){
  t.mock.timers.enable({apis:['setTimeout']});
  const dir=fs.mkdtempSync(path.join(scratch,'owner-delivery-data-')),previous=process.env.AURABOT_DATA_DIR;
  process.env.AURABOT_DATA_DIR=dir;
  const cfg=normalize({enabled:true,dryRun:false,setupDone:true,ownerQQ:OWNER,botQQ:'20000002',persona:{current:binding.persona},workspaceDir:path.join(dir,'workspace'),allow:{private:[OTHER],groups:[GROUP]},merge:{enabled:false},chat:{turnTimeoutMinutes:0},voice:{enabled:false},stickers:{enabled:false,autoChance:0,collect:false,reactChance:0},conversationContext:{enabled:false},group:{interjectChance:0,quietHours:[0,0]}});
  const fake=createFakeDsh({brain:async()=>{throw Error('Synthetic direct-delivery tests must never call a model');}}),calls=[],activity=[],journal=[],logs=[];
  let hub,mode=send;
  const outbox=createOutbox({file:path.join(dir,'outbox.json'),canSendOwner:item=>hub.canSendQueuedOwnerDelivery(item),onOwnerDelivered:(item,result)=>hub.observeQueuedOwnerDelivery(item,result)});
  hub=(original?createOriginalHub:createHub)({dsh:fake.ctx,getConfig:()=>cfg,random:()=>1,outbox,
    log:Object.fromEntries(['info','warn','error','debug'].map(k=>[k,(...args)=>logs.push(args.join(' '))])),
    hooks:{journal:row=>journal.push(row),...(items?{items}:{}),...(sendHook?{send:sendHook}:{})},onActivity:item=>activity.push(item),
    tts:{speak:async()=>{const file=path.join(dir,'synthetic-voice.wav');fs.writeFileSync(file,'synthetic audio');return{file,engine:'synthetic'};}},
    onebot:{connected:true,call:async(action,params)=>{calls.push({action,params});return mode?mode(action,params,calls.length):{message_id:calls.length};}}});
  t.after(()=>{hub.dispose();fake.dispose();if(previous===undefined)delete process.env.AURABOT_DATA_DIR;else process.env.AURABOT_DATA_DIR=previous;});
  const run=async(text='合成计划文字',target=chatId,opts={})=>{
    let done=false,result,error;const promise=hub.deliver(target,text,{own:true,...opts}).then(value=>{done=true;result=value;},value=>{done=true;error=value;});
    for(let i=0;i<60&&!done;i++){await new Promise(setImmediate);t.mock.timers.tick(10000);}
    assert.equal(done,true,'synthetic delivery settled');await promise;if(error)throw error;return result;
  };
  return{hub,cfg,dir,calls,activity,journal,logs,outbox,run,setSend:value=>{mode=value;}};
}

test('owner receipt helpers exclude simulated missing and malformed IDs and use final segments',()=>{
  for(const id of [undefined,null,'',{},NaN,'sim-7'])assert.equal(ownerReceiptId(id),null);
  assert.equal(ownerReceiptId(31),'31');
  const body=[{type:'text',data:{text:'合成钩子后文字'}},{type:'image',data:{file:'synthetic'}}];
  assert.deepEqual(ownerReceiptContent(body),{text:'合成钩子后文字',line:'合成钩子后文字 [图片]'});
  assert.equal(ownerReceiptContent([{type:'record',data:{file:'new'}}],{spoken:'旧语音文字',spokenFile:'old'}).text,'');
  const summary=summarizeOwnerReceipts([{messageId:1,text:'实发',line:'实发'},{messageId:1,text:'重复',line:'重复'},{messageId:'sim-2',text:'模拟'}],{queued:['q']});
  assert.equal(summary.deliveryStatus,'partial');assert.equal(summary.sent,'实发');assert.deepEqual(summary.message_ids,['1']);
});
test('owner delivery patch rejects unknown versions source hashes and helper contents',()=>{
  assert.throws(()=>patchOwnerDelivery('',{version:'wrong',file:'src/chat/hub.js'}),/version/);
  assert.throws(()=>patchOwnerDelivery('synthetic',{version,file:'src/chat/hub.js'}),/hash/);
  assert.throws(()=>patchOwnerDelivery('synthetic',{version,file:'src/chat/owner-delivery.js'}),/helper/);
  assert.equal(ownerDeliveryTransforms().length,5);
});
test('all exact installed transforms are idempotent and retain all existing hub markers',active,()=>{
  for(const [file,source]of originals){
    const result=patchOwnerDelivery(source,{version,file});
    assert.equal(result.source,patched.get(file));
    assert.equal(patchOwnerDelivery(result.source,{version,file}).receipt.unchanged,true);
    assert.throws(()=>patchOwnerDelivery(result.source+'\n',{version,file}),/hash/);
  }
  for(const marker of originals.get('src/chat/hub.js').match(/thinkstar-[\w-]+/g)||[])assert.ok(patched.get('src/chat/hub.js').includes(marker),marker);
});
test('live original reproduces phantom full text on image success and queued text',active,async t=>{
  const f=fixture(t,{original:true,items:()=>[{kind:'image',value:'D:/synthetic-image.png'},{kind:'text',value:'合成尚未送出的文字'}],send:(action,params)=>params.message.some(x=>x.type==='image')?{message_id:81}:Promise.reject(transport())});
  await f.run();assert.match(f.journal.at(-1).text,/尚未送出的文字/);assert.equal(f.activity.at(-1).reply,'合成计划文字');
});
test('image success plus queued text archives only actual media and mood receives no unsent text',active,async t=>{
  const f=fixture(t,{items:()=>[{kind:'image',value:'D:/synthetic-image.png'},{kind:'text',value:'合成尚未送出的文字'}],send:(action,params)=>params.message.some(x=>x.type==='image')?{message_id:81}:Promise.reject(transport())});
  let acknowledged=0;const result=await f.run(undefined,undefined,{onDelivered:()=>acknowledged++});
  assert.equal(result.deliveryStatus,'partial');assert.equal(result.sent,'');assert.equal(result.queued,1);assert.deepEqual(result.message_ids,['81']);
  assert.equal(f.journal.length,1);assert.equal(f.journal[0].text,'[图片]');assert.equal(f.hub.lastBotToOwner.text,'');assert.equal(f.activity[0].reply,'');assert.equal(acknowledged,0);
  assert.equal(f.outbox.list()[0].ownerDelivery.own,true);
});
test('send hooks final text replaces planned text in returned text journal activity and last owner reply',active,async t=>{
  const f=fixture(t,{sendHook:()=>[{type:'text',data:{text:'合成实际出口文字'}}]});let acknowledged=0;
  const result=await f.run('合成原计划文字',undefined,{onDelivered:()=>acknowledged++});
  assert.equal(result.deliveryStatus,'sent');assert.equal(result.sent,'合成实际出口文字');assert.equal(f.journal[0].text,result.sent);assert.equal(f.activity[0].reply,result.sent);assert.equal(f.hub.lastBotToOwner.text,result.sent);assert.equal(acknowledged,1);
});
test('a confirmed first text and a queued follow-up never acknowledge the whole owner reply',active,async t=>{
  const f=fixture(t,{items:()=>[{kind:'text',value:'合成已送出的第一段'},{kind:'text',value:'合成未送出的追问'}],send:(action,params,n)=>n===1?{message_id:82}:Promise.reject(transport())});
  let acknowledged=0;const result=await f.run(undefined,undefined,{onDelivered:()=>acknowledged++});
  assert.equal(result.deliveryStatus,'partial');assert.equal(result.sent,'合成已送出的第一段');assert.equal(result.queued,1);assert.equal(acknowledged,0);
  assert.equal(f.journal[0].text,'合成已送出的第一段');assert.equal(f.activity[0].reply,'合成已送出的第一段');assert.equal(f.hub.lastBotToOwner.text,'合成已送出的第一段');
});
test('confirmed voice archives the spoken transcript but hook-replaced voice cannot claim the old words',active,async t=>{
  const f=fixture(t,{items:()=>[{kind:'voice',value:'合成真正念出的文字'}]});f.cfg.voice.enabled=true;
  const result=await f.run();assert.equal(result.sent,'合成真正念出的文字');assert.match(f.journal[0].text,/真正念出的文字.*语音/);
});
test('voice rewritten to an image records the image without the planned transcript',active,async t=>{
  const f=fixture(t,{items:()=>[{kind:'voice',value:'合成不该记录的旧语音'}],sendHook:()=>[{type:'image',data:{file:'synthetic'}}]});f.cfg.voice.enabled=true;
  const result=await f.run();assert.equal(result.sent,'');assert.equal(f.journal[0].text,'[图片]');assert.equal(f.activity[0].reply,'');
});
for(const [name,send,status]of [['queued',()=>Promise.reject(transport()),'pending'],['uncertain',()=>Promise.reject(uncertain()),'unknown'],['missing ID',()=>({}),'unknown'],['null ID',()=>({message_id:null}),'unknown']])test(name+' cannot create owner speech logs mood activity or a last reply',active,async t=>{
  const f=fixture(t,{send}),result=await f.run();assert.equal(result.deliveryStatus,status);assert.equal(result.confirmed,0);assert.equal(f.journal.length,0);assert.equal(f.activity.length,0);assert.equal(f.hub.lastBotToOwner.at,0);
});
test('dry run cannot claim delivery or change the owner reply',active,async t=>{
  const f=fixture(t);f.cfg.dryRun=true;const result=await f.run();assert.equal(result.deliveryStatus,'failed');assert.equal(f.calls.length,0);assert.equal(f.journal.length,0);assert.equal(f.activity.length,0);
});
for(const target of ['private:'+OTHER,'group:'+GROUP])test(target+' retains existing non-owner result and activity behavior',active,async t=>{
  const f=fixture(t,{sendHook:()=>[{type:'text',data:{text:'合成出口改写'}}]}),result=await f.run('合成旧有计划',target);
  assert.equal(result.deliveryStatus,undefined);assert.equal(result.sent,'合成旧有计划');assert.equal(f.activity[0].reply,'合成旧有计划');assert.equal(f.journal[0].text,'合成旧有计划');assert.equal(f.hub.lastBotToOwner.at,0);
});
test('queued real confirmation archives once with queue ID and message ID and does not replay mood',active,async t=>{
  const f=fixture(t,{send:()=>Promise.reject(transport())}),pending=await f.run('合成稍后真正送达');
  assert.equal(pending.deliveryStatus,'pending');const queued=f.outbox.list()[0];
  let network=0;const result=await f.outbox.flush(async()=>{network++;return{message_id:709};});
  assert.equal(result.sent,1);assert.equal(result.left,0);assert.equal(f.journal.length,1);assert.equal(f.activity.length,0);assert.equal(f.hub.lastBotToOwner.text,'合成稍后真正送达');
  const confirmation={...queued,ownerDelivered:{message_id:'709',at:f.journal[0].t}};
  assert.equal(f.hub.observeQueuedOwnerDelivery(confirmation,{message_id:709}),true);assert.equal(f.journal.length,1);
  await f.outbox.flush(async()=>{network++;return{message_id:710};});assert.equal(network,1);
  const journalFile=path.join(f.dir,'owner-delivery-receipts.json');fs.writeFileSync(journalFile,JSON.stringify({schema:1,ids:[]}));
  assert.match(f.journal[0].originId,new RegExp('outbox:'+queued.id+':709'));
});
test('queue receipt archive retries without sending again, survives expiry, and does not replace a newer owner reply',active,async t=>{
  const f=fixture(t);let at=100000,allowArchive=false,network=0;
  const file=path.join(f.dir,'deferred-queue.json');
  const outbox=createOutbox({file,now:()=>at,canSendOwner:()=>true,onOwnerDelivered:(item,result)=>allowArchive&&f.hub.observeQueuedOwnerDelivery(item,result)});
  outbox.add(queuedInput('合成旧的延期文字'));await outbox.flush(async()=>{network++;return{message_id:701};});
  assert.equal(outbox.list().length,1);await f.run('合成较新已送达文字');at+=1000000;allowArchive=true;
  const restarted=createOutbox({file,now:()=>at,canSendOwner:()=>true,onOwnerDelivered:(item,result)=>f.hub.observeQueuedOwnerDelivery(item,result)});
  await restarted.flush(async()=>{network++;return{message_id:702};});
  assert.equal(network,1);assert.equal(restarted.list().length,0);assert.equal(f.journal.length,2);assert.equal(f.activity.length,1);assert.equal(f.hub.lastBotToOwner.text,'合成较新已送达文字');
});
test('restart after dispatch without receipt drops unknown owner work without network or log',active,async t=>{
  const f=fixture(t),file=path.join(f.dir,'unknown-queue.json'),outbox=createOutbox({file});outbox.add(queuedInput());
  const items=outbox.list();items[0].ownerDispatchAt=Date.now();fs.writeFileSync(file,JSON.stringify(items));
  let network=0;const restarted=createOutbox({file,canSendOwner:()=>true,onOwnerDelivered:(item,result)=>f.hub.observeQueuedOwnerDelivery(item,result)});
  const result=await restarted.flush(async()=>{network++;return{message_id:1};});assert.equal(result.dropped,1);assert.equal(network,0);assert.equal(f.journal.length,0);
});
test('unknown successful result and failed or expired owner queue work cannot become delivery evidence',active,async t=>{
  const f=fixture(t);let at=100000,network=0;
  const outbox=createOutbox({file:path.join(f.dir,'bad-queue.json'),now:()=>at,canSendOwner:()=>true,onOwnerDelivered:(item,result)=>f.hub.observeQueuedOwnerDelivery(item,result)});
  outbox.add(queuedInput());await outbox.flush(async()=>{network++;return{};});assert.equal(outbox.list().length,0);
  outbox.add(queuedInput());await outbox.flush(async()=>{network++;throw uncertain();});assert.equal(outbox.list().length,0);
  outbox.add(queuedInput());await outbox.flush(async()=>{network++;throw new Error('synthetic refusal');});assert.equal(outbox.list().length,0);
  outbox.add(queuedInput());at+=1000000;await outbox.flush(async()=>{network++;return{message_id:1};});
  assert.equal(network,3);assert.equal(f.journal.length,0);assert.equal(f.activity.length,0);
});
test('concurrent owner queue flush does not send twice',active,async t=>{
  const f=fixture(t);f.outbox.add(queuedInput());let release,network=0;
  const first=f.outbox.flush(async()=>{network++;return new Promise(resolve=>{release=resolve;});});
  await f.outbox.flush(async()=>{network++;return{message_id:2};});assert.equal(network,1);
  release({message_id:1});await first;assert.equal(f.journal.length,1);assert.equal(f.outbox.list().length,0);
});
test('already appended queue confirmation stays idempotent after process journal reload',active,async t=>{
  const f=fixture(t),item={...queuedInput('合成已追加的文字'),id:'synthetic-restart',ownerDelivered:{message_id:'73',at:Date.now()}};
  const date=new Date(item.ownerDelivered.at),day=date.getFullYear()+'-'+String(date.getMonth()+1).padStart(2,'0')+'-'+String(date.getDate()).padStart(2,'0');
  const dir=path.join(f.dir,'chatlog');fs.mkdirSync(dir,{recursive:true});
  const file=path.join(dir,day+'.jsonl');fs.writeFileSync(file,JSON.stringify({t:item.ownerDelivered.at,chatId,who:'bot',text:'合成已追加的文字',ownerDeliveryId:'outbox:synthetic-restart:73'})+'\n');
  assert.equal(f.hub.observeQueuedOwnerDelivery(item,{message_id:73}),true);
  assert.equal(fs.readFileSync(file,'utf8').trim().split('\n').length,1);assert.equal(f.journal.length,0);assert.equal(f.activity.length,0);
  assert.equal(JSON.parse(fs.readFileSync(path.join(f.dir,'owner-delivery-receipts.json'))).ids.length,1);
});
test('owner queue waits on archive failure without resend or full-queue eviction and retries definite transport failure',active,async t=>{
  const f=fixture(t);let at=100000,network=0;
  const outbox=createOutbox({file:path.join(f.dir,'archive-failure.json'),now:()=>at,maxItems:1,canSendOwner:()=>true,onOwnerDelivered:()=>{throw Error('synthetic archive unavailable');}});
  assert.equal(outbox.add(queuedInput()).ok,true);await outbox.flush(async()=>{network++;throw transport();});
  assert.equal(outbox.list().length,1);assert.equal(outbox.list()[0].ownerDispatchAt,undefined);
  at+=10000;await outbox.flush(async()=>{network++;return{message_id:74};});assert.equal(outbox.list()[0].ownerDelivered.message_id,'74');
  assert.equal(outbox.add(queuedInput('合成另一条')).ok,false);await outbox.flush(async()=>{network++;return{message_id:75};});
  assert.equal(network,2);assert.equal(f.journal.length,0);assert.equal(outbox.list()[0].ownerDelivered.message_id,'74');
});
test('owner and persona binding suppress old receipt ownership while legacy queue items retain old behavior',active,async t=>{
  const f=fixture(t),queued={...queuedInput(),id:'synthetic-queue',ownerDelivered:{message_id:'51',at:Date.now()}};
  f.cfg.persona.current='another';assert.equal(f.hub.observeQueuedOwnerDelivery(queued,{message_id:51}),false);
  f.cfg.persona.current=binding.persona;f.cfg.ownerQQ=OTHER;assert.equal(f.hub.observeQueuedOwnerDelivery(queued,{message_id:51}),false);assert.equal(f.journal.length,0);
  const {ownerDelivery,...legacy}=queuedInput();f.outbox.add(legacy);const result=await f.outbox.flush(async()=>({}));assert.equal(result.sent,1);assert.equal(result.left,0);assert.equal(f.journal.length,0);
});
for(const field of ['owner','persona'])test('actual owner queue flush holds a changed '+field+' before any network send and resumes once after restoration',active,async t=>{
  const f=fixture(t,{send:()=>Promise.reject(transport())});await f.run('合成绑定旧身份的等待文字');const id=f.outbox.list()[0].id;
  if(field==='owner')f.cfg.ownerQQ=OTHER;else f.cfg.persona.current='another-synthetic-persona';
  let network=0;const send=async()=>{network++;return{message_id:901};};
  const held=await f.outbox.flush(send);assert.equal(held.held,1);assert.equal(network,0);assert.equal(f.journal.length,0);
  const row=f.outbox.list()[0];assert.equal(row.id,id);assert.equal(row.ownerHold.reason,'owner-binding-unavailable');assert.equal(row.ownerDispatchAt,undefined);
  const saved=JSON.parse(fs.readFileSync(path.join(f.dir,'outbox.json')));assert.equal(saved[0].ownerHold.reason,'owner-binding-unavailable');
  f.cfg.ownerQQ=OWNER;f.cfg.persona.current=binding.persona;
  const resumed=await f.outbox.flush(send);assert.equal(resumed.sent,1);assert.equal(network,1);assert.equal(resumed.left,0);assert.equal(f.journal.length,1);
  await f.outbox.flush(send);assert.equal(network,1);assert.equal(f.activity.length,0);
});
test('expired held owner work is retained while identity differs and never sent when the original identity returns',active,async t=>{
  const f=fixture(t);let at=100000,current=false,network=0;
  const outbox=createOutbox({file:path.join(f.dir,'expired-held.json'),now:()=>at,canSendOwner:()=>current});outbox.add(queuedInput());
  await outbox.flush(async()=>{network++;return{message_id:1};});at+=1000000;
  assert.equal((await outbox.flush(async()=>{network++;return{message_id:2};})).held,1);assert.equal(outbox.list().length,1);
  current=true;await outbox.flush(async()=>{network++;return{message_id:3};});assert.equal(network,0);assert.equal(outbox.list().length,0);assert.equal(f.journal.length,0);
});
test('qq_send_message reports owner sent partial pending failed and unknown truthfully while other targets retain old results',active,async()=>{
  let factory,result;const cfg={ownerQQ:OWNER,allow:{private:[OTHER],groups:[GROUP]}};
  const hub={deliver:async()=>result,turnSendersAllOwner:()=>true};
  qqTools.setup({core:{hub,onebot:{}},config:()=>cfg,tool:value=>{factory=value;}});
  const tools=factory({chat:{kind:'group',groupId:GROUP,chatId:'group:'+GROUP},level:'full',sessionId:'synthetic'}),send=tools.find(tool=>tool.name==='qq_send_message').execute;
  for(const status of ['sent','partial','pending','failed','unknown']){
    result={deliveryStatus:status,message_ids:status==='sent'||status==='partial'?['1']:[],queued:status==='pending'?1:0};
    const answer=await send({target:chatId,text:'synthetic'});assert.equal(answer.ok,status==='sent');assert.equal(answer.delivery,status);
  }
  result={deliveryStatus:'pending',queued:1};assert.deepEqual(await send({target:'private:'+OTHER,text:'synthetic'}),{ok:true,message:'发出去了'});
});
