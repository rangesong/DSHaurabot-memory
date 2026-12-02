import test from 'node:test';
import assert from 'node:assert/strict';
import {V5Runtime} from '../core/v5-runtime.js';
import {createReminderLifecycle} from '../adapters/aurabot/module/lib/reminder-lifecycle.js';

function fixture(t){
 const runtime=new V5Runtime({file:':memory:'}),scope=runtime.addScope({persona_id:'aurabot:synthetic',scope:'private:100'}).id;
 t.after(()=>runtime.close());let now=Date.now()-10000;
 const api={isOwner:id=>String(id)==='100',config:()=>({ownerQQ:'100',persona:{current:'synthetic'}})};
 const lifecycle=createReminderLifecycle(api,{runtime,active:()=>true,persona:()=> 'aurabot:synthetic'});
 const ingest=(id,text)=>{now+=1000;const receipt=runtime.ingest({scope,text,role:'user',source_id:'host_message:'+id,command_id:'host_message:'+id,occurred_at:now,process:true,provenance:{system:'aurabot',kind:'host_message',speaker_id:'100',host_message_id:id}});return {receipt,msg:{kind:'private',chatId:'private:100',userId:'100',messageId:id,text,raw:{time:now/1000}}};};
 return {runtime,scope,lifecycle,ingest};
}

test('real source closure closes a unique one-off instance and a new request remains a separate live instance',t=>{
 const f=fixture(t),request=f.ingest('request','今天晚上回房间时提醒我把合成洗衣液拿回去');f.lifecycle.observe(request);
 const original=f.runtime.store.all(f.scope).find(m=>m.kind==='intent');assert.ok(original);
 const closed=f.lifecycle.observe(f.ingest('cancel','合成洗衣液不用再提醒了'));assert.equal(closed.closed.length,1);
 assert.equal(f.runtime.memory(original.id).attributes.status,'cancelled');
 const renewed=f.ingest('new-request','今天晚上再提醒我把合成洗衣液拿回去');f.lifecycle.observe(renewed);
 const live=f.runtime.store.all(f.scope).filter(m=>m.kind==='intent'&&!['cancelled','completed','expired'].includes(m.attributes.status));assert.equal(live.length,1);assert.equal(live[0].attributes.origin_source_id,renewed.receipt.source_id);
});

test('a daily request survives today-only skipping and unrelated or ambiguous cancellation',t=>{
 const f=fixture(t),request=f.ingest('daily','以后每天八点半提醒我起床');f.lifecycle.observe(request);
 const item=f.runtime.store.all(f.scope).find(m=>m.kind==='intent');assert.ok(item);
 f.lifecycle.observe(f.ingest('vague','今天不用了'));assert.notEqual(f.runtime.memory(item.id).attributes.status,'cancelled');
 f.lifecycle.observe(f.ingest('skip','今天起床不用提醒了'));const after=f.runtime.memory(item.id);assert.notEqual(after.attributes.status,'cancelled');assert.equal(Object.keys(after.attributes.skipped_occurrences??{}).length,1);
});

test('simulated quoted guest wrong-persona and mismatched raw messages cannot close a reminder',t=>{
 for(const mutate of [x=>x.msg.raw.simulated=true,x=>x.msg.userId='200',x=>x.msg.chatId='private:200',x=>x.msg.text='different',x=>x.msg.messageId='different']){
  const f=fixture(t),request=f.ingest('request','今天提醒我拿合成包裹');f.lifecycle.observe(request);
  const cancel=f.ingest('cancel','合成包裹不用提醒了');mutate(cancel);assert.equal(f.lifecycle.observe(cancel).closed.length,0);
 }
});

test('several pending matching instances remain unresolved instead of topic-wide cancellation',t=>{
 const f=fixture(t);f.lifecycle.observe(f.ingest('one','今天下午提醒我拿合成包裹'));f.lifecycle.observe(f.ingest('two','今天晚上提醒我拿合成包裹'));
 const before=f.runtime.store.all(f.scope).filter(m=>m.kind==='intent').map(m=>[m.id,m.revision,m.attributes.status]);
 assert.equal(f.lifecycle.observe(f.ingest('cancel','合成包裹不用提醒了')).closed.length,0);
 assert.deepEqual(f.runtime.store.all(f.scope).filter(m=>m.kind==='intent').map(m=>[m.id,m.revision,m.attributes.status]),before);
});
