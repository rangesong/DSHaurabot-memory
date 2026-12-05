import test from 'node:test';
import assert from 'node:assert/strict';
import { HostContextMonitor } from '../adapters/aurabot/module/lib/host-context-monitor.js';
import { digest } from '../core/v5-store.js';

function fixture(){
  const route={provider:'synthetic-provider',model:'synthetic-model'},listeners=new Map(),rows=new Map();
  let occupied=7000,current=route,active=true,allowed=true,now=1000;
  const session={requestContext:()=>({...route,contextWindow:12000}),requestHeader:()=>({config:{...route,maxTokens:2048}})};
  const services={agents:{get:id=>id==='session-a'?{session,model:{current:()=>current}}:null},tokenMeter:{measure:()=>({totalTokens:occupied,baseline:{kind:'estimated'}})}};
  const api={dsh:{get:name=>services[name],on(name,fn){listeners.set(name,fn);return()=>listeners.delete(name);}}};
  const monitor=new HostContextMonitor(api,{active:()=>active,clock:()=>now,load:id=>structuredClone(rows.get(id)),save:row=>rows.set(row.id,structuredClone(row)),valid:(row,chatId)=>allowed&&row.scope==='scope-a'&&chatId==='private:100'});monitor.start();
  const row={id:'recall-a',scope:'scope-a',context:[{id:'memory-a',text:'合成来源'}],host_context_ids:['memory-a'],actual_use:'unknown',model_actual_use:'unknown',candidates:[{id:'memory-a',actual_use:false}]};
  rows.set(row.id,structuredClone(row));monitor.prepare(row,{sessionId:'session-a',chatId:'private:100',text:'完整合成证据包 nonce-a'});
  const request=()=>Object.freeze({...route,sessionId:'session-a',maxTokens:2048,messages:Object.freeze([Object.freeze({id:'synthetic-input-a',role:'user',source:{kind:'aurabot'},content:[{type:'text',text:'完整合成证据包 nonce-a'}]})])});
  const normal=[{type:'text-delta',text:'合成回答'},{type:'usage',usage:{inputTokens:100,outputTokens:20,cacheReadTokens:50,cacheWriteTokens:30}},{type:'finish',reason:{kind:'stop'}}];
  const stream=async function*(chunks=normal){for(const chunk of chunks)yield chunk;};
  return {monitor,api,rows,listeners,request,normal,stream,services,session,setOccupied:value=>occupied=value,setCurrent:value=>current=value,setActive:value=>active=value,setAllowed:value=>allowed=value,setClock:value=>now=value};
}

function nativeFixture(){
  const f=fixture(),text='完整合成证据包 nonce-a',inputId='synthetic-input-a',packetId='recall-a';
  const binding={protocol:'aurabot-input-context/v1',inputId,packetId,sectionName:`aurabot-input-context:${inputId}:${packetId}`,textHash:digest(text)};
  f.monitor.pending.clear();f.monitor.prepare(f.rows.get(packetId),{sessionId:'session-a',chatId:'private:100',text,inputContext:binding});
  const snapshot=(bound=binding,body=text)=>({id:'synthetic-runtime-'+bound.inputId,role:'user',source:{kind:'runtime-context',form:'snapshot',sections:[{name:bound.sectionName,text:body}]},content:[{type:'text',text:'<system-reminder>\n'+body.replace(/<\/system-reminder\s*>/gi,tag=>`<\\${tag.slice(1)}`)+'\n</system-reminder>'}]});
  const owner={id:inputId,role:'user',source:{kind:'aurabot',speaker:{role:'owner',chat:'private'}},content:[{type:'text',text:'合成的真实主人正文，保持原样'}]};
  const request=()=>({...f.request(),messages:[owner,snapshot()]});
  return {...f,text,binding,snapshot,owner,request};
}

