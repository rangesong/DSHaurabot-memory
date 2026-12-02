import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {V5Runtime} from '../core/v5-runtime.js';
import {createReminderProjection} from '../adapters/aurabot/module/lib/reminder-projection.js';
import {projectReminderWire} from '../adapters/aurabot/module/lib/reminder-egress.js';

const sha=value=>createHash('sha256').update(value).digest('hex');
function fixture(t,{existing=false,nativeSessionId='session-synthetic',biliSessionId=nativeSessionId}={}){
 const dir=fs.mkdtempSync(path.join(process.env.THINKSTAR_TEST_TMP,'reminder-policy-')),now=Date.now(),day=86400000,mid=Math.floor((now+28800000)/day)*day-28800000;
 const runtime=new V5Runtime({file:':memory:',clock:()=>now}),scope=runtime.addScope({persona_id:'aurabot:synthetic',scope:'private:100'}).id,sid=nativeSessionId;
 const event=(seq,text,at)=>({type:'user/message',seq,time:at,data:{id:'native-'+seq,role:'user',source:{kind:'aurabot',speaker:{role:'owner',chat:'private'}},content:[{type:'text',text:'【私聊】[15:09] 合成主人(100)：'+text}]}});
 const request=event(10,'今天晚上回房间时提醒我把合成包裹拿回去',mid-3*day+15*3600000),close=event(30,'合成包裹昨天就拿完了',mid-2*day+20*3600000),events=[request,close];
 const goal='- 每晚回房间时提醒主人把合成包裹拿回去',summary='历史：'+request.data.content[0].text+'\nOpen objectives:\n'+goal+'\n- 每天八点半喊起床';
 const block={blockId:'b1',active:true,summary,topic:'合成历史',directMessageRefs:['m00010'],directMessages:[{ref:'m00010',role:'user',preview:request.data.content[0].text},{ref:'m00030',role:'user',preview:close.data.content[0].text}]};
 const config={ownerQQ:'100',persona:{current:'synthetic'},ext:{'history-vault':{contextCompressionOrigin:'http://127.0.0.1:18789'}}};
 const api={dataDir:name=>path.join(dir,name),config:()=>config,dsh:{get:name=>name==='sessionQuery'?{readEvent:async({seq})=>({events:events.filter(e=>e.seq===seq)})}:null,on:()=>()=>{}},core:{hub:{chatOfSession:id=>id===sid?'private:100':null}}};
 const controls={nativeOrigin:null,nativeStatus:200,engineReads:[]};let reads=0;const fetcher=async url=>{reads++;const parsed=new URL(url);if(parsed.pathname==='/bili/origin')return {ok:controls.nativeStatus===200,status:controls.nativeStatus,json:async()=>({origin:controls.nativeOrigin})};controls.engineReads.push(parsed.origin);assert.ok(parsed.pathname.startsWith('/__bili/sessions/'+biliSessionId+'/'));return {ok:true,status:200,json:async()=>parsed.pathname.endsWith('/detail')?{id:biliSessionId,blockDetails:[block]}:{ok:true,role:'user',truncated:false,text:(parsed.searchParams.get('ref')==='m00030'?close:request).data.content[0].text}};};
 const projection=createReminderProjection(api,{runtime,active:()=>true,persona:()=> 'aurabot:'+config.persona.current,fetcher});
 if(existing)runtime.ingest({scope,text:request.data.content[0].text.split('：').slice(1).join('：'),role:'user',source_id:'existing-owner-request',occurred_at:request.time,process:true,provenance:{kind:'host_message',speaker_id:'100',host_message_id:'old-qq-id'}});
 t.after(async()=>{await projection.dispose();runtime.close();});
 const args={sessionId:sid,requestSeq:10,requestRef:'m00010',blockId:'b1',status:'expired'};
 const ctx={sessionId:biliSessionId,session:{id:biliSessionId,state:{blocks:[{...block,effectiveMessageIds:['h_request'],directBlockIds:[]}],messageRefs:{byRef:{m00010:'h_request',m00030:'h_close'},byRaw:{h_request:'m00010',h_close:'m00030'}}},pluginSnapshot:[{id:'h_request',role:'user',text:request.data.content[0].text},{id:'h_close',role:'user',text:close.data.content[0].text}]}};
 return {dir,runtime,scope,projection,request,close,events,block,goal,config,args,ctx,api,controls,get reads(){return reads;}};
}
test('legacy preview is read-only and apply expires the original once-window without fabricating completion or changing source events',async t=>{
 const f=fixture(t),before=JSON.stringify(f.events),stats=f.runtime.store.stats(),preview=await f.projection.preview(f.args);
 assert.equal(f.runtime.store.stats().sources,stats.sources);assert.ok(!fs.existsSync(path.join(f.dir,'reminder-projection.json')));
 const applied=await f.projection.apply({...f.args,expectedRevision:preview.expectedRevision});assert.equal(applied.status,'expired');assert.equal(applied.entries,1);assert.equal(JSON.stringify(f.events),before);
 const policy=JSON.parse(fs.readFileSync(path.join(f.dir,'reminder-projection.json'),'utf8')),header='[synthetic summary]',body=JSON.stringify({messages:[{role:'system',content:header+' — '+f.block.topic+'\n'+f.block.summary}]});
 const result=projectReminderWire(body,'openai',f.ctx,policy,sha,header);assert.equal(result.applications.length,1);assert.ok(!JSON.parse(result.body).messages[0].content.includes(f.goal));assert.equal(f.ctx.session.state.blocks[0].summary,f.block.summary);
});
test('a matching existing request is reused rather than copied into a duplicate legacy instance',async t=>{
 const f=fixture(t,{existing:true}),count=f.runtime.store.all(f.scope).filter(item=>item.kind==='intent').length,preview=await f.projection.preview(f.args);assert.ok(preview.plan.existingInstanceId);
 await f.projection.apply({...f.args,expectedRevision:preview.expectedRevision});assert.equal(f.runtime.store.all(f.scope).filter(item=>item.kind==='intent').length,count);
});
test('a direct yesterday completion closes only its original business-day instance and publishes the actual full source binding',async t=>{
 const f=fixture(t),args={...f.args,status:'completed',closureSeq:30},preview=await f.projection.preview(args),applied=await f.projection.apply({...args,expectedRevision:preview.expectedRevision});
 assert.equal(applied.status,'completed');assert.equal(applied.entries,1);
 const policy=JSON.parse(fs.readFileSync(path.join(f.dir,'reminder-projection.json'),'utf8'));assert.ok(policy.entries[0].closure.sourceId.includes(':input:'));
 assert.equal(policy.entries[0].closure.ref,'m00030');
 const header='[synthetic summary]',body=JSON.stringify({messages:[{role:'system',content:header+' — '+f.block.topic+'\n'+f.block.summary}]});assert.equal(projectReminderWire(body,'openai',f.ctx,policy,sha,header).applications.length,1);
});

