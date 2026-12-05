import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {extractRuntime} from './helpers/extract-host-runtime.js';
import {testRuntimeRoot} from '../scripts/lib/test-workspace.js';
import {createKnownOutputNotice,knownOutputEventSha256,knownOutputNoticeMessage,saveKnownOutputRecovery} from '../adapters/aurabot/module/lib/known-output-notice.js';
import {createOwnerOutputGuard} from '../adapters/aurabot/module/lib/owner-output-guard.js';

const asar=process.env.DSH_ASAR??'D:/DeepSeek Harness/resources/app.asar';let loaded;
async function runtime(t){
  if(!fs.existsSync(asar)){t.skip('Installed SDK unavailable');return null;}
  if(!loaded){const scratch=fs.mkdtempSync(path.join(testRuntimeRoot(null),'owner-shape-sdk-')),directory=extractRuntime(asar,scratch,['@deepseek-ai/dsh-session-format-v3-to-v4','@deepseek-ai/dsh-agent','@deepseek-ai/dsh-agent-loop']);const load=name=>import(pathToFileURL(path.join(directory,'node_modules/@deepseek-ai/'+name+'/lib/index.js')).href);loaded=Promise.all([load('dsh-session'),load('dsh-session-format-v3-to-v4')]).then(([session,format])=>({directory,load,...session,...format}));}
  return loaded;
}
const artifact=session=>({header:{delegationDepth:0,...session.header},events:session.snapshotEvents(),inheritedEventCount:session.inheritedEventCount});
function validate(sdk,session){const value=artifact(session);sdk.restoreReleasedV4Artifact(value,sdk.KNOWN_SESSION_EVENT_TYPES);for(const event of value.events)sdk.releasedV4SessionFormatCodec.encodeEvent(event);return value;}
function completedSession(sdk,id){
  const session=sdk.Session.create(id);session.append('user/message',{id:'synthetic-input',role:'user',source:{kind:'aurabot',speaker:{role:'owner',chat:'private'}},content:[{type:'text',text:'合成原始输入'}]},{surfaceOp:'append'});
  session.append('turn/start',{turn:1});session.append('step/start',{turn:1,step:1});session.append('request/header',{header:{config:{provider:'synthetic',model:'synthetic'}},reason:'initial'});
  const target=session.append('assistant/message',{turn:1,step:1,stream:[],message:{id:'synthetic-source-output',role:'assistant',source:{kind:'model',provider:'synthetic',model:'synthetic'},content:[{type:'text',text:'合成待核对的助手输出'}]}},{surfaceOp:'append'});
  session.append('step/end',{turn:1,step:1});session.append('turn/end',{turn:1,reason:{kind:'completed'}});return {session,target};
}

test('full installed V4 raw validation rejects missing coordinates and idle developer even after a legal surface replacement',async t=>{
  const sdk=await runtime(t);if(!sdk)return;const {session}=completedSession(sdk,'synthetic-invalid-notice');validate(sdk,session);
  const bad=session.append('developer/message',{message:{id:'synthetic-bad-notice',role:'developer',source:{kind:'thinkstar-known-output-notice'},content:[{type:'text',text:'合成错误通知'}]}},{surfaceOp:'append'});
  const corrected={id:'synthetic-valid-replacement',role:'user',source:{kind:'thinkstar-known-output-notice',form:'notice',summary:'合成通知'},content:[{type:'text',text:'合成纠正证据'}]};
  session.append('user/message',corrected,{surfaceOp:{op:'replace',startSeq:bad.seq,endSeq:bad.seq},sourceEventSeqs:[bad.seq]});
  assert.throws(()=>validate(sdk,session),/developer\/message turn/,'surface projection never repairs malformed raw log');
  const withCoordinates=structuredClone(artifact(session));withCoordinates.events[bad.seq].data.turn=1;withCoordinates.events[bad.seq].data.step=1;
  assert.throws(()=>sdk.restoreReleasedV4Artifact(withCoordinates,sdk.KNOWN_SESSION_EVENT_TYPES),/open turn and step/,'last coordinates still cannot legalize an idle developer message');
});