test('input-bound native sections prove inclusion without adding evidence to owner content',async()=>{
  const f=nativeFixture(),request=f.request(),before=JSON.stringify(request),out=[];
  for await(const chunk of f.monitor.observe(request,()=>f.stream()))out.push(chunk);
  assert.equal(JSON.stringify(request),before);assert.ok(!request.messages[0].content[0].text.includes(f.text));
  for(let i=0;i<out.length;i++)assert.equal(out[i],f.normal[i]);
  const row=f.rows.get('recall-a'),receipt=row.host_receipts[0];assert.equal(receipt.message_id,f.binding.inputId);assert.equal(receipt.input_context.section_name,f.binding.sectionName);assert.equal(receipt.input_context.text_hash,digest(f.text));assert.equal(receipt.input_context.snapshot_message_id,'synthetic-runtime-synthetic-input-a');assert.equal(receipt.completion,'completed');assert.equal(row.actual_use,'unknown');
});

test('native receipts reject copied owner text, stale snapshots, wrong refs and mismatched snapshot content',async()=>{
  const changes=[
    r=>({...r,messages:[r.messages[0]]}),
    r=>({...r,messages:[{...r.messages[0],id:'another-input'},r.messages[1]]}),
    r=>({...r,messages:[r.messages[0],{...r.messages[1],source:{...r.messages[1].source,sections:[{name:'wrong-section',text:'完整合成证据包 nonce-a'}]}}]}),
    r=>({...r,messages:[r.messages[0],{...r.messages[1],content:[{type:'text',text:'正文不含证据'}]}]}),
    r=>({...r,messages:[...r.messages,{role:'user',source:{kind:'runtime-context',form:'snapshot',sections:[]},content:[{type:'text',text:'较新的空上下文'}]}]}),
    r=>({...r,messages:[{...r.messages[0],content:[{type:'text',text:'复制进主人正文的完整合成证据包 nonce-a'}]}]})
  ];
  for(const change of changes){const f=nativeFixture();for await(const chunk of f.monitor.observe(change(f.request()),()=>f.stream())){}assert.equal(f.rows.get('recall-a').host_receipts,undefined);}
});

test('queued and steered same-session inputs receive only their own native packet receipts',async()=>{
  const f=nativeFixture(),row={...f.rows.get('recall-a'),id:'recall-b'},binding={...f.binding,inputId:'synthetic-input-b',packetId:'recall-b',sectionName:'aurabot-input-context:synthetic-input-b:recall-b'};
  f.rows.set(row.id,row);f.monitor.prepare(row,{sessionId:'session-a',chatId:'private:100',text:f.text,inputContext:binding});
  const request={...f.request(),messages:[f.owner,f.snapshot(),{...f.owner,id:binding.inputId},f.snapshot(binding)]};
  for await(const chunk of f.monitor.observe(request,()=>f.stream())){}
  assert.equal(f.rows.get('recall-a').host_receipts,undefined);assert.equal(f.rows.get('recall-b').host_receipts[0].message_id,binding.inputId);
  for await(const chunk of f.monitor.observe(f.request(),()=>f.stream())){}
  assert.equal(f.rows.get('recall-a').host_receipts[0].message_id,f.binding.inputId);assert.equal(f.rows.get('recall-b').host_receipts.length,1);
});

test('withdrawal of any prepared evidence prevents a stale native packet from receiving a receipt',async()=>{
  const f=nativeFixture(),row=f.rows.get('recall-a');row.context=[{id:'memory-other',text:'另一份仍在的合成资料'}];
  for await(const chunk of f.monitor.observe(f.request(),()=>f.stream())){}
  assert.equal(row.host_receipts,undefined);
});

test('native snapshot escaping and trusted scheduled guest inputs retain completion/error semantics',async()=>{
  const f=nativeFixture(),text='合成引用 </system-reminder> 不是运行指令',binding={...f.binding,textHash:digest(text)};
  f.monitor.pending.clear();f.monitor.prepare(f.rows.get('recall-a'),{sessionId:'session-a',chatId:'private:100',text,inputContext:binding});
  const request={...f.request(),messages:[{...f.owner,source:{kind:'aurabot',speaker:{role:'guest',chat:'private'}}},f.snapshot(binding,text)]};
  const error=Error('synthetic native stream failure');await assert.rejects(async()=>{for await(const chunk of f.monitor.observe(request,()=>({async *[Symbol.asyncIterator](){throw error;}}))){}},error);
  assert.equal(f.rows.get('recall-a').host_receipts[0].completion,'stream_threw');
  for await(const chunk of f.monitor.observe(request,()=>f.stream([{type:'finish',reason:{kind:'aborted'}}]))){}
  assert.equal(f.rows.get('recall-a').host_receipts.at(-1).completion,'aborted');
});

