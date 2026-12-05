import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {performance} from 'node:perf_hooks';
import {FishBridge} from '../extensions/aurabot/fish-world/bridge.mjs';
import {LifeEngine} from '../extensions/aurabot/fish-world/life.mjs';
import {chooseWindow,windowPrompt,bindWindow} from '../extensions/aurabot/fish-world/world-window.mjs';
import {testRuntimeRoot,writeTestResult} from '../scripts/lib/test-workspace.js';

const NOW=Date.parse('2026-12-03T22:00:00+08:00'),who={owner:'synthetic-owner',persona:'synthetic-persona'};
function fixture(t,{sharing=true}={}){
  const folder=fs.mkdtempSync(path.join(testRuntimeRoot(null),'fish-transaction-'));
  const bridge=new FishBridge({file:path.join(folder,'runtime.json'),credential:()=>'',fetcher:()=>{throw Error('Synthetic test forbids network');},clock:()=>NOW});
  Object.assign(bridge.data,{fishId:'synthetic-fish',state:{stage:'alive'},now:'合成现场',at:{state:NOW}});
  const settings={sharing,autonomy:false};
  const engine=new LifeEngine({bridge,identity:()=>who,clock:()=>NOW,settings:()=>settings,host:{idle:async()=>true,cancel:async()=>{},remember:async()=>({ok:true})}});
  t.after(()=>bridge.dispose());return {bridge,engine,folder,settings};
}