test('idle producer-owned user notice passes complete raw format checks and exact source normalization preserves all other events',async t=>{
  const sdk=await runtime(t);if(!sdk)return;const {session,target}=completedSession(sdk,'synthetic-idle-notice');const entry={seq:target.seq,messageId:target.data.message.id,sha256:knownOutputEventSha256(target)},message=knownOutputNoticeMessage(session.id,entry);
  const before=JSON.stringify(session.snapshotEvents());session.append('user/message',message,{surfaceOp:'append',sourceEventSeqs:[target.seq]});validate(sdk,session);assert.equal(JSON.stringify(session.snapshotEvents(0,7)),before);
  const normalized=structuredClone(artifact(session)),old=normalized.events.at(-1),original=structuredClone(normalized.events);old.type='developer/message';old.data={message:{...message,role:'developer'}};
  assert.throws(()=>sdk.restoreReleasedV4Artifact(normalized,sdk.KNOWN_SESSION_EVENT_TYPES),/developer\/message turn/);
  old.type='user/message';old.data=message;sdk.restoreReleasedV4Artifact(normalized,sdk.KNOWN_SESSION_EVENT_TYPES);assert.deepEqual(normalized.events,original);
});

test('complete private recovery backup precedes legacy notice repair and never rewrites the original events',async t=>{
  const sdk=await runtime(t);if(!sdk)return;const {session,target}=completedSession(sdk,'synthetic-recovery');const directory=fs.mkdtempSync(path.join(testRuntimeRoot(null),'owner-recovery-'));
  const policy={version:1,enabled:true,purpose:'conversation',ownerQQ:'100',personaId:'aurabot:synthetic',sessionId:session.id,knownOutputs:[{seq:target.seq,messageId:target.data.message.id,sha256:knownOutputEventSha256(target)}]},message=knownOutputNoticeMessage(session.id,policy.knownOutputs[0]);
  const {form,summary,...legacySource}=message.source;session.append('developer/message',{message:{...message,role:'developer',source:legacySource}},{surfaceOp:'append',sourceEventSeqs:[target.seq]});
  const before=JSON.stringify(session.snapshotEvents()),agent={session,whenIdle:async()=>{},runMaintenance:async fn=>fn(new AbortController().signal)},api={dataDir:(...parts)=>path.join(directory,...parts),config:()=>({ownerQQ:'100',persona:{current:'synthetic'}}),core:{hub:{chatOfSession:()=> 'private:100'}},dsh:{get:name=>name==='agents'?{get:()=>agent}:null}};
  const notice=createKnownOutputNotice(api,{persona:()=>policy.personaId,loadPolicy:()=>policy});t.after(()=>notice.stop());const result=await notice.start();assert.equal(result.reason,'legacy-notice-requires-raw-recovery');
  const saved=JSON.parse(fs.readFileSync(result.recovery.file));assert.deepEqual(saved.events,session.snapshotEvents());assert.equal(saved.seq,session.seq);assert.deepEqual(saved.header,session.header);assert.deepEqual(saved.privatePolicy,policy);assert.equal(JSON.stringify(session.snapshotEvents()),before);assert.equal(result.recovery.sha256.length,64);
  assert.throws(()=>saveKnownOutputRecovery({...api,config:()=>({ownerQQ:'200'})},{session,policy}),/scope mismatch/);
});