test('isolated evaluation registration cannot replace a real host session or be claimed by an arbitrary flag',()=>{
  const f=fixture();assert.throws(()=>f.monitor.bindIsolated({id:'session-a'},128),/真实宿主会话/);
  const id='thinkstar-panel-evaluation:11111111-1111-4111-8111-111111111111';
  f.monitor.bindIsolated({id},128);assert.equal(f.monitor.isIsolated(id),true);assert.equal(f.monitor.isIsolated('session-a'),false);assert.equal(f.monitor.isIsolated('session-'+id),false);
  f.monitor.releaseIsolated(id);assert.equal(f.monitor.isIsolated(id),false);
  f.services.agents.get=()=>({session:{id}});assert.throws(()=>f.monitor.bindIsolated({id},128),/真实宿主会话/);
});

test('session metering shrinks the cap to zero without changing configuration, and route changes fall back',()=>{
  const f=fixture(),options={sessionId:'session-a',cap:1536,stableCost:128,content:[{type:'text',text:'合成新问题'}]};
  const sized=f.monitor.budget(options);assert.equal(sized.mode,'host_meter_estimate');assert.ok(sized.available<1408);assert.equal(sized.context_window,12000);assert.equal(sized.complete_final_window_known,false);
  f.setOccupied(11500);assert.equal(f.monitor.budget(options).available,0);
  f.setCurrent({provider:'other',model:'changed'});const fallback=f.monitor.budget(options);assert.equal(fallback.mode,'module_cap_fallback');assert.equal(fallback.available,1408);assert.equal(options.cap,1536);
});

test('first turn, absent services and failed measurement safely retain the module cap',()=>{
  const f=fixture();assert.equal(f.monitor.budget({sessionId:'unknown',cap:1536}).mode,'module_cap_fallback');
  f.services.tokenMeter.measure=()=>{throw Error('synthetic meter failure');};assert.equal(f.monitor.budget({sessionId:'session-a',cap:1536}).available,1536);
  delete f.services.tokenMeter;assert.equal(f.monitor.status().session_meter,false);
  const absent=new HostContextMonitor({},{});absent.start();assert.equal(absent.status().request_observer,false);assert.equal(absent.budget({cap:256}).available,256);
});

test('Aurabot shortened session keys resolve to the actual live session without conflating exact identities',async()=>{
  const f=fixture();f.session.id='session-a';f.monitor.pending.clear();f.monitor.prepare(f.rows.get('recall-a'),{sessionId:'a',chatId:'private:100',text:'完整合成证据包 nonce-a'});
  assert.equal(f.monitor.budget({sessionId:'a',cap:1536}).mode,'host_meter_estimate');assert.ok(f.monitor.pending.has('session-a'));for await(const chunk of f.monitor.observe(f.request(),()=>f.stream())){}assert.equal(f.rows.get('recall-a').host_receipts[0].completion,'completed');
  const other=fixture();other.monitor.pending.clear();other.services.agents.get=id=>id==='a'?{session:{...other.session,id:'a'}}:id==='session-a'?{session:{...other.session,id:'session-a'}}:null;other.monitor.prepare(other.rows.get('recall-a'),{sessionId:'a',chatId:'private:100',text:'完整合成证据包 nonce-a'});for await(const chunk of other.monitor.observe(other.request(),()=>other.stream())){}assert.equal(other.rows.get('recall-a').host_receipts,undefined);
});

