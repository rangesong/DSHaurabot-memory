import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {FishBridge} from '../extensions/aurabot/fish-world/bridge.mjs';
import {LifeEngine} from '../extensions/aurabot/fish-world/life.mjs';
import {testRuntimeRoot} from '../scripts/lib/test-workspace.js';

const NOW=Date.parse('2026-12-05T10:00:00+08:00'),who={owner:'synthetic-owner',persona:'synthetic-persona'};
function fixture(t){
  const dir=fs.mkdtempSync(path.join(testRuntimeRoot(null),'fish-preflight-cache-'));
  let now=NOW,generation=0,available=true,authorized=true,prepares=0,recalls=0,runs=0;
  const settings={autonomy:true},estimate={roundPromptTokens:12001,requestTokens:50000};
  const bridge=new FishBridge({file:path.join(dir,'runtime.json'),credential:()=>'',clock:()=>now,fetcher:()=>{throw Error('Synthetic fixture forbids network');}});
  Object.assign(bridge.data,{fishId:'synthetic-fish',state:{stage:'alive'},at:{state:now}});bridge.identityReady=true;
  const host={idle:async()=>true,cancel:async()=>{},remember:async()=>({ok:true}),
    preflightVersion:()=>available?'synthetic-memory:'+generation:null,
    memory:()=>{recalls++;generation++;return '合成资料';},
    prepare:async()=>{prepares++;return {estimate:{...estimate}};},
    run:async()=>{runs++;assert.fail('An oversized synthetic candidate must never run');}};
  const engine=new LifeEngine({bridge,host,identity:()=>who,authorized:()=>authorized,settings:()=>settings,clock:()=>now});
  bridge.change(d=>{d.life.nextIdle=0;});
  t.after(()=>bridge.dispose());
  return {engine,bridge,host,settings,estimate,counts:()=>({prepares,recalls,runs}),advance:ms=>{now+=ms;},changeGeneration:()=>{generation++;},setAvailable:v=>{available=v;},setAuthorized:v=>{authorized=v;}};
}

test('same oversized candidate skips repeated recall/prepare and never changes admission or reserves a round',async t=>{
  const f=fixture(t),before=structuredClone({days:f.engine.l.days,queue:f.engine.l.queue,journal:f.engine.l.journal,reservations:f.engine.l.scheduler.reservations});
  await f.engine.tick();for(let i=0;i<12;i++){f.advance(2000);await f.engine.tick();}
  assert.deepEqual(f.counts(),{prepares:1,recalls:1,runs:0});assert.equal(f.engine.l.round,null);
  assert.equal(f.engine.cfg.roundPromptEstimatedTokenLimit,12000);assert.equal(f.engine.cfg.requestAdmissionEstimatedTokenLimit,64000);
  assert.deepEqual({days:f.engine.l.days,queue:f.engine.l.queue,journal:f.engine.l.journal,reservations:f.engine.l.scheduler.reservations},before);
  assert.match(f.engine.l.blocked,/体积门槛/);assert.equal(f.engine.l.admission.nextAllowedAt,0);
});

test('cache expiry is fixed and hits cannot make a rejected candidate permanently blocked',async t=>{
  const f=fixture(t);await f.engine.tick();f.advance(28000);await f.engine.tick();assert.equal(f.counts().prepares,1);
  f.advance(2000);await f.engine.tick();assert.equal(f.counts().prepares,2);assert.equal(f.counts().recalls,2);
});

test('time-derived owner instruction and continuation expiry re-evaluate a refusal before thirty seconds',async t=>{
  const deadline=fixture(t);deadline.advance(59000);
  deadline.bridge.change(d=>{(d.life.ownerInstructions??=[]).push({text:'今天上午10:01前核对合成提醒',at:NOW});});
  await deadline.engine.tick();assert.equal(deadline.counts().prepares,1);
  deadline.advance(1000);await deadline.engine.tick();assert.equal(deadline.counts().prepares,2);
  const continuation=fixture(t);
  continuation.bridge.change(d=>{d.life.journal.push({id:'synthetic-old-evidence',at:NOW-86400000+5000,finishedAt:NOW-86400000+5000,status:'confirmed'});});
  await continuation.engine.tick();continuation.advance(5001);await continuation.engine.tick();assert.equal(continuation.counts().prepares,2);
});

