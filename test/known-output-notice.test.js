import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {extractRuntime} from './helpers/extract-host-runtime.js';
import {testRuntimeRoot} from '../scripts/lib/test-workspace.js';
import {createKnownOutputNotice,knownOutputEventSha256} from '../adapters/aurabot/module/lib/known-output-notice.js';

const asar=process.env.DSH_ASAR??process.env.THINKSTAR_TEST_DSH_ASAR??'D:/DeepSeek Harness/resources/app.asar';let sdk;
async function fixture(t,{query=true}={}){
  if(!fs.existsSync(asar)){t.skip('Installed Session SDK unavailable');return null;}
  if(!sdk){const scratch=fs.mkdtempSync(path.join(testRuntimeRoot(null),'known-output-sdk-')),runtime=extractRuntime(asar,scratch);sdk=import(pathToFileURL(path.join(runtime,'node_modules/@deepseek-ai/dsh-session/lib/index.js')).href);}
  const {Session}=await sdk,session=Session.create('synthetic-known-output');
  const target=session.append('assistant/message',{turn:1,step:1,stream:[],message:{id:'synthetic-reviewed-output',role:'assistant',source:{kind:'model',provider:'synthetic',model:'synthetic'},content:[{type:'text',text:'合成正常内容。合成已核实错误段落，不应重复进纠正通知。'}]}},{surfaceOp:'append'});
  const config={ownerQQ:'100'},policy={version:1,enabled:true,purpose:'conversation',ownerQQ:'100',personaId:'synthetic-persona',sessionId:session.id,knownOutputs:[{seq:target.seq,messageId:target.data.message.id,sha256:knownOutputEventSha256(target)}]};
  let currentPersona=policy.personaId,route='private:100',idleResolve,maintenanceCalls=0,queryHook;
  const agent={session,status:'idle',whenIdle(){return this.status==='idle'?Promise.resolve():new Promise(resolve=>{idleResolve=resolve;});},async runMaintenance(job){assert.equal(this.status,'idle');maintenanceCalls++;this.status='maintenance';try{return await job(new AbortController().signal);}finally{this.status='idle';}}};
  const api={dataDir:()=> 'unused-synthetic-policy',config:()=>config,core:{hub:{chatOfSession:()=>route}},dsh:{get(name){if(name==='agents')return {get:()=>agent};if(name==='sessionQuery'&&query)return {async readEvent(args){assert.equal(agent.status,'maintenance');assert.equal(args.sessionId,session.id);assert.equal(args.after,0);if(queryHook)return queryHook(args);return {events:session.snapshotEvents(args.seq,args.seq+1)};}};throw Error('Unexpected service access: '+name);}}};
  const options={persona:()=>currentPersona,loadPolicy:()=>policy},notice=createKnownOutputNotice(api,options);t.after(()=>notice.stop());
  return {session,target,policy,config,agent,api,options,notice,get maintenanceCalls(){return maintenanceCalls;},set persona(value){currentPersona=value;},set route(value){route=value;},set queryHook(value){queryHook=value;},idle(){agent.status='idle';idleResolve?.();}};
}