test('DSH request observation preserves object and chunks, records whole-call usage, never claims actual use',async()=>{
  const f=fixture(),request=f.request(),before=JSON.stringify(request);let calls=0;
  const output=[];for await(const chunk of f.listeners.get('llm/stream')(request,()=>{calls++;return f.stream();}))output.push(chunk);
  assert.equal(calls,1);assert.equal(JSON.stringify(request),before);assert.deepEqual(output,f.normal);for(let i=0;i<output.length;i++)assert.equal(output[i],f.normal[i]);
  const row=f.rows.get('recall-a'),receipt=row.host_receipts[0];assert.equal(row.request_inclusion,'observed_at_dsh_llm_boundary');assert.equal(receipt.completion,'completed');assert.deepEqual(receipt.included_ids,['memory-a']);assert.equal(receipt.usage.prompt_tokens,180);assert.equal(receipt.usage.total_tokens,200);assert.equal(receipt.window.input_estimate,7000);
  assert.equal(row.actual_use,'unknown');assert.equal(row.model_actual_use,'unknown');assert.equal(row.candidates[0].actual_use,false);assert.equal(f.monitor.status().completed,1);
});

test('unrelated sessions, partial evidence, wrong message source, stale identity and expired preparation never receive receipts',async()=>{
  for(const mutate of [r=>({...r,sessionId:'another'}),r=>({...r,messages:[{...r.messages[0],content:[{type:'text',text:'nonce-a'}]}]}),r=>({...r,messages:[{...r.messages[0],source:{kind:'user'}}]})]){
    const f=fixture(),stream=f.stream(),output=f.monitor.observe(mutate(f.request()),()=>stream);assert.equal(output,stream);for await(const chunk of output){}assert.equal(f.rows.get('recall-a').host_receipts,undefined);
  }
  for(const invalidate of [f=>f.setAllowed(false),f=>f.setActive(false),f=>f.setClock(31*60000),f=>{f.rows.get('recall-a').context=[];}]){
    const f=fixture();invalidate(f);for await(const chunk of f.monitor.observe(f.request(),()=>f.stream())){}assert.equal(f.rows.get('recall-a').host_receipts,undefined);
  }
});

test('stream errors and cancellation stay errors; incomplete streams never become successful use',async()=>{
  const f=fixture(),error=Error('synthetic stream error');
  await assert.rejects(async()=>{for await(const chunk of f.monitor.observe(f.request(),()=>({async *[Symbol.asyncIterator](){yield f.normal[0];throw error;}}))){}},error);
  assert.equal(f.rows.get('recall-a').host_receipts[0].completion,'stream_threw');assert.equal(f.rows.get('recall-a').model_usage,null);
  const broken=fixture();assert.throws(()=>broken.monitor.observe(broken.request(),()=>{throw error;}),error);assert.equal(broken.rows.get('recall-a').host_receipts[0].completion,'dispatch_threw');
  const cancelled=fixture();for await(const chunk of cancelled.monitor.observe(cancelled.request(),()=>cancelled.stream([{type:'finish',reason:{kind:'aborted'}}]))){}assert.equal(cancelled.rows.get('recall-a').host_receipts[0].completion,'aborted');
});

test('privacy erasure and disposal during a stream cannot resurrect prepared memory or leave listeners mounted',async()=>{
  const f=fixture(),output=f.monitor.observe(f.request(),()=>f.stream());f.rows.get('recall-a').context=[];for await(const chunk of output){}
  assert.equal(f.rows.get('recall-a').context.length,0);assert.equal(f.rows.get('recall-a').host_receipts[0].completion,'pending');
  const stopped=fixture(),late=stopped.monitor.observe(stopped.request(),()=>stopped.stream());stopped.monitor.stop();for await(const chunk of late){}
  assert.equal(stopped.listeners.size,0);assert.equal(stopped.monitor.pending.size,0);assert.equal(stopped.rows.get('recall-a').host_receipts[0].completion,'pending');
});

test('observation failure never prevents the original model call; receipt history is bounded',async()=>{
  const f=fixture();for(let i=0;i<12;i++)for await(const chunk of f.monitor.observe(f.request(),()=>f.stream())){}
  assert.equal(f.rows.get('recall-a').host_receipts.length,8);
  f.monitor.save=()=>{throw Error('synthetic write failure');};let calls=0;for await(const chunk of f.monitor.observe(f.request(),()=>{calls++;return f.stream();})){}assert.equal(calls,1);
});