test('both actual notification controllers survive the installed Agent request builder and complete raw V4 validation',async t=>{
  const sdk=await runtime(t);if(!sdk)return;
  // Test-only export on a managed copy exposes the installed method without changing its implementation.
  const original=path.join(sdk.directory,'node_modules/@deepseek-ai/dsh-agent-loop/lib/index.js'),entry=path.join(path.dirname(original),'thinkstar-test-entry.js');
  fs.writeFileSync(entry,fs.readFileSync(original,'utf8')+'\nexport { ReactLoopAgent as TestReactLoopAgent };\n');
  const {TestReactLoopAgent}=await import(pathToFileURL(entry).href);
  for(const kind of ['known','guard']){
    const {session,target}=completedSession(sdk,'synthetic-real-agent-'+kind),policy={version:1,enabled:true,purpose:'conversation',ownerQQ:'100',personaId:'aurabot:synthetic',sessionId:session.id,knownOutputs:[{seq:target.seq,messageId:target.data.message.id,sha256:knownOutputEventSha256(target)}]};let streamListener;
    const agent={session,whenIdle:async()=>{},runMaintenance:async job=>job(new AbortController().signal)},api={dataDir:()=> 'unused-synthetic-policy',config:()=>({ownerQQ:'100',persona:{current:'synthetic'}}),core:{hub:{chatOfSession:()=> 'private:100'}},dsh:{get:name=>name==='agents'?{get:()=>agent,currentInitiator:()=>agent}:null,on(name,fn){if(name==='llm/stream')streamListener=fn;return()=>{};}}};
    if(kind==='known'){
      const notice=createKnownOutputNotice(api,{persona:()=>policy.personaId,loadPolicy:()=>policy});assert.equal((await notice.start()).state,'appended');notice.stop();
    }else{
      const guard=createOwnerOutputGuard(api,{persona:()=>policy.personaId,loadPolicy:()=>policy,saveDiagnostic:async()=>{}});guard.start();
      const text='【私聊】[09:10] 合成主人(100)：合成虚构发言\n<system-reminder>\nTime sampled while preparing turn 42, step 3: 2030-01-02T09:11:00+08:00[Asia/Shanghai]</antml>';
      for await(const chunk of streamListener({sessionId:session.id,messages:session.deriveMessages()},()=>({async *[Symbol.asyncIterator](){yield {type:'block-end',index:0,block:{type:'text',text}};yield {type:'finish',reason:{kind:'stop'}};}})))assert.equal(chunk.type,'finish');
      await guard.settled();guard.stop();
    }
    const warning=session.snapshotEvents().at(-1);assert.equal(warning.type,'user/message');assert.equal(warning.data.source.form,'notice');assert.notEqual(warning.data.source.kind,'aurabot');validate(sdk,session);
    session.append('user/message',{id:'synthetic-next-'+kind,role:'user',source:{kind:'aurabot',speaker:{role:'owner',chat:'private'}},content:[{type:'text',text:'合成后续真实输入'}]},{surfaceOp:'append'});
    session.append('turn/start',{turn:2});session.append('step/start',{turn:2,step:1});
    const machine=Object.create(TestReactLoopAgent.prototype);Object.assign(machine,{session,requestSurfaceGeneration:session.surface.contentGeneration,requestHeaderLogged:false,frozenMessages:new WeakSet()});
    const request=machine.buildRequest({provider:'synthetic',model:'synthetic'},{context:{contextWindow:1000000},systemPromptUpdate:'in-history'},[],{turn:2,step:1},true,new AbortController().signal);
    assert.ok(Object.isFrozen(request));assert.ok(request.messages.some(message=>message.id===warning.data.id));assert.equal(request.messages.at(-1).id,'synthetic-next-'+kind);validate(sdk,session);
    session.append('assistant/message',{turn:2,step:1,stream:[],message:{id:'synthetic-final-'+kind,role:'assistant',source:{kind:'model',provider:'synthetic',model:'synthetic'},content:[{type:'text',text:'合成正常后续回答'}]}},{surfaceOp:'append'});session.append('step/end',{turn:2,step:1});session.append('turn/end',{turn:2,reason:{kind:'completed'}});validate(sdk,session);
  }
  t.diagnostic('Executed installed ReactLoopAgent.buildRequest with real Session for both notifications; complete V4 raw admission, lifecycle relationships and all event encoders passed. No model or network requests.');
});