test('unknown optional deadline for an inactive legacy record falls back without failing or disabling the original path',async t=>{
  const f=fixture(t),legacy={id:'synthetic-cancelled-legacy',status:'cancelled',kind:'journey',instruction:{synthetic:'non-string legacy value'},source:{at:NOW}};
  f.bridge.change(d=>{(d.life.ownerTasks??=[]).push(legacy);});const before=JSON.stringify(legacy);
  await f.engine.tick();f.advance(2000);await f.engine.tick();
  assert.equal(f.engine.maintenanceMemo,null);assert.equal(f.engine.rejectedPreflight,null);
  assert.deepEqual(f.counts(),{prepares:2,recalls:2,runs:0});assert.equal(JSON.stringify(f.engine.l.ownerTasks[0]),before);
  let runs=0;f.estimate.roundPromptTokens=100;f.host.run=()=>{runs++;return new Promise(()=>{});};
  await f.engine.tick();await new Promise(r=>setImmediate(r));assert.equal(runs,1);
});

test('real business, source generation, configuration, and permission transitions re-evaluate the candidate',async t=>{
  const f=fixture(t);await f.engine.tick();
  f.bridge.change(d=>{d.now='合成新现场';});await f.engine.tick();assert.equal(f.counts().prepares,2);
  f.changeGeneration();await f.engine.tick();assert.equal(f.counts().prepares,3);
  f.settings.singleSpend=41;await f.engine.tick();assert.equal(f.counts().prepares,4);
  f.setAuthorized(false);await f.engine.tick();assert.equal(f.counts().prepares,4);
  f.setAuthorized(true);await f.engine.tick();assert.equal(f.counts().prepares,5);
  f.bridge.change(d=>{d.life.queue.push({id:'synthetic-new-event',kind:'work',t:NOW,status:'pending',notBefore:0,text:'合成新事件',provenance:{trusted:true}});});
  await f.engine.tick();assert.equal(f.counts().prepares,6);
});

test('unknown memory version, held estimates, preparation errors and recovery are not cached',async t=>{
  for(const mode of ['unknown','held','error','recovery']){
    const f=fixture(t);let count=0;
    if(mode==='unknown')f.setAvailable(false);
    if(mode==='held')f.estimate.held='synthetic-held';
    if(mode==='error')f.host.prepare=async()=>{count++;throw Error('synthetic-prepare-error');};
    if(mode==='recovery')f.bridge.change(d=>{d.life.recovery=true;});
    await f.engine.tick();f.advance(2000);await f.engine.tick();
    assert.equal(mode==='error'?count:f.counts().prepares,2,mode);assert.equal(f.engine.rejectedPreflight,null,mode);
  }
});

test('a source write during await cannot attach a fresh generation to an old estimate',async t=>{
  for(const mutation of ['memory','world']){
    const f=fixture(t);let resolve,entered;
    const started=new Promise(r=>{entered=r;});
    f.host.prepare=()=>{entered();return new Promise(r=>{resolve=r;});};
    const pending=f.engine.tick();await started;
    if(mutation==='memory')f.changeGeneration();else f.bridge.change(d=>{d.now='合成预检中变化';});
    resolve({estimate:{...f.estimate}});await pending;assert.equal(f.engine.rejectedPreflight,null,mutation);
    let next=0;f.host.prepare=async()=>{next++;return {estimate:{...f.estimate}};};
    await f.engine.tick();assert.equal(next,1,mutation);
  }
});

test('cache is refusal-only and ordinary admitted candidates retain the original run path',async t=>{
  const f=fixture(t);let runs=0;f.estimate.roundPromptTokens=100;f.host.run=()=>{runs++;return new Promise(()=>{});};
  await f.engine.tick();await new Promise(r=>setImmediate(r));
  assert.equal(runs,1);assert.equal(f.engine.l.round.status,'running');assert.equal(f.engine.rejectedPreflight,null);
});