test('native UUID and Bili prefixed session use their own official namespaces',async t=>{
 const nativeSessionId='01234567-89ab-cdef-0123-456789abcdef',biliSessionId='session-'+nativeSessionId,f=fixture(t,{nativeSessionId,biliSessionId});
 const preview=await f.projection.preview(f.args);assert.equal(preview.plan.sessionId,biliSessionId);assert.equal(preview.plan.request.nativeSessionId,nativeSessionId);
 const applied=await f.projection.apply({...f.args,expectedRevision:preview.expectedRevision});assert.equal(applied.entries,1);
 const policy=JSON.parse(fs.readFileSync(path.join(f.dir,'reminder-projection.json'),'utf8'));assert.equal(policy.entries[0].sessionId,biliSessionId);
});
test('wrong identity source date raw reference standing task and changed preview all remain unmodified',async t=>{
 const f=fixture(t),preview=await f.projection.preview(f.args);f.block.summary+='\n另一份历史';await assert.rejects(()=>f.projection.apply({...f.args,expectedRevision:preview.expectedRevision}),/预览已变化/);assert.equal(f.runtime.store.stats().sources,0);
 f.request.data.source.speaker.role='guest';await assert.rejects(()=>f.projection.preview(f.args),/真实主人/);assert.equal(f.runtime.store.stats().sources,0);
});
test('generic reminder wording never binds an unrelated standing objective',async t=>{
 const f=fixture(t);f.block.summary='历史：'+f.request.data.content[0].text+'\nOpen objectives:\n- 每天提醒我锻炼';
 await assert.rejects(()=>f.projection.preview(f.args),/不能唯一绑定/);assert.equal(f.runtime.store.stats().sources,0);assert.ok(!fs.existsSync(path.join(f.dir,'reminder-projection.json')));
 const other=fixture(t);other.request.data.content[0].text='【私聊】[15:09] 合成主人(100)：今天提醒我参加组会';other.block.summary='历史：'+other.request.data.content[0].text+'\nOpen objectives:\n- 每天提醒我参加跑步';
 await assert.rejects(()=>other.projection.preview(other.args),/不能唯一绑定/);assert.equal(other.runtime.store.stats().sources,0);
});
test('refresh cannot promote a descendant with a fresh same-object standing request into a cancellable root',async t=>{
 const f=fixture(t),preview=await f.projection.preview(f.args);await f.projection.apply({...f.args,expectedRevision:preview.expectedRevision});
 f.runtime.ingest({scope:f.scope,text:'以后每天晚上提醒我把合成包裹带上',role:'user',source_id:'new-standing',occurred_at:Date.now()-1,process:true,provenance:{kind:'host_message',speaker_id:'100',host_message_id:'new-standing'}});
 f.block.blockId='b2';f.block.summary+='\n主人新要求：以后每天晚上提醒我把合成包裹带上';
 await f.projection.refresh(f.ctx.session);const policy=JSON.parse(fs.readFileSync(path.join(f.dir,'reminder-projection.json'),'utf8'));assert.equal(policy.entries.length,0);
 const body=JSON.stringify({messages:[{role:'system',content:'[summary] — '+f.block.topic+'\n'+f.block.summary}]});assert.equal(projectReminderWire(body,'openai',f.ctx,policy,sha,'[summary]').body,body);
});