test('small life transactions persist selected changes while preserving every unrelated history reference',t=>{
  const {bridge,engine}=fixture(t);engine.l.journal.push({id:'synthetic-untouched',text:'合成历史原话'});
  const life=engine.l,journal=life.journal,costs=life.costs,plans=life.plans;
  const value=bridge.changeLife(['admission'],draft=>{draft.admission={reason:'合成拒绝',nextAllowedAt:NOW+1000};return 17;});
  assert.equal(value,17);assert.equal(engine.l,life);assert.equal(life.journal,journal);assert.equal(life.costs,costs);assert.equal(life.plans,plans);
  const disk=JSON.parse(fs.readFileSync(bridge.file));assert.deepEqual(disk.life.journal,journal);assert.equal(disk.life.admission.nextAllowedAt,NOW+1000);
});
test('no-op selected transactions preserve selected identities and do not save',t=>{
  const {bridge,engine}=fixture(t);engine.l.admission={reason:'same',nextAllowedAt:0};let saves=0;bridge.save=()=>{saves++;};
  const before=engine.l.admission;bridge.changeLife(['admission'],draft=>{draft.admission={reason:'same',nextAllowedAt:0};});
  assert.equal(saves,0);assert.equal(engine.l.admission,before);
});
test('scoped callbacks cannot read existing undeclared fields or write unknown fields',t=>{
  const {bridge,engine}=fixture(t),before=JSON.stringify(engine.l);
  assert.throws(()=>bridge.changeLife(['admission'],draft=>draft.journal),/未声明/);
  assert.throws(()=>bridge.changeLife(['admission'],draft=>{draft.extra='bad';}),/extensible|property/i);
  assert.throws(()=>bridge.changeLife(['admission'],draft=>{draft.controls={};}),/未声明/);
  for(const fields of [[],['journal'],['outbox'],['sharingPolicy'],['controls'],['__proto__'],['admission','admission']])assert.throws(()=>bridge.changeLife(fields,()=>{}),/无效/);
  assert.throws(()=>bridge.changeLife(['admission'],()=>Promise.resolve()),/同步/);
  assert.equal(JSON.stringify(engine.l),before);
});
test('callback and persistence failures roll back selected fields without replacing the live life or its history',t=>{
  const {bridge,engine}=fixture(t),life=engine.l,journal=life.journal,admission=life.admission,disk=fs.readFileSync(bridge.file,'utf8');
  assert.throws(()=>bridge.changeLife(['admission'],draft=>{draft.admission={reason:'uncommitted'};throw Error('synthetic callback');}),/callback/);
  assert.equal(life.admission,admission);assert.equal(fs.readFileSync(bridge.file,'utf8'),disk);
  bridge.save=()=>{throw Error('synthetic persistence failure');};
  assert.throws(()=>bridge.changeLife(['admission'],draft=>{draft.admission={reason:'uncommitted'};}),/persistence/);
  assert.equal(engine.l,life);assert.equal(life.admission,admission);assert.equal(life.journal,journal);
  delete life.contextWindow;assert.throws(()=>bridge.changeLife(['contextWindow'],draft=>{draft.contextWindow={key:'never-committed'};}),/persistence/);
  assert.equal(Object.hasOwn(life,'contextWindow'),false);
});
test('existing window fast path skips transactions and historical boundary scans while validating identity',t=>{
  const {bridge,engine}=fixture(t),key=chooseWindow(engine,'synthetic-base',{nonce:()=> 'initial',now:NOW});
  let calls=0;const generic=bridge.change.bind(bridge),scoped=bridge.changeLife.bind(bridge);
  bridge.change=fn=>{calls++;return generic(fn);};bridge.changeLife=(fields,fn)=>{calls++;return scoped(fields,fn);};
  Object.defineProperty(engine.l,'journal',{get(){throw Error('Unneeded historical scan');},configurable:true,enumerable:true});
  for(let i=0;i<20;i++)assert.equal(chooseWindow(engine,'synthetic-base'),key);
  assert.equal(calls,0);assert.throws(()=>chooseWindow(engine,'another-identity'),/身份/);
});
test('real rollover retains legacy binding, completed-round count and all history through the scoped transaction',t=>{
  const {bridge,engine}=fixture(t);engine.l.sessionId='synthetic-legacy';engine.l.journal.push({id:'history-kept',status:'confirmed'});
  const history=engine.l.journal,first=chooseWindow(engine,'synthetic-base',{nonce:()=> 'one',now:NOW});
  assert.equal(engine.l.contextWindow.windows[0].sessionId,'synthetic-legacy');bindWindow(engine.l,'synthetic-new');
  engine.l.contextWindow.completed=16;const second=chooseWindow(engine,'synthetic-base',{nonce:()=> 'two',now:NOW+1});
  assert.notEqual(second,first);assert.equal(engine.l.contextWindow.completed,0);assert.equal(engine.l.contextWindow.epoch,2);
  assert.equal(engine.l.journal,history);assert.equal(JSON.parse(fs.readFileSync(bridge.file)).life.journal[0].id,'history-kept');
});
test('window packet persistence uses only contextWindow and still retains original historical ledgers',t=>{
  const {bridge,engine}=fixture(t);chooseWindow(engine,'synthetic-base',{nonce:()=> 'one',now:NOW});
  const history=engine.l.journal,costs=engine.l.costs;bridge.change=()=>{throw Error('Whole-runtime transaction is forbidden on this path');};
  const text=windowPrompt(engine,'合成固定规则',{identity:who,now:NOW});assert.match(text,/完整交接快照/);
  assert.equal(engine.l.journal,history);assert.equal(engine.l.costs,costs);assert.ok(JSON.parse(fs.readFileSync(bridge.file)).life.contextWindow.packet.mark);
});
test('sharing toggles and TTL expiry retain live outbox references and leave quota history unchanged',t=>{
  const {bridge,engine,settings}=fixture(t);engine.l.outbox.push({id:'synthetic-share',state:'pending',at:NOW,text:'合成分享',importance:'important'});
  const journal=engine.l.journal,outbox=engine.l.outbox,row=outbox[0],days=JSON.stringify(engine.l.days);
  settings.sharing=false;engine.syncSharingPolicy(NOW);assert.equal(engine.l.outbox[0].state,'suppressed');
  assert.equal(engine.l.outbox,outbox);assert.equal(engine.l.outbox[0],row);
  settings.sharing=true;engine.syncSharingPolicy(NOW+1);assert.equal(engine.l.outbox[0].state,'suppressed');
  engine.l.outbox.push({id:'expired',state:'pending',at:NOW-1800001,text:'合成过期分享',importance:'important'});
  engine.syncSharingPolicy(NOW);assert.equal(engine.l.outbox[1].state,'suppressed');assert.equal(engine.l.journal,journal);assert.equal(JSON.stringify(engine.l.days),days);
});
test('a sharing toggle while a queued receipt is awaited preserves the live row and persists the eventual delivery state',async t=>{
  const {bridge,engine,settings}=fixture(t);let resolveReceipt;
  t.after(()=>resolveReceipt?.({state:'sent'}));
  const row={id:'synthetic-queued',state:'queued',at:NOW,text:'合成已提交分享',importance:'important',owner:who.owner,persona:who.persona,deliveryId:'synthetic-delivery'};
  engine.l.outbox.push(row,{id:'synthetic-unsent',state:'pending',at:NOW,text:'合成未提交分享',importance:'important'});
  const outbox=engine.l.outbox;engine.host.deliveryStatus=()=>new Promise(resolve=>{resolveReceipt=resolve;});
  const delivery=engine.deliver();assert.equal(typeof resolveReceipt,'function');
  settings.sharing=false;engine.syncSharingPolicy(NOW);
  assert.equal(engine.l.outbox,outbox);assert.equal(engine.l.outbox[0],row);assert.equal(engine.l.outbox[1].state,'suppressed');
  resolveReceipt({state:'sent'});await delivery;
  assert.equal(row.state,'sent');assert.equal(engine.l.outbox[0].state,'sent');assert.equal(JSON.parse(fs.readFileSync(bridge.file)).life.outbox[0].state,'sent');
});
test('repeated blocked/admission states are no-ops but genuine changes persist immediately',t=>{
  const {bridge,engine}=fixture(t);let saves=0;bridge.save=()=>{saves++;};bridge.change=()=>{throw Error('Whole-runtime transaction is forbidden on this path');};
  engine.admission({reason:'same',nextAllowedAt:NOW});for(let i=0;i<100;i++)engine.admission({reason:'same',nextAllowedAt:NOW});assert.equal(saves,1);
  engine.admission({reason:'same',nextAllowedAt:NOW+1});assert.equal(saves,2);engine.blocked('same');engine.blocked('same');assert.equal(saves,3);
});
test('synthetic large-history benchmark proves small no-op transactions never clone or serialize historical ledgers',t=>{
  const {bridge,engine}=fixture(t),payload='合成历史资料。'.repeat(240);let reads=0;
  const rows=Array.from({length:4200},(_,i)=>({id:'synthetic-'+i,text:i+payload,status:'confirmed'}));
  Object.defineProperty(engine.l,'journal',{get(){reads++;return rows;},enumerable:true,configurable:true});
  engine.l.costs.syntheticPayload=Array.from({length:900},(_,i)=>({id:i,text:i+payload}));engine.l.admission={reason:'unchanged',nextAllowedAt:0};
  const bytes=Buffer.byteLength(JSON.stringify(bridge.data));bridge.save=()=>{throw Error('A no-op benchmark must never save');};
  reads=0;const beforeAt=performance.now();for(let i=0;i<3;i++)bridge.change(()=>{});const beforeMs=performance.now()-beforeAt,beforeReads=reads;
  reads=0;const afterAt=performance.now();for(let i=0;i<3;i++)bridge.changeLife(['admission'],()=>{});const afterMs=performance.now()-afterAt;
  assert.ok(beforeReads>=3);assert.equal(reads,0);assert.ok(afterMs<beforeMs);
  const result={synthetic:true,realHistoryRead:false,fixtureBytes:bytes,iterations:3,beforeMs,afterMs,speedup:beforeMs/Math.max(afterMs,.001),beforeHistoricalReads:beforeReads,afterHistoricalReads:reads,
    limitation:'Isolated transaction mechanics with a save-denying fixture; no live-host CPU or end-to-end latency claim.'};
  writeTestResult(result);console.log(JSON.stringify(result));
});