const source=()=>fs.readFileSync(new URL('../extensions/aurabot/fish-world/index.mjs',import.meta.url),'utf8').replaceAll('\r\n','\n');
test('actual host version is read-only and observes complete schema/header/session and memory generations',()=>{
  const text=source(),start=text.indexOf('      preflightVersion(){'),end=text.indexOf('\n      memory()',start);
  assert.ok(start>=0&&end>start);const method=text.slice(start,end).trim().replace(/,$/,'');
  let generation='instance-a:1',recalls=0,resident=true;const schemas=[{name:'same-count',description:'first'}],header={model:'synthetic-model-a'};
  const memory={recall(){recalls++;},recallGeneration:()=>generation},agent={session:{seq:1,requestHeader:()=>header}};
  const api={use:()=>memory},engine={l:{sessionId:'synthetic-owned',contextWindow:{key:'synthetic-window',windows:[]}}},tools={schemas:()=>schemas};
  const compile=epoch=>Function('api','engine','tools','findAgent','createHash','configEpoch','key','return ({'+method+'}).preflightVersion')(api,engine,tools,()=>resident?agent:null,createHash,epoch,x=>String(x||'').replace(/^session-/,''));
  const read=compile(0),first=read();assert.equal(typeof first,'string');assert.equal(read(),first);assert.equal(recalls,0);
  schemas[0].description='changed same tool count';assert.notEqual(read(),first);const schemaVersion=read();
  header.model='synthetic-model-b';assert.notEqual(read(),schemaVersion);const modelVersion=read();
  agent.session.seq++;assert.notEqual(read(),modelVersion);const sessionVersion=read();
  generation='instance-b:1';assert.notEqual(read(),sessionVersion);assert.notEqual(compile(1)(),read());
  generation=null;assert.equal(read(),null);generation='instance-b:2';resident=false;assert.equal(read(),null);
});

test('actual host version separates measurement source from bound or explicitly unbound current target',()=>{
  const text=source(),start=text.indexOf('      preflightVersion(){'),end=text.indexOf('\n      memory()',start),method=text.slice(start,end).trim().replace(/,$/,'');
  const old={session:{seq:1,requestHeader:()=>({model:'synthetic-old'})}},target={session:{seq:10,requestHeader:()=>({model:'synthetic-current'})}};
  const row={key:'synthetic-current-window',sessionId:'synthetic-current'},engine={l:{sessionId:'synthetic-old',contextWindow:{key:row.key,windows:[row]}}};
  const agents=new Map([['synthetic-old',old],['synthetic-current',target]]),api={use:()=>({recall(){},recallGeneration:()=> 'synthetic-memory:1'})},tools={schemas:a=>[{name:'synthetic-'+a.session.seq}]};
  const read=Function('api','engine','tools','findAgent','createHash','configEpoch','key','return ({'+method+'}).preflightVersion')(api,engine,tools,id=>agents.get(id),createHash,0,x=>String(x||'').replace(/^session-/,''));
  const first=read();assert.equal(typeof first,'string');old.session.seq++;assert.notEqual(read(),first);
  const measurementChanged=read();target.session.seq++;assert.notEqual(read(),measurementChanged);
  const targetChanged=read();row.sessionId=null;const unbound=read();assert.equal(typeof unbound,'string');assert.notEqual(unbound,targetChanged);
  target.session.seq++;assert.equal(read(),unbound,'an unbound target cannot borrow the previous target header');
  row.sessionId='synthetic-current';assert.notEqual(read(),unbound);agents.delete('synthetic-current');assert.equal(read(),null);
});

test('actual status publisher skips only identical committed snapshots and retries failed publication',()=>{
  const text=source(),start=text.indexOf('    const writeStatus=')+'    const writeStatus='.length,end=text.indexOf(';\n    api.on(\'config\'',start);
  assert.ok(start>='    const writeStatus='.length&&end>start);const expression=text.slice(start,end);
  const bridge={commitVersion:0,active:true,identityReady:true,fatal:'',saveError:null,next:{},data:{errors:{},keyId:'synthetic-key-hash'}},engine={closed:false,lock:null,cfg:{autonomy:true},alertVisits:new Map()};
  let snapshots=0,writes=0,warnings=0,fail=false;const api={dataDir:()=>'/synthetic/status.json',log:{warn(){warnings++;}}};
  const status=()=>{snapshots++;return {life:{journal:[{id:'synthetic-original',text:'完整合成原文'}]}};};
  const write=(_file,value)=>{writes++;assert.equal(JSON.parse(value).life.journal[0].text,'完整合成原文');if(fail)throw Error('synthetic-write-failure');};
  const publish=Function('bridge','engine','api','status','writeFileSync','renameSync','let live=true,configEpoch=0,gateStatus=null,lastStatusStamp=null,lastStatusEngine=null;const allowed=()=>true;return '+expression)(bridge,engine,api,status,write,()=>{});
  publish();publish();assert.equal(writes,1);assert.equal(snapshots,1);
  bridge.commitVersion++;publish();assert.equal(writes,2);
  engine.lock={};publish();assert.equal(writes,3);
  engine.alertVisits.set('synthetic-alert',{count:1,lastSeenAt:NOW});publish();assert.equal(writes,4);
  bridge.commitVersion++;fail=true;publish();assert.equal(warnings,1);fail=false;publish();assert.equal(writes,6);
});
