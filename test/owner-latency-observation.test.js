import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {OwnerLatencyObservation} from '../adapters/aurabot/module/lib/owner-latency-observation.js';
import {HostContextMonitor} from '../adapters/aurabot/module/lib/host-context-monitor.js';
import {testRuntimeRoot} from '../scripts/lib/test-workspace.js';

const root=fileURLToPath(new URL('../',import.meta.url));
let index=0;
function fixture(t){
  const folder=path.join(testRuntimeRoot(root),'latency-'+(++index));fs.mkdirSync(folder,{recursive:true});
  const sdk=new Map(),host=new Map();let now=1000000,ticks=0,owner='100';
  const agent={session:{id:'session-owner'}},api={config:()=>({ownerQQ:owner}),dataDir:name=>path.join(folder,name),core:{hub:{chatOfSession:id=>['session-owner','owner'].includes(id)?'private:100':id==='session-group'?'group:100':null}},dsh:{on(name,fn){sdk.set(name,fn);return()=>sdk.delete(name);}},on(name,fn){host.set(name,fn);return()=>host.delete(name);}};
  const observer=new OwnerLatencyObservation(api,{clock:()=>now,monotonic:()=>ticks});observer.start();t.after(async()=>{observer.stop();await observer.flush();});
  const request=(id='input-one')=>({sessionId:agent.session.id,provider:'synthetic-provider',model:'synthetic-model',messages:[{id,role:'user',source:{kind:'aurabot'},content:[{type:'text',text:'PRIVATE SYNTHETIC SENTINEL'}]}]});
  const stream=async function*(chunks){for(const c of chunks)yield c;};
  return {observer,api,agent,sdk,host,request,stream,folder,advance(ms){now+=ms;ticks+=ms;},setOwner(v){owner=v;},events:()=>observer.state.events};
}
async function consume(stream){const out=[];for await(const c of stream)out.push(c);return out;}

test('passive owner stream keeps exact objects/order, counts lengths and exposes only local boundaries',async t=>{
  const f=fixture(t),request=Object.freeze(f.request()),before=JSON.stringify(request);
  const chunks=[{type:'text-delta',text:'PRIVATE OUTPUT SENTINEL'},{type:'block-end',index:0,block:{type:'text',text:'PRIVATE OUTPUT SENTINEL'}},{type:'finish',reason:{kind:'stop'}}];
  let calls=0;const call=f.observer.begin(request),out=await consume(f.observer.dispatch(call,()=>{calls++;return f.stream(chunks);}));
  assert.equal(calls,1);assert.equal(JSON.stringify(request),before);assert.deepEqual(out,chunks);out.forEach((c,i)=>assert.equal(c,chunks[i]));
  assert.deepEqual(f.events().filter(e=>e.call_id===call.id).map(e=>e.stage),['middleware_enter','middleware_dispatch','middleware_first_chunk','middleware_finish','middleware_end']);
  assert.equal(f.events().at(-1).delta_chars,23);assert.equal(f.events().at(-1).final_text_chars,23);
  assert.equal(f.observer.status().evidence_boundary.upstream_first_byte,'unknown');
  await f.observer.flush();const saved=fs.readFileSync(f.api.dataDir('owner-latency-observation.json'),'utf8');assert.ok(!saved.includes('PRIVATE'));assert.ok(!saved.includes('content'));
});

test('synchronous dispatch throws synchronously; promised rejection and iterator failure propagate by identity',async t=>{
  const f=fixture(t),error=new Error('PRIVATE error body');
  assert.throws(()=>f.observer.dispatch(f.observer.begin(f.request()),()=>{throw error;}),e=>e===error);
  await assert.rejects(consume(f.observer.dispatch(f.observer.begin(f.request()),()=>Promise.reject(error))),e=>e===error);
  await assert.rejects(consume(f.observer.dispatch(f.observer.begin(f.request()),async function*(){yield {type:'usage'};throw error;})),e=>e===error);
  assert.equal(f.events().filter(e=>e.stage==='middleware_end'&&e.outcome==='dispatch_threw').length,1);
  assert.equal(f.events().filter(e=>e.stage==='middleware_end'&&e.outcome==='stream_threw').length,2);
  assert.ok(!JSON.stringify(f.observer.state).includes(error.message));
});

test('consumer cancellation closes the downstream iterator once without fabricating a finish',async t=>{
  const f=fixture(t);let closed=0;
  for await(const c of f.observer.dispatch(f.observer.begin(f.request()),async function*(){try{yield {type:'text-delta',text:'x'};yield {type:'finish',reason:{kind:'stop'}};}finally{closed++;}})){break;}
  assert.equal(closed,1);assert.equal(f.events().at(-1).outcome,'interrupted');assert.equal(f.events().at(-1).finish_seen,false);
});

