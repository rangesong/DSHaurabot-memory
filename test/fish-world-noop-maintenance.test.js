import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {FishBridge} from '../extensions/aurabot/fish-world/bridge.mjs';
import {LifeEngine} from '../extensions/aurabot/fish-world/life.mjs';
import {newLife,dayKey} from '../extensions/aurabot/fish-world/state.mjs';
import {chooseWindow} from '../extensions/aurabot/fish-world/world-window.mjs';
import {writeRuntimeJsonSync} from '../extensions/aurabot/fish-world/persistence.mjs';
import {testRuntimeRoot} from '../scripts/lib/test-workspace.js';

const NOW=Date.parse('2026-12-05T10:00:00+08:00');

function fixture(t,{at=NOW,settings:overrides={}}={}){
  const scratch=testRuntimeRoot(null);
  assert.ok(scratch,'Run through scripts/run-tests.js with managed synthetic scratch');
  const folder=fs.mkdtempSync(path.join(scratch,'fish-noop-maintenance-'));
  let now=at,writes=0,failWrites=false,prepared=0,runs=0;
  const who={owner:'synthetic-owner',persona:'synthetic-persona'};
  const settings={autonomy:true,sharing:false,idleEnabled:false,maxCalls:6,...overrides};
  const bridge=new FishBridge({file:path.join(folder,'runtime.json'),credential:()=>'',clock:()=>now,
    fetcher:()=>assert.fail('Synthetic maintenance fixture forbids network'),
    persist(file,value){
      if(failWrites)throw Error('Synthetic persistence failure');
      writeRuntimeJsonSync(file,value);writes++;
    }});
  Object.assign(bridge.data,{fishId:'synthetic-fish',state:{stage:'alive',where:{kind:'home'}},now:'合成现状',at:{state:at,now:at},life:{...newLife(at),...who}});
  bridge.identityReady=true;
  const engine=new LifeEngine({bridge,identity:()=>who,clock:()=>now,settings:()=>settings,
    host:{idle:async()=>true,ready:async()=>true,cancel:async()=>{},remember:async()=>({ok:true}),
      prepare:async prompt=>{prepared++;return {prompt,estimate:{roundPromptTokens:12001,requestTokens:50000}};},
      run:async()=>{runs++;assert.fail('A rejected synthetic candidate must never run');}}});
  t.after(()=>{engine.closed=true;bridge.dispose();});
  return {bridge,engine,settings,who,setTime:value=>{now=value;},writes:()=>writes,prepared:()=>prepared,runs:()=>runs,
    failWrites:()=>{failWrites=true;},disk:()=>JSON.parse(fs.readFileSync(bridge.file,'utf8'))};
}

async function observe(f,action=()=>f.engine.tick()){
  const clone=globalThis.structuredClone,beforeWrites=f.writes();let wholeRuntimeClones=0;
  globalThis.structuredClone=(value,...options)=>{
    if(value===f.bridge.data)wholeRuntimeClones++;
    return clone(value,...options);
  };
  try{await action();return {wholeRuntimeClones,writes:f.writes()-beforeWrites};}
  finally{globalThis.structuredClone=clone;}
}

const plan=(id,extra={})=>({id,goal:'合成未完事项',reason:'合成原因',nextStep:'等候准确条件',revision:1,status:'pending',createdAt:NOW,updatedAt:NOW,nextAt:NOW+60000,...extra});

test('stable rejected ticks skip whole-runtime maintenance copies while candidate admission stays live',async t=>{
  const f=fixture(t,{settings:{activityWorkHours:'00:00-00:01'}});
  f.bridge.change(d=>d.life.queue.push({id:'synthetic-work',kind:'work',t:NOW,text:'合成待办',status:'pending',notBefore:0,provenance:{trusted:true}}));
  const first=await observe(f);
  assert.equal(first.wholeRuntimeClones,1);
  assert.match(f.engine.l.blocked,/工作时间/);
  const saved=fs.readFileSync(f.bridge.file,'utf8'),journal=f.engine.l.journal;
  const stable=await observe(f,async()=>{
    for(const offset of [1,2000,4000]){f.setTime(NOW+offset);await f.engine.tick();}
  });
  assert.equal(stable.wholeRuntimeClones,0);
  assert.equal(stable.writes,0);
  assert.equal(fs.readFileSync(f.bridge.file,'utf8'),saved);
  assert.equal(f.engine.l.queue[0].status,'pending');
  assert.equal(f.engine.l.journal,journal);
  assert.equal(f.prepared(),0);
  f.settings.activityWorkHours='';
  const changed=await observe(f);
  assert.equal(changed.wholeRuntimeClones,1);
  assert.equal(f.prepared(),1,'the same candidate is reconsidered when working hours allow it');
  assert.match(f.engine.l.blocked,/提示.*门槛/);
  assert.equal(f.runs(),0);
  assert.equal(f.engine.l.round,null);
  assert.equal(f.engine.l.scheduler.reservations.length,0);
  assert.deepEqual(f.engine.l.days,{});
});

