import test from 'node:test';
import assert from 'node:assert/strict';
import {performance} from 'node:perf_hooks';
import {newLife} from '../extensions/aurabot/fish-world/state.mjs';
import {purchaseOutcomeProof,reconcileMutationResolutions,verifiedMutationResolution,mutationOutcomeView} from '../extensions/aurabot/fish-world/mutation-resolution.mjs';
import {writeTestResult} from '../scripts/lib/test-workspace.js';

const W='mcp__fish-world__world_',AT=Date.parse('2026-11-28T15:07:47.716+08:00'),NOW=Date.parse('2026-12-01T20:00:00+08:00'),options={fishId:'synthetic#1',now:NOW};
function fixture(){
  const l={...newLife(AT-60000),owner:'synthetic-owner',persona:'synthetic-persona',contextWindow:{windows:[{key:'old',sessionId:'session-old',at:AT-60000},{key:'proof',sessionId:'session-proof',at:AT},{key:'history',sessionId:'session-history',at:AT}]}};
  const row=(id,tool,result,at,sessionId,round,args={})=>({id,tool:W+tool,result,at,finishedAt:at+1000,sessionId,round,args:JSON.stringify(args),status:'confirmed',isError:false});
  const menu='11-28 周六 15:07 · 晴 5°C\n你在：合成超市\n身体：合成精力\n在这里能买（world_do 填 id，count 是买几件）：\n· 大米 rice —— 20 贝一袋（10 份），合成大米（中件）',event='15:08  买了 1 袋大米，花了 20 贝';
  const unknown={id:'unknown-rice',tool:W+'do',result:'Error: Request timed out',at:AT,finishedAt:AT+15324,sessionId:'session-old',round:'old-round',args:'{"id":"rice","count":1}',status:'uncertain',isError:true};
  l.journal=[row('before','now',menu,AT-6000,'session-old','old-round'),unknown,row('after','now','11-28 周六 15:13 · 晴 5°C\n你在：合成超市\n身体：合成精力\n\n上次看过之后：\n'+event,AT+322000,'session-proof','proof-round'),row('history','history',event,AT+8100000,'session-history','history-round')];
  return {l,unknown};
}
function trackIterations(journal){
  let passes=0;const iterator=journal[Symbol.iterator];Object.defineProperty(journal,Symbol.iterator,{configurable:true,value:function*(){passes++;yield*iterator.call(this);}});
  return {get passes(){return passes;},reset(){passes=0;}};
}

test('batch proof retains every public proof field and never changes original receipt objects or contents',()=>{
  const {l,unknown}=fixture(),original=JSON.stringify(l),journal=l.journal,rows=[...journal],expected=purchaseOutcomeProof(l,unknown,options);assert.equal(expected?.kind,'purchase-completed');
  assert.deepEqual(reconcileMutationResolutions(l,options),{changed:1,callIds:[unknown.id]});assert.deepEqual(l.mutationResolutions[0].proof,expected);assert.equal(l.journal,journal);rows.forEach((row,i)=>assert.equal(l.journal[i],row));
  const copy=JSON.parse(JSON.stringify(l));delete copy.mutationResolutions;const initial=JSON.parse(original);delete initial.mutationResolutions;assert.deepEqual(copy,initial);assert.ok(verifiedMutationResolution(l,unknown,options));
});
test('fresh batches recheck appended duplicate IDs, window ownership and changed receipt facts instead of using stale indexes',()=>{
  const {l,unknown}=fixture();reconcileMutationResolutions(l,options);assert.equal(mutationOutcomeView(l,options).items.length,1);
  l.journal.push({...l.journal[0]});assert.equal(verifiedMutationResolution(l,unknown,options),null);assert.deepEqual(mutationOutcomeView(l,options).items,[]);l.journal.pop();
  const windows=l.contextWindow.windows;l.contextWindow.windows=[];assert.equal(verifiedMutationResolution(l,unknown,options),null);l.contextWindow.windows=windows;assert.ok(verifiedMutationResolution(l,unknown,options));
  const text=l.journal[2].result;l.journal[2].result+='\nchanged';assert.equal(verifiedMutationResolution(l,unknown,options),null);l.journal[2].result=text;assert.ok(verifiedMutationResolution(l,unknown,options));
});
test('no public proof or batch entry point reads caller-supplied indexes or invokes a forged index factory',()=>{
  const {l,unknown}=fixture();reconcileMutationResolutions(l,options);l.contextWindow.windows=[];
  const forged={...options,get index(){assert.fail('external index must not be accepted');},get getIndex(){assert.fail('external factory must not be accepted');}},factory=()=>assert.fail('fourth argument is not an internal capability');
  assert.equal(purchaseOutcomeProof(l,unknown,forged,factory),null);assert.equal(verifiedMutationResolution(l,unknown,forged,factory),null);assert.deepEqual(mutationOutcomeView(l,forged).items,[]);assert.equal(reconcileMutationResolutions(l,forged).changed,0);
});
test('view shares one private journal index across candidate validation and avoids indexing an empty outcome selection',()=>{
  const {l}=fixture();reconcileMutationResolutions(l,options);const reads=trackIterations(l.journal);assert.equal(mutationOutcomeView(l,options).items.length,1);assert.equal(reads.passes,1);
  reads.reset();assert.deepEqual(mutationOutcomeView(l,{...options,callIds:['unrelated']}).items,[]);assert.equal(reads.passes,0);assert.deepEqual(mutationOutcomeView(l,{...options,limit:0}).items,[]);assert.equal(reads.passes,0);
});
test('synthetic reconciliation benchmark replaces per-call journal index rebuilding with exactly one batch index',()=>{
  const {l}=fixture();l.journal=[];l.mutationResolutions=[];
  for(let i=0;i<6000;i++)l.journal.push({id:'synthetic-history-'+i,type:'round',text:'合成历史记录，不含真实聊天。'.repeat(10)});
  const unknowns=Array.from({length:120},(_,i)=>({id:'synthetic-unknown-'+i,tool:W+'do',args:'{"id":"rice"}',result:'Error: Request timed out',status:'failed',isError:true,at:AT+i*1000,finishedAt:AT+i*1000+500,round:'synthetic-no-before-'+i,sessionId:'session-old'}));l.journal.push(...unknowns);
  const reads=trackIterations(l.journal),original=JSON.stringify(l);const start=performance.now(),reference=unknowns.map(row=>purchaseOutcomeProof(l,row,options)),standaloneMs=performance.now()-start,standalonePasses=reads.passes;
  reads.reset();const batchStart=performance.now(),result=reconcileMutationResolutions(l,options),batchMs=performance.now()-batchStart,batchPasses=reads.passes;
  assert.ok(reference.every(proof=>proof===null));assert.deepEqual(result,{changed:0,callIds:[]});assert.equal(JSON.stringify(l),original);assert.equal(standalonePasses,unknowns.length);assert.equal(batchPasses,2,'one outer reconciliation scan and one private index construction');
  const report={synthetic:true,realDataRead:false,journalRows:l.journal.length,reviewedUnknowns:unknowns.length,standaloneIndexPasses:standalonePasses,batchTotalJournalPasses:batchPasses,standaloneMs,batchMs,speedup:standaloneMs/Math.max(batchMs,.001),limitation:'Equivalent current public proof entry points versus one synchronous reconciliation batch; no live-host latency or CPU claim.'};writeTestResult(report);console.log(JSON.stringify(report));
});