test('SDK claims/attempts and QQ receipt retain exact identities with unresolved cross-layer links',async t=>{
  const f=fixture(t),message=f.request().messages[0],emit=(name,extra)=>f.sdk.get(name)({agent:f.agent,...extra});
  emit('agent/inbox/inserted',{message});emit('agent/inbox/claimed',{message,turn:7});
  emit('agent/assistant-stream',{frame:{type:'start',attemptId:'attempt-7',turn:7,step:2,revision:1}});
  const call=f.observer.begin(f.request());assert.equal(call.attempt_id,'attempt-7');assert.equal(call.input_id,'input-one');
  emit('agent/assistant-stream',{frame:{type:'chunk',attemptId:'attempt-7',time:1000010,chunk:{type:'text-delta',text:'PRIVATE SDK SENTINEL'}}});
  await consume(f.observer.dispatch(call,()=>f.stream([{type:'finish',reason:{kind:'stop'}}])));
  emit('agent/assistant-stream',{frame:{type:'end',attemptId:'attempt-7',outcome:{kind:'committed',eventType:'assistant/message',seq:23}}});
  f.host.get('message')({chatId:'private:100',userId:'100',messageId:'qq-in-1',text:'PRIVATE QQ SENTINEL',raw:{time:1000}});
  f.host.get('activity')({kind:'out',chatId:'private:100',reply:'PRIVATE SENTINEL',deliveryConfirmed:false,messageIds:['not-confirmed']});
  f.host.get('activity')({kind:'out',chatId:'private:100',reply:'PRIVATE SENTINEL',deliveryConfirmed:true,messageIds:['qq-out-1']});
  assert.equal(f.events().find(e=>e.stage==='sdk_attempt_end').seq,23);assert.equal(f.events().filter(e=>e.stage==='qq_delivery_confirmed').length,1);
  const receipt=f.events().find(e=>e.stage==='qq_delivery_confirmed');assert.equal(receipt.input_id,null);assert.equal(receipt.attempt_id,null);assert.equal(receipt.link,'unknown');
  assert.ok(!JSON.stringify(f.observer.state).includes('PRIVATE'));
});

test('other contacts, groups, isolated sessions, owner changes and ambiguous routing cannot enter the campaign',t=>{
  const f=fixture(t),before=f.events().length;
  for(const sessionId of ['session-other','session-group','thinkstar-panel-evaluation:11111111-1111-4111-8111-111111111111'])assert.equal(f.observer.begin({...f.request(),sessionId}),null);
  f.host.get('message')({chatId:'group:100',userId:'100',text:'PRIVATE'});f.host.get('activity')({kind:'out',chatId:'private:other',deliveryConfirmed:true});
  f.api.core.hub.chatOfSession=id=>id==='owner'?'private:other':'private:100';assert.equal(f.observer.begin(f.request()),null);
  assert.equal(f.events().length,before);f.setOwner('200');assert.equal(f.observer.begin(f.request()),null);assert.equal(f.observer.status().recording,false);
});

test('three natural slow attempts stop diagnostics, never stop dispatch or shorten output',async t=>{
  const f=fixture(t);let calls=0;
  for(let i=0;i<4;i++){
    const call=f.observer.begin(f.request('input-'+i)),out=await consume(f.observer.dispatch(call,async function*(){calls++;f.advance(60001);yield {type:'text-delta',text:'same full output'};yield {type:'finish',reason:{kind:'stop'}};}));assert.equal(out.length,2);
  }
  assert.equal(calls,4);assert.equal(f.observer.state.slow_requests,3);assert.equal(f.observer.status().stop_reason,'slow_request_limit');assert.equal(f.events().filter(e=>e.stage==='middleware_enter').length,3);
});

test('thirty minute wall window expires while a stream continues, and HMR cannot rearm it',async t=>{
  const f=fixture(t),call=f.observer.begin(f.request()),out=await consume(f.observer.dispatch(call,async function*(){f.advance(30*60*1000+1);yield {type:'text-delta',text:'full output survives'};yield {type:'finish',reason:{kind:'stop'}};}));
  assert.equal(out.length,2);assert.equal(f.observer.status().stop_reason,'window_elapsed');await f.observer.flush();f.observer.stop();
  const reloaded=new OwnerLatencyObservation(f.api,{clock:()=>1000000+30*60*1000+2});reloaded.start();t.after(()=>reloaded.stop());assert.equal(reloaded.status().recording,false);assert.equal(reloaded.state.started_at,1000000);
});