test('a freshly received owner reminder is protected before the background intent job runs',async t=>{
 const f=fixture(t),preview=await f.projection.preview(f.args);await f.projection.apply({...f.args,expectedRevision:preview.expectedRevision});
 f.runtime.ingest({scope:f.scope,text:'以后每天晚上提醒我把合成包裹带上',role:'user',source_id:'new-unprocessed-request',occurred_at:Date.now()-1,process:false,provenance:{kind:'host_message',speaker_id:'100',host_message_id:'new-unprocessed-request'}});
 assert.equal(f.projection.publish().entries.length,0);await assert.rejects(()=>f.projection.preview(f.args),/现行事项/);
});

test('a different historical once-window is not treated as a fresh authorization or claimed completed',async t=>{
 const f=fixture(t,{existing:true});f.runtime.ingest({scope:f.scope,text:'今天回去提醒我拿合成包裹',role:'user',source_id:'other-past-instance',occurred_at:f.request.time+86400000,process:true,provenance:{kind:'host_message',speaker_id:'100',host_message_id:'other-past-instance'}});
 const preview=await f.projection.preview(f.args),applied=await f.projection.apply({...f.args,expectedRevision:preview.expectedRevision});assert.equal(applied.entries,1);
 const items=f.runtime.store.all(f.scope).filter(item=>item.kind==='intent');assert.equal(items.length,2);assert.ok(items.every(item=>item.attributes.status==='expired'));assert.ok(items.every(item=>!item.attributes.closure));
});

test('an older native event cannot borrow a unique newer current source with the same text',async t=>{
 const f=fixture(t),text=f.request.data.content[0].text.split('：').slice(1).join('：');f.request.time=f.runtime.clock()-1000;
 f.runtime.ingest({scope:f.scope,text,role:'user',source_id:'newer-same-text',occurred_at:f.request.time+500,process:true,provenance:{kind:'host_message',speaker_id:'100',host_message_id:'newer-same-text'}});
 await assert.rejects(()=>f.projection.preview(f.args),/缺少正式事件绑定/);assert.deepEqual(f.runtime.store.meta('host-reminder-native-bindings/v1',{}),{});
});