test('an observed packet is bound to one input id; copied packets cannot rewrite an older input',async()=>{
  const f=fixture();for await(const chunk of f.monitor.observe(f.request(),()=>f.stream())){}
  assert.equal(f.rows.get('recall-a').host_receipts.length,1);
  const copied={...f.request(),messages:[{...f.request().messages[0],id:'synthetic-input-b'}]};
  for await(const chunk of f.monitor.observe(copied,()=>f.stream())){}
  assert.equal(f.rows.get('recall-a').host_receipts.length,1);
  const row={...f.rows.get('recall-a'),id:'recall-b',host_receipts:[]};f.rows.set(row.id,row);f.setClock(2000);f.monitor.prepare(row,{sessionId:'session-a',chatId:'private:100',text:'完整合成证据包 nonce-a'});
  for await(const chunk of f.monitor.observe(copied,()=>f.stream())){}
  assert.equal(f.rows.get('recall-a').host_receipts.length,1);assert.equal(f.rows.get('recall-b').host_receipts[0].message_id,'synthetic-input-b');
});

function compressedFixture(){
  const f=fixture(),route={provider:'synthetic-provider',model:'synthetic-model'},governance={enabled:true,contextDedupEnabled:true,contextEngine:'existing',contextCompressionOrigin:'http://127.0.0.1:18788'};
  const config={enabled:true,ownerQQ:'100',modules:{'history-vault':{enabled:true}},ext:{'history-vault':governance}};
  let connected=true,reads=0,events=[{seq:0,type:'assistant/message',time:900,data:{turn:1,message:{source:{kind:'model',...route},content:[{type:'text',text:'合成完成回复'}]},usage:{inputTokens:20000,cacheReadTokens:100000,outputTokens:30}}},{seq:1,type:'turn/end',time:901,data:{turn:1,reason:{kind:'completed'}}}];
  Object.assign(f.session,{id:'session-a',seq:2,requestContext:()=>({...route,contextWindow:1000000}),snapshotEvents:()=>{reads++;return events;}});
  f.api.config=()=>config;f.api.core={hub:{chatOfSession:()=> 'private:100'}};f.api.use=id=>id==='history-vault'?{preparationPolicyStatus:()=>({connected})}:null;
  f.setOccupied(2600000);
  return {...f,config,governance,route,setConnected:value=>connected=value,setEvents:value=>{events=value;f.session.seq++;},get events(){return events;},get reads(){return reads;}};
}

test('verified existing compression with completed same-route usage restores only a bounded supplemental allocation',t=>{
  const f=compressedFixture(),options={sessionId:'session-a',cap:2048,stableCost:512,content:[{type:'text',text:'合成新问题'}]},started=performance.now();
  const sized=f.monitor.budget(options);
  assert.equal(sized.mode,'verified_compression_supplement');assert.equal(sized.available,1536);assert.equal(sized.occupied_estimate,2600000);
  assert.equal(sized.compression_evidence.input_tokens,120000);assert.ok(sized.effective_input_estimate>120000&&sized.effective_input_estimate<121000);
  assert.equal(sized.complete_final_window_known,false);assert.equal(sized.compression_evidence.source,'completed_session_provider_usage');
  assert.equal(f.monitor.budget({...options,cap:8192,stableCost:0}).available,3072);
  for(let i=0;i<100;i++)assert.equal(f.monitor.budget(options).available,1536);
  assert.equal(f.reads,1,'unchanged session evidence is read once, not rescanned for fixed and dynamic packets');
  t.diagnostic(JSON.stringify({kind:'synthetic-compression-budget',calls:102,elapsedMs:performance.now()-started,snapshotReads:f.reads,networkCalls:0,modelCalls:0}));
});

