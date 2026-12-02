import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import {createRequire} from 'node:module';
import {projectReminderWire} from '../adapters/aurabot/module/lib/reminder-egress.js';
import {patchBillionReminderProjection,reminderEngineFunction,BILI_REMINDER_MARKER} from '../scripts/lib/billion-reminder-projection-patch.js';

const sha=text=>createHash('sha256').update(text).digest('hex'),header='[synthetic earlier summary]';
function fixture(){
 const request='【私聊】[15:09] 合成主人(100)：今天晚上回房间时提醒我带合成物品';
 const goal='- 每晚回房间时提醒主人带合成物品',summary='历史：'+request+'\n\nOpen objectives:\n'+goal+'\n- 保留另一项长期计划';
 const block={blockId:'b397',active:true,summary,topic:'合成主题',effectiveMessageIds:['h_original'],directBlockIds:[]};
 const ctx={sessionId:'session-owner',session:{id:'session-owner',state:{blocks:[block],messageRefs:{byRef:{m00001:'h_original'},byRaw:{h_original:'m00001'}}},pluginSnapshot:[{id:'h_original',role:'user',text:request}]}};
 const rule={sessionId:ctx.sessionId,instanceId:'once:original',status:'expired',validUntil:1,origin:{ref:'m00001',wireSha256:sha(request)},block:{id:'b397',summarySha256:sha(summary)},goalLine:goal};
 rule.entrySha256=sha(JSON.stringify(rule));
 const rendered=header+' — '+block.topic+'\n'+summary,body=JSON.stringify({messages:[{role:'system',content:rendered},{role:'user',content:'新主人要求照常聊天'}]});
 return {ctx,rule,summary,goal,rendered,body,policy:{schema:1,kind:'source-bound-reminder-projection',entries:[rule]}};
}
test('owning egress removes only the closed source objective while the original block and other plans remain',()=>{
 const f=fixture(),before=structuredClone(f.ctx),out=projectReminderWire(f.body,'openai',f.ctx,f.policy,sha,header),text=JSON.parse(out.body).messages[0].content;
 assert.equal(out.applications.length,1);assert.ok(!text.includes(f.goal));assert.match(text,/已过期（未证明完成）/);assert.match(text,/保留另一项长期计划/);assert.ok(text.includes('历史：'));assert.deepEqual(f.ctx,before);
});
test('wrong session source coverage summary hash occurrence window or duplicate render never changes the payload',()=>{
 for(const alter of [f=>f.ctx.sessionId='other',f=>f.rule.block.summarySha256='changed',f=>f.ctx.session.state.blocks[0].effectiveMessageIds=[],f=>f.rule.origin.wireSha256='changed',f=>f.rule.validUntil=Date.now()+100000,f=>{const p=JSON.parse(f.body);p.messages.push({...p.messages[0]});f.body=JSON.stringify(p);}]){
  const f=fixture();alter(f);const unsigned={...f.rule};delete unsigned.entrySha256;f.rule.entrySha256=sha(JSON.stringify(unsigned));assert.equal(projectReminderWire(f.body,'openai',f.ctx,f.policy,sha,header).body,f.body);
 }
});
test('discussion and a new owner request remain untouched and unverified completion cannot be projected',()=>{
 const f=fixture(),p=JSON.parse(f.body);p.messages[0].role='user';f.body=JSON.stringify(p);assert.equal(projectReminderWire(f.body,'openai',f.ctx,f.policy,sha,header).body,f.body);
 const other=fixture();other.rule.status='completed';assert.equal(projectReminderWire(other.body,'openai',other.ctx,other.policy,sha,header).body,other.body);
});
test('a descendant compression of the same original instance cannot revive its exact closed objective',()=>{
 const f=fixture();f.ctx.session.state.blocks[0].active=false;const child={...f.ctx.session.state.blocks[0],blockId:'b400',active:true,directBlockIds:['b397'],summary:f.summary+'\n新增的历史事实'};f.ctx.session.state.blocks.push(child);
 f.body=JSON.stringify({system:[{type:'text',text:header+' — '+child.topic+'\n'+child.summary}],messages:[{role:'user',content:'今晚新提醒属于新的来源'}]});
 const out=projectReminderWire(f.body,'anthropic',f.ctx,f.policy,sha,header);assert.equal(out.applications[0].blockId,'b400');assert.ok(!JSON.parse(out.body).system[0].text.includes(f.goal));assert.equal(JSON.parse(out.body).messages[0].content,'今晚新提醒属于新的来源');
});
test('a descendant that covers a fresh owner request holds a merged objective instead of closing the new instance',()=>{
 const f=fixture();f.ctx.session.state.blocks[0].active=false;
 const child={...f.ctx.session.state.blocks[0],blockId:'b400',active:true,directBlockIds:['b397'],effectiveMessageIds:['h_original','h_new'],summary:f.summary+'\n新主人：今晚再提醒我带合成物品'};
 f.ctx.session.state.blocks.push(child);f.ctx.session.pluginSnapshot.push({id:'h_new',role:'user',text:'【私聊】[20:00] 合成主人(100)：今晚再提醒我带合成物品'});
 f.body=JSON.stringify({messages:[{role:'system',content:header+' — '+child.topic+'\n'+child.summary}]});
 const out=projectReminderWire(f.body,'openai',f.ctx,f.policy,sha,header);assert.equal(out.body,f.body);assert.deepEqual(out.applications,[]);
 const summaryBody=JSON.stringify({system:'summarizer instruction',messages:[{role:'user',content:child.summary}]});assert.equal(projectReminderWire(summaryBody,'anthropic',{...f.ctx,phase:'summary'},f.policy,sha,header).body,summaryBody);
});