test('ingress to prompt to a later native append binds once despite real clock drift and protects generic closure',async t=>{
 const f=fixture(t),s=f.ctx.session;s.seq=100;f.api.dsh.get=name=>name==='agents'?{get:id=>id===s.id?{session:s}:null}:null;
 let now=f.runtime.clock();f.runtime.clock=()=>now;
 const ingest=(id,text)=>{const at=now-850,receipt=f.runtime.ingest({scope:f.scope,text,role:'user',source_id:id,occurred_at:at,process:true,provenance:{kind:'host_message',speaker_id:'100',host_message_id:id}});return {receipt,msg:{kind:'private',chatId:'private:100',userId:'100',messageId:id,text,raw:{time:at/1000}}};};
 const wire=text=>'【私聊】[15:09] 合成主人(100)：'+text,info={sessionId:s.id,chat:{kind:'private',chatId:'private:100'}};
 const append=(seq,text,time=now+450)=>({type:'user/message',seq,time,data:{id:'causal-'+seq,role:'user',source:{kind:'aurabot',speaker:{role:'owner',chat:'private'}},content:[{type:'text',text:wire(text)}]}});
 const request=ingest('causal-request','今天晚上提醒我拿合成包裹');f.projection.recordIngress(request);f.projection.bindPrompt([{type:'text',text:wire(request.msg.text)}],info);
 f.projection.observeNative(s,append(99,request.msg.text,now-1));assert.deepEqual(f.runtime.store.meta('host-reminder-native-bindings/v1',{}),{});
 f.projection.observeNative(s,append(100,request.msg.text));let known=f.runtime.store.meta('host-reminder-native-bindings/v1',{});assert.equal(known[request.receipt.source_id].eventSeq,100);assert.notEqual(known[request.receipt.source_id].occurredAt,request.msg.raw.time*1000);
 // A generic completion is already validated by core from the real reply turn;
 // the renderer independently requires its own ingress/prompt/native correlation.
 now+=1000;const reply=f.runtime.ingest({scope:f.scope,text:'回房间记得拿合成包裹呀',role:'assistant',source_id:'causal-reply',occurred_at:now,provenance:{kind:'host_model_reply',speaker_id:'aurabot:bot'}});
 f.runtime.dialogue.prepared({id:'causal-turn',scope:f.scope,query:'回房间',host_context_ids:[]},{sessionId:s.id,chatId:'private:100',input_source_ids:[request.receipt.source_id]});f.runtime.dialogue.observeReply({scope:f.scope,text:'回房间记得拿合成包裹呀',source_id:reply.source_id,turn_id:'causal-turn',at:now});
 now+=1000;s.seq=101;const completion=ingest('causal-close','带了带了'),candidates=f.runtime.intentClosureCandidates({scope:f.scope,source_id:completion.receipt.source_id,status:'completed',reply_source_id:reply.source_id});assert.equal(candidates.length,1);f.runtime.closeIntentFromSource(candidates[0]);
 f.projection.recordIngress(completion);f.projection.bindPrompt([{type:'text',text:wire(completion.msg.text)}],info);f.projection.observeNative(s,append(101,completion.msg.text));known=f.runtime.store.meta('host-reminder-native-bindings/v1',{});assert.equal(known[completion.receipt.source_id].eventSeq,101);
 f.projection.observeNative(s,append(102,completion.msg.text));assert.equal(f.runtime.store.meta('host-reminder-native-bindings/v1',{})[completion.receipt.source_id].eventSeq,101);
});

test('two pending identical owner messages cannot lend an ingress receipt to a native append',async t=>{
 const f=fixture(t),s=f.ctx.session;s.seq=100;f.api.dsh.get=name=>name==='agents'?{get:()=>({session:s})}:null;
 const text='今天晚上提醒我拿合成包裹',wire='【私聊】[15:09] 合成主人(100)：'+text;
 for(const id of ['same-one','same-two']){const at=f.runtime.clock()-1000,receipt=f.runtime.ingest({scope:f.scope,text,role:'user',source_id:id,occurred_at:at,process:true,provenance:{kind:'host_message',speaker_id:'100',host_message_id:id}});f.projection.recordIngress({receipt,msg:{kind:'private',chatId:'private:100',userId:'100',messageId:id,text,raw:{time:at/1000}}});}
 f.projection.bindPrompt([{type:'text',text:wire}],{sessionId:s.id,chat:{kind:'private',chatId:'private:100'}});f.projection.observeNative(s,{type:'user/message',seq:100,time:f.runtime.clock()+500,data:{id:'ambiguous-native',role:'user',source:{kind:'aurabot',speaker:{role:'owner',chat:'private'}},content:[{type:'text',text:wire}]}});
 assert.deepEqual(f.runtime.store.meta('host-reminder-native-bindings/v1',{}),{});
});

test('official native origin wins a changed port and an unavailable native lane never falls back to stale configuration',async t=>{
 const f=fixture(t),prior=f.api.dsh.get;f.api.dsh.get=name=>name==='webServer'?{port:61299}:prior(name);f.controls.nativeOrigin='http://127.0.0.1:18790';
 const preview=await f.projection.preview(f.args);assert.equal(preview.plan.engineOrigin,'http://127.0.0.1:18790');assert.ok(f.controls.engineReads.every(value=>value==='http://127.0.0.1:18790'));assert.equal(f.config.ext['history-vault'].contextCompressionOrigin,'http://127.0.0.1:18789');
 f.controls.nativeOrigin='http://127.0.0.1:18791';await assert.rejects(()=>f.projection.apply({...f.args,expectedRevision:preview.expectedRevision}),/预览已变化/);
 f.controls.nativeStatus=503;const count=f.controls.engineReads.length;await assert.rejects(()=>f.projection.preview(f.args),/原生压缩引擎来源暂不可用/);assert.equal(f.controls.engineReads.length,count);
 f.controls.nativeStatus=200;f.controls.nativeOrigin='https://example.invalid';await assert.rejects(()=>f.projection.preview(f.args),/本机压缩引擎origin/);assert.equal(f.controls.engineReads.length,count);
});

