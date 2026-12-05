import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {performance} from 'node:perf_hooks';
import {FishBridge} from '../extensions/aurabot/fish-world/bridge.mjs';
import {testRuntimeRoot,writeTestResult} from '../scripts/lib/test-workspace.js';

const NOW=Date.parse('2026-12-03T22:00:00+08:00');
function fixture(t,initial){
 const folder=fs.mkdtempSync(path.join(testRuntimeRoot(null),'fish-json-'));
 const bridge=new FishBridge({file:path.join(folder,'runtime.json'),credential:()=>'',fetcher:()=>{throw Error('Synthetic test forbids network');},clock:()=>NOW});
 if(initial)bridge.data=initial;t.after(()=>bridge.dispose());return bridge;
}
function legacyChange(fn){if(this.fatal)throw Error(this.fatal);const prior=structuredClone(this.data);try{const value=fn(this.data);if(JSON.stringify(prior)!==JSON.stringify(this.data))this.save();return value;}catch(error){this.data=prior;throw error;}}
function compare(t,initial,mutate){
 const a=fixture(t,structuredClone(initial)),b=fixture(t,structuredClone(initial));let oldSaves=0,newSaves=0;
 a.save=()=>{oldSaves++;};b.save=()=>{newSaves++;};let oldError,newError;
 try{legacyChange.call(a,mutate);}catch(error){oldError=error;}
 try{b.change(mutate);}catch(error){newError=error;}
 assert.equal(!!newError,!!oldError);if(oldError)assert.equal(newError.name,oldError.name);
 assert.equal(newSaves,oldSaves);if(oldError)assert.deepEqual(b.data,a.data);else assert.equal(JSON.stringify(b.data),JSON.stringify(a.data));return newSaves;
}
test('plain-state no-op fast path preserves JSON omission nonfinite numbers negative zero arrays and property order',t=>{
 for(const [initial,mutate,saves]of [
  [{value:1},()=>{},0],
  [{value:1},d=>{d.omitted=undefined;},0],
  [{value:undefined},d=>{delete d.value;},0],
  [{value:NaN},d=>{d.value=null;},0],
  [{value:Infinity},d=>{d.value=-Infinity;},0],
  [{value:-0},d=>{d.value=0;},0],
  [{values:[undefined,NaN,Infinity]},d=>{d.values=[null,null,null];},0],
  [{value:1},d=>{d.value=2;},1],
  [{a:1,b:2},d=>{delete d.a;d.a=1;},1],
  [{value:1},d=>{d.value=undefined;},1],
  [{values:[1]},d=>{d.values.push(2);},1],
  [{values:[undefined]},d=>{delete d.values[0];},0],
 ])assert.equal(compare(t,initial,mutate),saves);
});
test('dates maps toJSON accessors aliases cycles and BigInt preserve the original JSON fallback behavior',t=>{
 compare(t,{date:new Date(NOW)},()=>{});
 compare(t,{value:new Map([['a',1]])},d=>{d.value.set('b',2);});
 compare(t,{value:{a:1}},d=>{d.value.toJSON=()=>({a:1});});
 compare(t,{value:{a:1}},d=>{d.value.toJSON=()=>({a:2});});
 compare(t,{value:{a:1}},d=>{Object.defineProperty(d.value,'a',{get:()=>2,enumerable:true});});
 const shared={text:'synthetic shared string'};compare(t,{a:shared,b:shared},()=>{});
 const cycle={};cycle.self=cycle;compare(t,cycle,()=>{});
 compare(t,{value:1n},()=>{});
});
test('successful commits preserve live references across awaits and callback or persistence failure retains whole-state rollback',async t=>{
 const bridge=fixture(t),life=bridge.data.life,row={id:'synthetic-outbox',state:'sending'};life.outbox.push(row);let saves=0;
 bridge.save=()=>{saves++;};bridge.change(d=>{d.life.blocked='synthetic';});assert.equal(bridge.data.life,life);assert.equal(life.outbox[0],row);
 await Promise.resolve();bridge.change(()=>{row.state='sent';});assert.equal(bridge.data.life.outbox[0].state,'sent');assert.equal(saves,2);
 const before=structuredClone(bridge.data);assert.throws(()=>bridge.change(d=>{d.life.blocked='uncommitted';throw Error('synthetic callback');}),/callback/);assert.deepEqual(bridge.data,before);
 bridge.save=()=>{throw Error('synthetic persistence');};assert.throws(()=>bridge.change(d=>{d.life.blocked='uncommitted';}),/persistence/);assert.deepEqual(bridge.data,before);
});
test('genuine changed JSON still persists atomically through the original save implementation',t=>{
 const bridge=fixture(t);bridge.change(d=>{d.life.blocked='合成真实变化';});assert.equal(JSON.parse(fs.readFileSync(bridge.file)).life.blocked,'合成真实变化');
});
test('managed synthetic 25MB and near-runtime-shaped ledgers benchmark the no-op transaction with identical saved state',t=>{
 const results=[];
 for(const [label,rows,payload]of [['near-runtime',1800,'合成回执文字与历史资料。'.repeat(80)],['25MB',5000,'合成回执文字与历史资料。'.repeat(160)]]){
  const bridge=fixture(t),l=bridge.data.life;
  l.owner='synthetic-owner';l.persona='synthetic-persona';
  l.journal=Array.from({length:rows},(_,i)=>({id:'synthetic-'+i,type:'tool',status:'confirmed',at:NOW-i*1000,args:JSON.stringify({place:'synthetic-place',id:i}),result:payload+i}));
  l.plans=Array.from({length:35},(_,i)=>({id:'synthetic-plan-'+i,goal:'合成待办',status:'active',revision:i,history:[]}));
  l.costs.rounds=Array.from({length:180},(_,i)=>({roundId:'synthetic-round-'+i,at:NOW-i*1000,reported:{inputTokens:10,outputTokens:2}}));
  l.outbox=[{id:'synthetic-share',state:'sent',at:NOW,text:'合成已递送分享'}];
  const initial=JSON.stringify(bridge.data),bytes=Buffer.byteLength(initial);if(label==='25MB')assert.ok(bytes>=25*1024*1024);
  bridge.save=()=>{throw Error('No-op benchmark cannot save');};
  const measure=fn=>{const at=performance.now();for(let i=0;i<3;i++)fn.call(bridge,()=>{});return performance.now()-at;};
  // Warm both paths before measuring the same immutable synthetic state.
  legacyChange.call(bridge,()=>{});bridge.change(()=>{});
  const beforeMs=measure(legacyChange),afterMs=measure(bridge.change);
  assert.equal(JSON.stringify(bridge.data),initial);assert.ok(afterMs<beforeMs,label+' no-op path must improve');
  results.push({label,bytes,iterations:3,beforeMs,afterMs,speedup:beforeMs/afterMs});
 }
 const report={synthetic:true,realHistoryRead:false,results,limitation:'Includes the retained structuredClone rollback snapshot. No real host CPU or end-to-end latency claim.'};
 writeTestResult(report);console.log(JSON.stringify(report));
});
