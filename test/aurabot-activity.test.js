import test from 'node:test';
import assert from 'node:assert/strict';
import {V5Runtime} from '../core/v5-runtime.js';
import {observeHostActivity} from '../adapters/aurabot/module/lib/host-activity.js';
import {digest} from '../core/v5-store.js';

test('owned session final text joins an empty-memory turn and tool logs never become social activity',t=>{
  const r=new V5Runtime(),scope=r.addScope({persona_id:'aurabot:test',scope:'private:100'}).id,listeners=new Map();t.after(()=>r.close());
  const source=r.ingest({scope,text:'你好',provenance:{speaker_id:'100'}}),recall=r.query({scope,query:'不相关的内容'});assert.equal(recall.context.length,0);r.dialogue.prepared(recall,{sessionId:'abc',chatId:'private:100',input_source_ids:[source.source_id]});
  const api={dsh:{on:(name,fn)=>{listeners.set(name,fn);return()=>listeners.delete(name);}},core:{hub:{isOwnedSession:id=>id==='session-abc',chatOfSession:()=> 'private:100'}}};
  const stop=observeHostActivity(api,{runtime:r,active:()=>true,allowedChat:id=>id==='private:100',persona:()=> 'aurabot:test'}),session={id:'session-abc'},emit=(type,data)=>listeners.get('session/event')(session,{type,data});
  emit('turn/start',{turn:1});emit('assistant/message',{turn:1,message:{content:[{type:'text',text:'你好，我在这里。'}]}});emit('turn/end',{turn:1,reason:{kind:'completed'}});
  const turn=r.dialogue.get('dialogue_turns',recall.id);assert.equal(turn.reply,'你好，我在这里。');assert.equal(turn.delivery,'completed_session_output_not_delivery');
  const sentinel={unchanged:true};assert.equal(listeners.get('tools/pre-execute')({name:'search',callId:'one',arguments:{secret:'not_stored'},agent:{session}},()=>sentinel),sentinel);
  emit('tool/result',{message:{toolCallId:'one',content:[{type:'text',text:'private tool result must not be copied'}]}});
  const tools=r.dialogue.list({category:'tool'}).items;assert.equal(tools.length,1);assert.equal(tools[0].status,'result_observed');assert.ok(!JSON.stringify(tools).includes('not_stored'));assert.equal(r.dialogue.list({category:'interaction'}).items.length,0);
  stop();assert.equal(listeners.size,0);
});
test('unrelated DSH sessions and a changed persona cannot be attributed to the previous dialogue',t=>{
  const r=new V5Runtime(),listeners=new Map();t.after(()=>r.close());const stop=observeHostActivity({dsh:{on:(n,f)=>{listeners.set(n,f);return()=>listeners.delete(n);}},core:{hub:{isOwnedSession:()=>false,chatOfSession:()=> 'private:100'}}},{runtime:r,active:()=>true,allowedChat:()=>true,persona:()=> 'test'});
  listeners.get('session/event')({id:'unowned'},{type:'assistant/message',data:{message:{content:[{type:'text',text:'Unrelated conversation'}]}}});assert.equal(r.store.stats().sources,0);assert.equal(r.dialogue.list().items.length,0);stop();
});