test('formal preview and apply re-read with a maintenance budget while automatic refresh keeps five seconds',async t=>{
 const budgets=[];t.mock.method(AbortSignal,'timeout',ms=>{budgets.push(ms);return new AbortController().signal;});
 const f=fixture(t),prior=f.api.dsh.get;f.api.dsh.get=name=>name==='webServer'?{port:61299}:prior(name);f.controls.nativeOrigin='http://127.0.0.1:18790';
 const args={...f.args,status:'completed',closureSeq:30},preview=await f.projection.preview(args);assert.ok(budgets.length>=4);assert.ok(budgets.every(ms=>ms===30000));
 budgets.length=0;await f.projection.apply({...args,expectedRevision:preview.expectedRevision});assert.ok(budgets.length>=4);assert.ok(budgets.every(ms=>ms===30000),'apply must independently re-read origin/detail/refs with its maintenance budget');
 budgets.length=0;await f.projection.refresh(f.ctx.session);assert.ok(budgets.length>=4);assert.ok(budgets.every(ms=>ms===5000),'normal background refresh must not inherit the maintenance timeout');
});

test('an explicitly reviewed legacy summary reference projects only its exact root without pretending raw coverage',async t=>{
 const f=fixture(t),args={...f.args,mode:'reviewed-summary-reference'},preview=await f.projection.preview(args);assert.equal(preview.plan.reviewedSummaryReference.quote,f.request.data.content[0].text.split('：').slice(1).join('：'));
 await f.projection.apply({...args,expectedRevision:preview.expectedRevision});f.ctx.session.state.blocks[0].effectiveMessageIds=['some-other-real-source'];
 const policy=JSON.parse(fs.readFileSync(path.join(f.dir,'reminder-projection.json'),'utf8')),body=JSON.stringify({system:'[summary] — '+f.block.topic+'\n'+f.block.summary,messages:[]});
 assert.equal(projectReminderWire(body,'anthropic',f.ctx,policy,sha,'[summary]').applications.length,1);
 const root=f.ctx.session.state.blocks[0];root.active=false;const child={...root,blockId:'child',active:true,directBlockIds:[root.blockId]};f.ctx.session.state.blocks.push(child);assert.equal(projectReminderWire(body,'anthropic',f.ctx,policy,sha,'[summary]').body,body,'the manually reviewed root never exempts descendants from raw coverage');
 root.active=true;child.active=false;await f.projection.refresh(f.ctx.session);const refreshed=JSON.parse(fs.readFileSync(path.join(f.dir,'reminder-projection.json'),'utf8'));assert.ok(refreshed.entries[0].reviewedSummaryReference,'refresh preserves only the unchanged reviewed root');
 const repeated=await f.projection.preview(args);assert.equal((await f.projection.apply({...args,expectedRevision:repeated.expectedRevision})).entries,1);assert.equal(f.runtime.store.meta('host-reminder-projection/v1',[]).length,1);
 f.block.summary+='\n原摘要已变化';root.summary=f.block.summary;await f.projection.refresh(f.ctx.session);const next=JSON.parse(fs.readFileSync(path.join(f.dir,'reminder-projection.json'),'utf8')),changedBody=JSON.stringify({system:'[summary] — '+f.block.topic+'\n'+f.block.summary,messages:[]});assert.equal(projectReminderWire(changedBody,'anthropic',f.ctx,next,sha,'[summary]').body,changedBody,'a changed root hash cannot inherit the manual exception');assert.ok(next.entries.every(entry=>!entry.reviewedSummaryReference||entry.block.summarySha256!==sha(f.block.summary)));
});

test('reviewed summary mode rejects an ambiguous quote a live new request and non-expiry outcomes',async t=>{
 const f=fixture(t),args={...f.args,mode:'reviewed-summary-reference'};
 f.block.summary+='\n'+f.request.data.content[0].text;await assert.rejects(()=>f.projection.preview(args),/唯一完整原话/);f.block.summary=f.block.summary.slice(0,-('\n'+f.request.data.content[0].text).length);
 await assert.rejects(()=>f.projection.preview({...args,status:'completed',closureSeq:30}),/仅用于已过期/);
 f.runtime.ingest({scope:f.scope,text:'以后每天晚上提醒我拿合成包裹',role:'user',source_id:'new-current',occurred_at:f.runtime.clock(),process:false,provenance:{kind:'host_message',speaker_id:'100',host_message_id:'new-current'}});await assert.rejects(()=>f.projection.preview(args),/现行事项/);
});