test('HMR resumes original deadline; IO errors and absent host capabilities are harmless',async t=>{
  const f=fixture(t);await f.observer.flush();const first=f.observer.state.started_at,deadline=f.observer.state.deadline;f.observer.stop();f.advance(1000);
  const resumed=new OwnerLatencyObservation(f.api,{clock:()=>1001000});resumed.start();t.after(async()=>{resumed.stop();await resumed.flush();});assert.equal(resumed.state.started_at,first);assert.equal(resumed.state.deadline,deadline);
  await resumed.flush();resumed.stop();await resumed.flush();fs.unlinkSync(f.api.dataDir('owner-latency-observation.json'));fs.mkdirSync(f.api.dataDir('owner-latency-observation.json'));
  const bad=new OwnerLatencyObservation(f.api);bad.start();assert.equal(bad.status().recording,false);assert.doesNotThrow(()=>bad.dispatch(null,()=>42));bad.stop();
  const absent=new OwnerLatencyObservation({});absent.start();assert.equal(absent.dispatch(null,()=>17),17);absent.stop();
});

test('concurrent/retried requests keep independent call ids and do not invent attempt ownership',async t=>{
  const f=fixture(t),a=f.observer.begin(f.request('input-a')),b=f.observer.begin(f.request('input-b'));assert.notEqual(a.id,b.id);assert.equal(a.attempt_id,null);
  await Promise.all([consume(f.observer.dispatch(a,()=>f.stream([{type:'finish',reason:{kind:'stop'}}]))),consume(f.observer.dispatch(b,()=>f.stream([{type:'finish',reason:{kind:'max-tokens'}}])))]);
  assert.equal(f.events().filter(e=>e.stage==='middleware_end').length,2);assert.equal(f.events().find(e=>e.stage==='middleware_enter'&&e.call_id===a.id).latest_visible_input_id,'input-a');assert.equal(f.events().find(e=>e.stage==='middleware_enter'&&e.call_id===b.id).latest_visible_input_id,'input-b');assert.equal(a.input_id,null);assert.equal(b.input_id,null);
});

test('schedule input never inherits an older owner input id or an unrelated active SDK attempt',t=>{
  const f=fixture(t),message=f.request().messages[0];
  f.sdk.get('agent/inbox/claimed')({agent:f.agent,message,turn:7});f.sdk.get('agent/assistant-stream')({agent:f.agent,frame:{type:'start',attemptId:'attempt-old',turn:7,step:1}});
  const request=f.request();request.messages.push({id:'scheduled-input',role:'user',source:{kind:'schedule'},content:[{type:'text',text:'PRIVATE reminder'}]},{id:'snapshot',role:'user',source:{kind:'runtime-context'},content:[{type:'text',text:'PRIVATE snapshot'}]});
  const call=f.observer.begin(request);assert.equal(call.input_id,null);assert.equal(call.attempt_id,null);assert.equal(f.events().at(-1).latest_visible_input_id,'scheduled-input');assert.equal(f.events().at(-1).source_kind,'schedule');assert.equal(f.events().at(-1).speaker_role,null);
  f.sdk.get('agent/inbox/claimed')({agent:f.agent,message:request.messages[1],turn:8});f.sdk.get('agent/assistant-stream')({agent:f.agent,frame:{type:'start',attemptId:'attempt-schedule',turn:8,step:1}});
  const bound=f.observer.begin(request);assert.equal(bound.input_id,'scheduled-input');assert.equal(bound.attempt_id,'attempt-schedule');assert.equal(bound.turn,8);
});

test('immediate reload before asynchronous checkpoint cannot rearm the diagnostic window',async t=>{
  const f=fixture(t),deadline=f.observer.state.deadline;f.observer.stop();
  const reloaded=new OwnerLatencyObservation(f.api,{clock:()=>1000001});reloaded.start();t.after(async()=>{reloaded.stop();await reloaded.flush();});
  assert.equal(reloaded.state.started_at,1000000);assert.equal(reloaded.state.deadline,deadline);
  await f.observer.flush();await reloaded.flush();
});

test('monitor observes owner without a pending recall and preserves ordinary receipt/dispatch logic',async t=>{
  const f=fixture(t);f.observer.stop();await f.observer.flush();let saved=0,calls=0;
  const monitor=new HostContextMonitor(f.api,{active:()=>true,clock:()=>1000000,load:()=>null,save:()=>saved++,valid:()=>false});monitor.start();t.after(async()=>{monitor.stop();await monitor.latency.flush();});
  const chunk={type:'finish',reason:{kind:'stop'}},out=await consume(f.sdk.get('llm/stream')(f.request(),()=>{calls++;return f.stream([chunk]);}));
  assert.equal(out[0],chunk);assert.equal(calls,1);assert.equal(saved,0);assert.equal(monitor.status().requests,0);assert.ok(monitor.latency.state.events.some(e=>e.stage==='middleware_end'));
  const error=Error('synthetic');assert.throws(()=>monitor.observe(f.request(),()=>{throw error;}),e=>e===error);
});