test('a slow second input in one host turn keeps its own reply and never overwrites the first input',t=>{
  let now=1000000;const r=new V5Runtime({clock:()=>now}),listeners=new Map();t.after(()=>r.close());
  const scope=r.addScope({persona_id:'aurabot:test',scope:'private:100'}).id;
  const prepare=text=>{const source=r.ingest({scope,text,provenance:{speaker_id:'100'}}),recall=r.query({scope,query:text});r.dialogue.prepared(recall,{sessionId:'abc',chatId:'private:100',input_source_ids:[source.source_id]});return recall;};
  const first=prepare('合成第一条输入');
  const api={dsh:{on:(name,fn)=>{listeners.set(name,fn);return()=>listeners.delete(name);}},core:{hub:{isOwnedSession:id=>id==='session-abc',chatOfSession:()=> 'private:100'}}};
  const stop=observeHostActivity(api,{runtime:r,active:()=>true,allowedChat:()=>true,persona:()=> 'aurabot:test'});t.after(stop);
  const emit=(type,data)=>listeners.get('session/event')({id:'session-abc'},{type,data,time:now});emit('turn/start',{turn:7});
  r.dialogue.observeReply({scope,turn_id:first.id,session_id:'abc',text:'第一条的合成回复'});
  now+=1000;const second=prepare('合成第二条输入');
  now+=18*60000;const answer='第二条的合成回复';
  const row=r.store.sql('SELECT json FROM recalls WHERE id=?').get(second.id),recall=JSON.parse(row.json);
  recall.host_receipts=[{id:'request-second',session_id:'session-abc',completion:'completed',output_digest:digest(answer)}];r.store.recall(recall);
  assert.equal(r.dialogue.observeReply({scope,turn_id:second.id,session_id:'abc',text:answer}),null,'time-only correlation remains bounded');
  assert.equal(r.dialogue.observeReply({scope,turn_id:second.id,session_id:'abc',text:answer,request_receipt_id:'request-second'}).association,'verified_model_request');
  emit('assistant/message',{turn:7,message:{content:[{type:'text',text:answer}]}});emit('turn/end',{turn:7,reason:{kind:'completed'}});
  const a=r.dialogue.get('dialogue_turns',first.id),b=r.dialogue.get('dialogue_turns',second.id);
  assert.equal(a.reply,'第一条的合成回复');assert.equal(a.output_finalized,false);assert.equal(b.reply,answer);assert.equal(b.output_finalized,true);assert.equal(b.host_turn_id,'7');
});

test('completed request binding refuses wrong output, session, receipt and incomplete streams',t=>{
  let now=1000000;const r=new V5Runtime({clock:()=>now});t.after(()=>r.close());const scope=r.addScope({persona_id:'aurabot:test',scope:'private:100'}).id;
  const recall=r.query({scope,query:'合成输入'});r.dialogue.prepared(recall,{sessionId:'abc',chatId:'private:100'});
  recall.host_receipts=[{id:'request',session_id:'session-abc',completion:'completed',output_digest:digest('合成回答')},{id:'pending',session_id:'abc',completion:'pending',output_digest:digest('合成回答')}];r.store.recall(recall);now+=20*60000;
  for(const change of [{text:'不同回答'},{session_id:'other'},{request_receipt_id:'unknown'},{request_receipt_id:'pending'}])assert.equal(r.dialogue.observeReply({scope,turn_id:recall.id,session_id:'abc',text:'合成回答',request_receipt_id:'request',...change}),null);
  assert.ok(r.dialogue.observeReply({scope,turn_id:recall.id,session_id:'abc',text:'合成回答',request_receipt_id:'request'}));
});

test('a valid long reply finalizes by its complete digest while its display preview remains bounded',t=>{
  const r=new V5Runtime(),listeners=new Map();t.after(()=>r.close());const scope=r.addScope({persona_id:'aurabot:test',scope:'private:100'}).id,recall=r.query({scope,query:'合成长文输入'});
  r.dialogue.prepared(recall,{sessionId:'abc',chatId:'private:100'});
  const stop=observeHostActivity({dsh:{on:(n,f)=>{listeners.set(n,f);return()=>listeners.delete(n);}},core:{hub:{isOwnedSession:()=>true,chatOfSession:()=> 'private:100'}}},{runtime:r,active:()=>true,allowedChat:()=>true,persona:()=> 'aurabot:test'});t.after(stop);
  const emit=(type,data)=>listeners.get('session/event')({id:'session-abc'},{type,data});emit('turn/start',{turn:8});
  const text='合成长回复。'.repeat(900);r.dialogue.observeReply({scope,turn_id:recall.id,session_id:'abc',text});
  emit('assistant/message',{turn:8,message:{content:[{type:'text',text}]}});emit('turn/end',{turn:8,reason:{kind:'completed'}});
  const turn=r.dialogue.get('dialogue_turns',recall.id);assert.equal(turn.reply.length,4000);assert.equal(turn.reply_digest,digest(text));assert.equal(turn.output_finalized,true);
  assert.equal(r.dialogue.completedReplyTurn({scope,session_id:'abc',text:'不同正文'}),null);
});