test('business and real window changes invalidate maintenance but derived packet and rejection writes do not',async t=>{
  const f=fixture(t);
  await f.engine.tick();
  assert.ok(Number.isSafeInteger(f.bridge.businessVersion));
  const initial=f.bridge.businessVersion;
  f.engine.blocked('合成体积拒绝');f.engine.admission({reason:'合成体积拒绝',nextAllowedAt:0});
  assert.equal(f.bridge.businessVersion,initial);
  const key=chooseWindow(f.engine,'synthetic-maintenance-scope',{now:NOW,nonce:()=> 'synthetic-first'});
  assert.ok(f.bridge.businessVersion>initial);
  assert.equal((await observe(f)).wholeRuntimeClones,1);
  const windowVersion=f.bridge.businessVersion,history=f.engine.l.journal;
  f.bridge.changeLife(['contextWindow'],draft=>{draft.contextWindow.packet={mark:'synthetic-derived-packet',snapshot:{synthetic:true}};});
  assert.equal(f.bridge.businessVersion,windowVersion);
  assert.equal((await observe(f)).wholeRuntimeClones,0);
  f.bridge.changeLife(['contextWindow'],draft=>{draft.contextWindow.completed++;});
  assert.ok(f.bridge.businessVersion>windowVersion);
  assert.equal((await observe(f)).wholeRuntimeClones,1);
  assert.equal(f.engine.l.contextWindow.key,key);
  const beforeBusiness=f.bridge.businessVersion;
  f.bridge.change(d=>{d.now='合成的新世界资料';});
  assert.ok(f.bridge.businessVersion>beforeBusiness);
  assert.equal((await observe(f)).wholeRuntimeClones,1);
  assert.equal(f.engine.l.journal,history);
  assert.deepEqual(f.disk().life.journal,history);
});

test('memo checks object identity and configuration and keeps the original transaction without a known version',async t=>{
  const f=fixture(t);await f.engine.tick();
  f.bridge.data={...f.bridge.data};
  assert.equal((await observe(f)).wholeRuntimeClones,1);
  f.bridge.data.life=structuredClone(f.engine.l);
  assert.equal((await observe(f)).wholeRuntimeClones,1);
  f.settings.maxCalls=7;
  assert.equal((await observe(f)).wholeRuntimeClones,1);
  f.bridge.businessVersion=undefined;
  assert.equal((await observe(f)).wholeRuntimeClones,1);
  assert.equal((await observe(f)).wholeRuntimeClones,1);
});

test('the finite fallback rechecks unchanged maintenance at thirty seconds without reserving a round',async t=>{
  const f=fixture(t);await f.engine.tick();
  f.setTime(NOW+29999);
  assert.equal((await observe(f)).wholeRuntimeClones,0);
  f.setTime(NOW+30000);
  assert.equal((await observe(f)).wholeRuntimeClones,1);
  assert.equal(f.engine.l.round,null);
  assert.equal(f.engine.l.scheduler.reservations.length,0);
  assert.equal(f.runs(),0);
});

test('plan expiry and time waits take effect at their exact millisecond rather than the fallback',async t=>{
  for(const mode of ['expires','wait']){
    const f=fixture(t),deadline=NOW+1000;
    f.bridge.change(d=>d.life.plans.push(plan('synthetic-'+mode,mode==='expires'?{expiresAt:deadline}:{status:'waiting_event',nextAt:0,waitCondition:{kind:'time',at:deadline}})));
    await f.engine.tick();
    f.setTime(deadline-1);
    assert.equal((await observe(f)).wholeRuntimeClones,0,mode+' should remain unchanged before its boundary');
    assert.equal(f.engine.l.plans[0].status,mode==='expires'?'pending':'waiting_event');
    f.setTime(deadline);
    assert.equal((await observe(f)).wholeRuntimeClones,1,mode+' must run maintenance at its boundary');
    const actual=f.engine.l.plans[0];
    assert.equal(actual.status,mode==='expires'?'expired':'pending');
    if(mode==='wait'){assert.equal(actual.lastTimeWake,deadline);assert.equal(actual.nextAt,deadline);}
    assert.deepEqual(f.disk().life.plans[0],actual);
    assert.equal(f.runs(),0);
  }
});