test('actual SDK accepts the locked source-bound correction while all original events and replay remain intact',async t=>{
  const f=await fixture(t);if(!f)return;const before=JSON.stringify(f.session.snapshotEvents()),result=await f.notice.start();
  assert.equal(result.state,'appended');assert.equal(result.appended,1);assert.equal(result.originalEventsModified,false);assert.equal(result.historyReprojected,false);assert.equal(f.maintenanceCalls,1);
  const notice=f.session.snapshotEvents().at(-1);assert.equal(notice.type,'user/message');assert.equal(notice.surfaceOp,'append');assert.deepEqual(notice.sourceEventSeqs,[f.target.seq]);assert.equal(notice.data.source.sourceEventSha256,f.policy.knownOutputs[0].sha256);assert.notEqual(notice.data.source.kind,'aurabot');assert.equal(notice.data.source.form,'notice');
  assert.match(notice.data.content[0].text,/冒充主人发言和 runtime 提示的段落是模型虚构/);assert.match(notice.data.content[0].text,/不否定该回复中其他正常内容/);assert.ok(!notice.data.content[0].text.includes('合成已核实错误段落'));
  assert.equal(JSON.stringify(f.session.snapshotEvents(0,1)),before);assert.ok(Object.isFrozen(f.target.data.message));const {Session}=await sdk;assert.deepEqual(Session.create(f.session.id,f.session.snapshotEvents()).deriveMessages(),f.session.deriveMessages());
});
test('stable source identity makes repeat starts and controller recreation idempotent',async t=>{
  const f=await fixture(t);if(!f)return;await f.notice.start();assert.equal((await f.notice.start()).state,'already-recorded');const second=createKnownOutputNotice(f.api,f.options);t.after(()=>second.stop());assert.equal((await second.start()).state,'already-recorded');assert.equal(f.session.seq,2);
});
test('wrong event digest, message ID, sequence, role and malformed private entries hold without appending',async t=>{
  for(const mutate of [f=>f.policy.knownOutputs[0].sha256='f'.repeat(64),f=>f.policy.knownOutputs[0].messageId='other',f=>f.policy.knownOutputs[0].seq=99,f=>f.policy.knownOutputs[0].sha256='invalid',f=>f.policy.knownOutputs.push({...f.policy.knownOutputs[0]})]){
    const f=await fixture(t);if(!f)return;mutate(f);assert.equal((await f.notice.start()).state,'held');assert.equal(f.session.seq,1);
  }
  const f=await fixture(t);if(!f)return;const user=f.session.append('user/message',{id:'synthetic-real-user',role:'user',content:[{type:'text',text:'合成真实输入'}]},{surfaceOp:'append'});f.policy.knownOutputs=[{seq:user.seq,messageId:user.data.id,sha256:knownOutputEventSha256(user)}];assert.equal((await f.notice.start()).reason,'source-event-mismatch');assert.equal(f.session.seq,2);
});
test('foreign session, persona, owner, route, purpose or disabled policy never enter maintenance',async t=>{
  for(const mutate of [f=>f.policy.sessionId='other-session',f=>f.persona='other-persona',f=>f.config.ownerQQ='200',f=>f.route='group:100',f=>f.policy.purpose='reflection',f=>f.policy.enabled=false]){
    const f=await fixture(t);if(!f)return;mutate(f);assert.equal((await f.notice.start()).state,'held');assert.equal(f.maintenanceCalls,0);assert.equal(f.session.seq,1);
  }
});
test('notice waits for quiescence, locks maintenance, and rechecks changed identity after waiting',async t=>{
  const f=await fixture(t);if(!f)return;f.agent.status='running';const work=f.notice.start();await Promise.resolve();assert.equal(f.session.seq,1);assert.equal(f.maintenanceCalls,0);f.idle();assert.equal((await work).state,'appended');
  const changed=await fixture(t);changed.agent.status='running';const pending=changed.notice.start();changed.persona='other';changed.idle();assert.equal((await pending).reason,'scope-or-policy-changed');assert.equal(changed.session.seq,1);assert.equal(changed.maintenanceCalls,0);
});
test('policy changes during trusted event reads and unexpected concurrent appends fail the final compare-and-swap',async t=>{
  const f=await fixture(t);if(!f)return;f.queryHook=async()=>{f.config.ownerQQ='200';return {events:[f.target]};};assert.equal((await f.notice.start()).reason,'scope-or-policy-changed');assert.equal(f.session.seq,1);
  const race=await fixture(t);race.queryHook=async()=>{race.session.append('user/message',{id:'synthetic-concurrent',role:'user',content:[{type:'text',text:'合成独立事件'}]},{surfaceOp:'append'});return {events:[race.target]};};assert.equal((await race.notice.start()).reason,'session-changed-during-verification');assert.equal(race.session.seq,2);assert.equal(race.session.deriveMessages().filter(message=>message.role==='developer').length,0);
});
test('all listed sources are verified before the correction batch; a bad later source cannot partially append',async t=>{
  const f=await fixture(t);if(!f)return;f.policy.knownOutputs.push({seq:99,messageId:'synthetic-missing',sha256:'a'.repeat(64)});assert.equal((await f.notice.start()).state,'held');assert.equal(f.session.seq,1);
});
test('exact immutable snapshot fallback works without query service and stopping a waiter prevents later appends',async t=>{
  const f=await fixture(t,{query:false});if(!f)return;assert.equal((await f.notice.start()).state,'appended');
  const stopped=await fixture(t);stopped.agent.status='running';const pending=stopped.notice.start();stopped.notice.stop();stopped.idle();assert.equal((await pending).state,'held');assert.equal(stopped.session.seq,1);
});
test('source event digest ignores object-key order but binds actual content',()=>{
  assert.equal(knownOutputEventSha256({b:2,a:{y:1,x:0}}),knownOutputEventSha256({a:{x:0,y:1},b:2}));assert.notEqual(knownOutputEventSha256({text:'one'}),knownOutputEventSha256({text:'two'}));
});