test('malformed payloads missing source readers opaque content and unexpected shapes retain the exact original body',()=>{
 for(const body of [JSON.stringify({messages:{role:'system'}}),JSON.stringify({messages:[{role:'system',content:{type:'text'}}]}),JSON.stringify({system:{type:'text'}}),'opaque-payload',Buffer.from('opaque-buffer')]){
  const f=fixture();assert.equal(projectReminderWire(body,'openai',f.ctx,f.policy,sha,header).body,body);
 }
 for(const mutate of [f=>{f.ctx.session.pluginSnapshot=null;f.ctx.session.lastMessages=[];},f=>{f.ctx.sourceMessages={opaque:true};},f=>{f.ctx.session.state.blocks={opaque:true};},f=>{f.policy.entries=null;}]){
  const f=fixture();mutate(f);assert.equal(projectReminderWire(f.body,'openai',f.ctx,f.policy,sha,header).body,f.body);
 }
});

test('archive hydration cannot replace a different current message under the same raw identity',()=>{
 const f=fixture(),archived=f.ctx.session.pluginSnapshot[0];f.ctx.sourceMessages=[archived];f.ctx.session.pluginSnapshot=null;f.ctx.session.lastMessages=[{...archived,text:'【私聊】[20:00] 合成主人(100)：今晚再提醒我带合成物品'}];
 assert.equal(projectReminderWire(f.body,'openai',f.ctx,f.policy,sha,header).body,f.body);
});
test('the exact installed owning functions project both final model and summarizer fetch bodies without network calls',async t=>{
 const folder=process.env.BILI_ENGINE_DIR??'D:/DSH/profiles/desktop/node_modules/billion-context';
 if(!fs.existsSync(path.join(folder,'package.json'))){t.skip('Set BILI_ENGINE_DIR for exact installed owning-function verification');return;}
 const version=JSON.parse(fs.readFileSync(path.join(folder,'package.json'),'utf8')).version;
 const require=createRequire(import.meta.url);
 for(const file of ['dist/index.js','dist/agent/dsh-native.js']){
  const source=fs.readFileSync(path.join(folder,file),'utf8'),f=fixture(),policyFile=path.join(process.env.THINKSTAR_TEST_TMP,'reminder-projection.json');
  const installedPolicy=source.includes(BILI_REMINDER_MARKER)?path.resolve('D:/DSH/plugins-data/aurabot/modules-data/thinkstar-memory/reminder-projection.json'):policyFile;
  const patched=patchBillionReminderProjection(source,{version,file,policyFile:installedPolicy});assert.ok(patched.source.includes(BILI_REMINDER_MARKER));assert.ok(patched.source.includes('helper='+sha(projectReminderWire.toString())));
  if(source.includes(BILI_REMINDER_MARKER)){
   assert.equal(patchBillionReminderProjection(patched.source,{version,file,policyFile:installedPolicy}).source,patched.source);
   assert.throws(()=>patchBillionReminderProjection(source+' ',{version,file,policyFile:installedPolicy}),/Unknown installed/);
   for(const name of ['shedEgressIfOverBudget','requestSummaryBody','executeThreadsReforge'])assert.equal(reminderEngineFunction(source,name).text,reminderEngineFunction(patched.source,name).text);
  }
  const start=patched.source.indexOf('/*'+BILI_REMINDER_MARKER),shed=reminderEngineFunction(patched.source,'shedEgressIfOverBudget'),summary=reminderEngineFunction(patched.source,'requestSummaryBody'),reforge=reminderEngineFunction(patched.source,'executeThreadsReforge');
  let fetched=null,stopAfterCapture=false,readerFailure=false,policyFailure=false;
  const original=f.ctx.session.pluginSnapshot[0];f.ctx.session.pluginSnapshot=null;f.ctx.session.lastMessages=[];let sourceReads=0;
  const context=vm.createContext({Buffer,Set,Date,JSON,SUMMARY_HEADER:header,SUMMARIZER_SYSTEM:'synthetic summarizer instruction',SUMMARY_MAX_TOKENS:1024,TRANSCRIPT_BYTE_CAP:1e9,require:name=>name==='node:fs'?{readFileSync:()=>{if(policyFailure)throw Error('SYNTHETIC_UNREADABLE_POLICY');return Buffer.from(JSON.stringify(f.policy));}}:require(name),BLOCK_CONTENT_MAX_BYTES:65536,sessionForContent:async sessionId=>{assert.equal(sessionId,f.ctx.sessionId);return f.ctx.session;},getStore:()=>({unifiedMessageContentByIds:(sessionId,ids)=>{sourceReads++;if(readerFailure)throw Error('SYNTHETIC_MISSING_ARCHIVE');assert.equal(sessionId,f.ctx.sessionId);assert.equal(ids[0],original.id);return [{role:'user',content:JSON.stringify(original)}];}}),byteLen2:body=>Buffer.byteLength(body),currentFetchTransport:()=>undefined,isWsLaneTransport:()=>false,limitsHttpOutboundBytes:()=>1e9,replayMaxAttempts2:()=>1,summaryHeaders:()=>({}),proxyDispatcher:()=>undefined,ringCutIndex:()=>1,reforgeCooldownUntil:new Map(),SUMMARY_TIMEOUT_MS:10,armReforgeCooldown(){},urlPathOf:()=>'/synthetic',fetchWithTimeout:async(_url,options)=>{fetched=options.body;if(stopAfterCapture)throw Error('SYNTHETIC_STOP_AFTER_CAPTURE');return {clearTimer(){},response:{ok:true,status:200,text:async()=> 'synthetic summary'}};}});
  vm.runInContext(['storedMessageText','utf8Bytes','sliceUtf8','buildMessageContent','renderBlock','renderEntry','renderTranscript','buildSummaryRequestBody'].map(name=>reminderEngineFunction(source,name).text).join('')+patched.source.slice(start,shed.start)+shed.text+summary.text+reforge.text,context);
  const output=await context.shedEgressIfOverBudget(f.body,'openai',f.ctx);assert.ok(!JSON.parse(output.body).messages[0].content.includes(f.goal));
  const built=context.buildSummaryRequestBody({model:'synthetic'},null,{foldedBefore:0,foldedSummary:f.summary},[{role:'user',content:[{type:'text',text:'新请求保持不变'}]}],1);
  assert.ok(built.messages[0].content.includes('# Previously folded history'));assert.ok(built.messages[0].content.includes(f.goal));
  assert.equal(await context.thinkstarReminderBody(JSON.stringify(built),'anthropic',f.ctx),JSON.stringify(built),'ordinary user discussion is preserved without the trusted summary phase');
  await context.requestSummaryBody({session:f.ctx.session,protocol:'anthropic',url:'http://synthetic.invalid',log(){}},JSON.stringify(built),false);
  assert.ok(fetched);assert.ok(!JSON.parse(fetched).messages[0].content.includes(f.goal));assert.match(JSON.parse(fetched).messages[0].content,/已过期/);assert.match(JSON.parse(fetched).messages[0].content,/新请求保持不变/);
  fetched=null;stopAfterCapture=true;await context.executeThreadsReforge({sessionId:f.ctx.sessionId,entries:[{role:'system',content:[{type:'text',text:f.summary}]}],meta:{shape:{},foldedBefore:0,foldedSummary:''},windowTokens:1000},f.ctx.session,{headers:{}},'http://synthetic.invalid',null,{},undefined,()=>{});
  assert.ok(fetched);assert.ok(!JSON.parse(fetched).messages[0].content.includes(f.goal));
  assert.equal(f.ctx.session.state.blocks[0].summary,f.summary);assert.ok(patched.source.includes('X-Thinkstar-Reminder-Projection'));
  assert.equal(sourceReads,4);if(file.includes('/agent/'))assert.ok(patched.source.includes('X-Thinkstar-Reminder-Native'));
  const quote=original.text.split('：').slice(1).join('：');f.rule.origin.sourceId='synthetic-verified-source';f.rule.origin.eventSha256=sha('synthetic-native-event');
  f.rule.reviewedSummaryReference={kind:'reviewed-summary-reference',quote,start:f.summary.indexOf(quote),quoteSha256:sha(quote),eventSha256:f.rule.origin.eventSha256};delete f.rule.entrySha256;f.rule.entrySha256=sha(JSON.stringify(f.rule));f.ctx.session.state.blocks[0].effectiveMessageIds=['unrelated-source'];
  assert.ok(!JSON.parse((await context.shedEgressIfOverBudget(f.body,'openai',f.ctx)).body).messages[0].content.includes(f.goal),'the upgraded real wrapper applies the reviewed root even when raw coverage is absent');
  stopAfterCapture=false;await context.requestSummaryBody({session:f.ctx.session,protocol:'anthropic',url:'http://synthetic.invalid',log(){}},JSON.stringify(built),false);assert.ok(!JSON.parse(fetched).messages[0].content.includes(f.goal));
  readerFailure=true;assert.equal(await context.thinkstarReminderBody(f.body,'openai',f.ctx),f.body);readerFailure=false;
  policyFailure=true;assert.equal(await context.thinkstarReminderBody(f.body,'openai',f.ctx),f.body);policyFailure=false;
  assert.equal(await context.thinkstarReminderBody(f.body,'openai',undefined),f.body);
  const opaque=Buffer.from('opaque-buffer');assert.equal(await context.thinkstarReminderBody(opaque,'openai',f.ctx),opaque);
  // Even a failing logger cannot convert a projection problem into a new request gate.
  assert.equal(await context.thinkstarReminderBody(f.body,'openai',{get sessionId(){throw Error('SYNTHETIC_OPAQUE_CONTEXT');},log(){throw Error('SYNTHETIC_LOGGER_FAILURE');}}),f.body);
 }
 t.diagnostic(JSON.stringify({actualOwningFunctions:true,actualSummaryBuilder:true,foldedSummaryAndTranscript:true,bundles:2,modelCalls:0,networkCalls:0,sourceRecordsModified:false}));
});