test('Beijing midnight closes the prior day quota alert without postponing it to the fallback',async t=>{
  const start=Date.parse('2026-12-05T23:59:59+08:00'),deadline=start+1000,f=fixture(t,{at:start});
  f.bridge.change(d=>d.life.alerts.push({key:'synthetic-old-quota',kind:'quota',day:dayKey(start),status:'active'}));
  await f.engine.tick();f.setTime(deadline-1);
  assert.equal((await observe(f)).wholeRuntimeClones,0);
  assert.equal(f.engine.l.alerts[0].status,'active');
  f.setTime(deadline);
  assert.equal((await observe(f)).wholeRuntimeClones,1);
  assert.equal(f.engine.l.alerts[0].status,'closed');
  assert.equal(f.engine.l.alerts[0].closedAt,deadline);
  assert.equal(f.disk().life.alerts[0].closedAt,deadline);
  assert.equal(f.runs(),0);
});

test('pending usage becomes unknown exactly thirty seconds after its own timestamp',async t=>{
  const f=fixture(t),deadline=NOW+1000;
  f.bridge.change(d=>d.life.costs.records.push({key:'synthetic-pending-cost',status:'pending',at:deadline-30000,freshInput:null,cachedInput:null,output:null,estimatedCny:null}));
  await f.engine.tick();f.setTime(deadline-1);
  assert.equal((await observe(f)).wholeRuntimeClones,0);
  assert.equal(f.engine.l.costs.records[0].status,'pending');
  f.setTime(deadline);
  assert.equal((await observe(f)).wholeRuntimeClones,1);
  assert.equal(f.engine.l.costs.records[0].status,'unknown');
  assert.equal(f.engine.l.costs.records[0].reason,'usage-missing');
  assert.equal(f.disk().life.costs.records[0].status,'unknown');
});

test('future state evidence activates only at its timestamp and the existing freshness guard remains live',async t=>{
  const f=fixture(t),stateAt=NOW+1000;
  f.bridge.change(d=>{
    d.at.state=stateAt;d.state.doing={name:'合成耗时活动'};
    d.life.plans.push(plan('synthetic-idle-wait',{status:'waiting_event',nextAt:0,waitCondition:{kind:'state',when:'idle'}}));
  });
  await f.engine.tick();f.setTime(stateAt-1);
  assert.equal((await observe(f)).wholeRuntimeClones,0);
  assert.equal(f.engine.l.plans[0].waitObservedBusy,undefined);
  f.setTime(stateAt);
  assert.equal((await observe(f)).wholeRuntimeClones,1);
  assert.equal(f.engine.l.plans[0].waitObservedBusy,true);
  f.setTime(stateAt+180000);await f.engine.tick();
  assert.doesNotMatch(f.engine.l.blocked,/等待有效世界身份和现状/);
  f.setTime(stateAt+180001);await f.engine.tick();
  assert.match(f.engine.l.blocked,/等待有效世界身份和现状/);
  assert.equal(f.engine.l.plans[0].status,'waiting_event');
  assert.equal(f.runs(),0);
});

test('failed generic and scoped commits do not advance the successful business version or erase prior history',t=>{
  for(const mode of ['generic','scoped']){
    const f=fixture(t);
    chooseWindow(f.engine,'synthetic-failure-scope',{now:NOW,nonce:()=>mode});
    f.bridge.change(d=>d.life.journal.push({id:'synthetic-original-receipt',status:'confirmed',result:'原合成回执'}));
    const before=structuredClone(f.bridge.data),disk=fs.readFileSync(f.bridge.file,'utf8'),version=f.bridge.businessVersion,writes=f.writes(),history=f.engine.l.journal;
    assert.ok(Number.isSafeInteger(version));f.failWrites();
    assert.throws(()=>mode==='generic'
      ?f.bridge.change(d=>{d.life.journal.push({id:'synthetic-uncommitted'});})
      :f.bridge.changeLife(['contextWindow'],draft=>{draft.contextWindow.completed++;}),/保存|持久/);
    assert.equal(f.bridge.businessVersion,version,mode);
    assert.equal(f.writes(),writes,mode);
    assert.deepEqual(f.bridge.data,before,mode);
    assert.equal(fs.readFileSync(f.bridge.file,'utf8'),disk,mode);
    assert.equal(f.engine.l.journal.length,1);
    assert.equal(f.engine.l.journal[0].id,'synthetic-original-receipt');
    if(mode==='scoped')assert.equal(f.engine.l.journal,history);
  }
});