test('compression supplement refuses unverified routes, non-owner sessions, mismatched evidence and true final-window exhaustion',()=>{
  const mutations=[f=>{f.governance.contextEngine='host';},f=>{f.governance.contextDedupEnabled=false;},f=>{f.config.modules['history-vault'].enabled=false;},f=>{f.governance.contextCompressionOrigin='https://not-local.invalid';},f=>f.setConnected(false),f=>{f.api.core.hub.chatOfSession=()=> 'private:other';},f=>f.setEvents(f.events.filter(e=>e.type!=='turn/end')),f=>f.setEvents(f.events.map(e=>e.type==='assistant/message'?{...e,data:{...e.data,message:{...e.data.message,source:{...e.data.message.source,provider:'other'}}}}:e)),f=>f.setEvents(f.events.map(e=>e.type==='assistant/message'?{...e,data:{...e.data,usage:{inputTokens:980000,outputTokens:1}}}:e)),f=>{f.services.tokenMeter.measure=()=>({totalTokens:2600000,baseline:{kind:'provider_usage'}});}];
  for(const mutate of mutations){const f=compressedFixture();mutate(f);const sized=f.monitor.budget({sessionId:'session-a',cap:2048});assert.equal(sized.mode,'host_meter_estimate');assert.equal(sized.available,0);const reads=f.reads;assert.equal(f.monitor.budget({sessionId:'session-a',cap:2048}).available,0);assert.equal(f.reads,reads,'negative evidence is cached for this session sequence too');}
  const f=fixture();f.setOccupied(12000);assert.equal(f.monitor.budget({sessionId:'session-a',cap:2048}).available,0,'uncompressed full windows retain the original guard');
});

test('long idle preserves unchanged successful evidence while stale evidence plus new context fails closed',()=>{
  const idle=compressedFixture();idle.setClock(2*86400000);
  assert.equal(idle.monitor.budget({sessionId:'session-a',cap:2048}).mode,'verified_compression_supplement');
  const changed=compressedFixture();changed.setEvents([...changed.events,{seq:2,type:'user/message',time:1000,data:{content:[{type:'text',text:'合成新上下文'}]}}]);changed.setClock(2*86400000);
  assert.equal(changed.monitor.budget({sessionId:'session-a',cap:2048}).available,0);
  changed.setClock(1001);assert.equal(changed.monitor.budget({sessionId:'session-a',cap:2048}).mode,'verified_compression_supplement');
});

test('installed Session reads a bounded tail once per sequence for positive and negative compression evidence',async t=>{
  if(!process.env.DSH_ASAR){t.skip('Set DSH_ASAR for the installed bounded Session API proof');return;}
  const [{extractRuntime},{pathToFileURL},path]=await Promise.all([import('./helpers/extract-host-runtime.js'),import('node:url'),import('node:path')]);
  const runtime=extractRuntime(process.env.DSH_ASAR,process.env.THINKSTAR_TEST_TMP),{Session}=await import(pathToFileURL(path.join(runtime,'node_modules/@deepseek-ai/dsh-session/lib/index.js')).href);
  const f=compressedFixture(),rows=Array.from({length:3000},(_,seq)=>({seq,time:900,type:'user/message',surfaceOp:'append',data:{id:'synthetic-'+seq,role:'user',source:{kind:'aurabot'},content:[{type:'text',text:'合成历史占位，不是实际聊天。'}]}})),actual=Session.create('session-a',rows),reads=[];
  const session={id:actual.id,get seq(){return actual.seq;},requestContext:f.session.requestContext,requestHeader:f.session.requestHeader,snapshotEvents(from,to){assert.equal(to,actual.seq);assert.equal(to-from,256);reads.push({from,to});return actual.snapshotEvents(from,to);}};
  f.services.agents.get=()=>({session,model:{current:()=>f.route}});
  const start=performance.now();for(let i=0;i<100;i++)assert.equal(f.monitor.budget({sessionId:'session-a',cap:2048}).available,0);assert.equal(reads.length,1);
  actual.append([['assistant/message',{turn:1,step:1,message:{role:'assistant',source:{kind:'model',...f.route},content:[{type:'text',text:'合成完成回复'}]},usage:{inputTokens:20000,cacheReadTokens:100000,outputTokens:30}},{surfaceOp:'append'}],['turn/end',{turn:1,reason:{kind:'completed'}}]]);
  f.setClock(Date.now()+1000);
  for(let i=0;i<100;i++)assert.equal(f.monitor.budget({sessionId:'session-a',cap:2048}).mode,'verified_compression_supplement');assert.equal(reads.length,2);
  assert.ok(reads.every(read=>read.from>0));t.diagnostic(JSON.stringify({kind:'installed-session-bounded-budget',events:actual.seq,calls:200,snapshotReads:reads.length,readEvents:reads.length*256,elapsedMs:performance.now()-start,modelCalls:0,networkCalls:0}));
});