test('malformed or throwing diagnostic metadata and failed telemetry never prevent the original synchronous dispatch',async t=>{
  const f=fixture(t);f.observer.stop();await f.observer.flush();const monitor=new HostContextMonitor(f.api,{active:()=>true,clock:()=>1000000,load:()=>null,save:()=>{},valid:()=>false});monitor.start();t.after(async()=>{monitor.stop();await monitor.latency.flush();});
  const requests=[{...f.request(),messages:{}},{...f.request(),get messages(){throw Error('PRIVATE getter error');}}];let calls=0;
  for(const request of requests){const stream=monitor.observe(request,()=>{calls++;return f.stream([{type:'finish',reason:{kind:'stop'}}]);});assert.equal(calls,requests.indexOf(request)+1);assert.equal((await consume(stream)).length,1);}
  monitor.latency.begin=()=>{throw Error('PRIVATE diagnostic error');};assert.equal(monitor.observe(f.request(),()=>{calls++;return 17;}),17);assert.equal(calls,3);
  const request=f.request(),observer=f.observer;observer.closed=false;observer.record=()=>{throw Error('PRIVATE diagnostic record error');};assert.equal(observer.dispatch({id:'synthetic'},()=>23),23);
});

test('global unobserved SDK chunks/end avoid route lookups; tracked owner frames keep live privacy checks',t=>{
  const f=fixture(t),original=f.api.core.hub.chatOfSession;let lookups=0;
  f.api.core.hub.chatOfSession=id=>{lookups++;return original(id);};
  const emit=(agent,frame)=>f.sdk.get('agent/assistant-stream')({agent,frame}),foreign={session:{id:'session-foreign'}};
  for(let i=0;i<100;i++)emit(foreign,{type:'chunk',attemptId:'foreign-attempt',chunk:{type:'text-delta',text:'PRIVATE FOREIGN'}});
  emit(foreign,{type:'end',attemptId:'foreign-attempt',outcome:{kind:'abandoned'}});emit(f.agent,{type:'chunk',attemptId:'owner-unobserved',chunk:{type:'usage'}});
  emit({session:{id:null}},{type:'start',attemptId:'valid-attempt'});emit(f.agent,{type:'start',attemptId:''});assert.equal(lookups,0);
  emit(foreign,{type:'start',attemptId:'foreign-attempt',turn:1,step:1});assert.equal(lookups,2);assert.equal(f.observer.frames.has('session-foreign'),false);
  lookups=0;emit(foreign,{type:'chunk',attemptId:'foreign-attempt',chunk:{type:'usage'}});assert.equal(lookups,0);
  emit(f.agent,{type:'start',attemptId:'owner-tracked',turn:1,step:1});assert.equal(lookups,2);
  lookups=0;emit(f.agent,{type:'chunk',attemptId:'different-attempt',chunk:{type:'usage'}});assert.equal(lookups,0);
  emit(f.agent,{type:'chunk',attemptId:'owner-tracked',time:1000010,chunk:{type:'usage'}});assert.equal(lookups,2);assert.equal(f.events().filter(e=>e.stage==='sdk_first_chunk').length,1);
  lookups=0;emit(f.agent,{type:'chunk',attemptId:'owner-tracked',time:1000011,chunk:{type:'usage'}});assert.equal(lookups,2,'subsequent tracked chunks still recheck current owner route');
  f.api.core.hub.chatOfSession=()=>{lookups++;return 'private:other';};lookups=0;const before=f.events().length;
  emit(f.agent,{type:'end',attemptId:'owner-tracked',outcome:{kind:'committed',eventType:'assistant/message',seq:40}});assert.equal(lookups,2);assert.equal(f.events().length,before,'route changes cannot produce private owner receipts');
  f.api.core.hub.chatOfSession=id=>{lookups++;return original(id);};lookups=0;
  emit(f.agent,{type:'end',attemptId:'owner-tracked',outcome:{kind:'committed',eventType:'assistant/message',seq:40}});assert.equal(lookups,2);assert.equal(f.observer.frames.has('session-owner'),false);
  lookups=0;emit(f.agent,{type:'chunk',attemptId:'owner-tracked',chunk:{type:'usage'}});assert.equal(lookups,0);
});
