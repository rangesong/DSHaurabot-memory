import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import {createHash} from 'node:crypto';
import {createRequire} from 'node:module';
import {AsyncLocalStorage} from 'node:async_hooks';
import {COST_METER_FINISH_PATCH,patchCostMeterFinish,costMeterFinishTransforms} from '../scripts/lib/cost-meter-finish-patch.js';

const meter=process.env.COST_METER_SOURCE||'D:/DSH/profiles/desktop/node_modules/dsh-cost-meter';
const available=fs.existsSync(path.join(meter,COST_METER_FINISH_PATCH.file));
const active={skip:!available};
const sha=value=>createHash('sha256').update(value).digest('hex');
function reviewedBefore(source){
  const hash=sha(source);if(hash===COST_METER_FINISH_PATCH.before_sha256)return source;
  assert.equal(hash,COST_METER_FINISH_PATCH.after_sha256,'Only the exact reviewed before/after program can supply test fixtures');
  const transform=fs.readFileSync(new URL('../scripts/lib/cost-meter-finish-patch.js',import.meta.url),'utf8').replaceAll('\r\n','\n');
  const literal=name=>{const match=transform.match(new RegExp('const '+name+'=String.raw`([\\s\\S]*?)`;'));assert.ok(match,'Reviewed transform literal '+name);return match[1];};
  let before=source;
  for(const [after,old]of [
    ['    if (pending) return pending // Timer overlap joins one pass; only internal file races request a rerun.','    if (pending) { rerun = true; return pending.then(() => rerun ? ingest() : undefined) }'],
    [literal('newFinish'),literal('oldFinish')],
  ]){assert.equal(before.split(after).length,2,'Exact reverse anchor must occur once');before=before.replace(after,old);}
  assert.equal(sha(before),COST_METER_FINISH_PATCH.before_sha256,'Reconstructed baseline must match every original byte');
  assert.equal(patchCostMeterFinish(before,{version:COST_METER_FINISH_PATCH.version}).source,source,'Exact reviewed forward transform must round-trip');
  return before;
}
let original='',patched='',billing='',history='',parse;
if(available){
  assert.ok(process.env.THINKSTAR_TEST_TMP,'Run through scripts/run-tests.js');
  original=reviewedBefore(fs.readFileSync(path.join(meter,COST_METER_FINISH_PATCH.file),'utf8'));
  fs.writeFileSync(path.join(process.env.THINKSTAR_TEST_TMP,'cost-meter-reviewed-before.js'),original,{flag:'wx'});
  billing=fs.readFileSync(path.join(meter,'lib/billing-stream.js'),'utf8');
  history=fs.readFileSync(path.join(meter,'lib/billion-context-history.js'),'utf8');
  ({parse}=createRequire(path.join(meter,'package.json'))('acorn'));
  patched=patchCostMeterFinish(original,{version:'1.9.72'}).source;
}
const usage={inputTokens:3,cacheReadTokens:5,cacheWriteTokens:0,outputTokens:2,reasoningTokens:0};
const turn=()=>new Promise(setImmediate);
const clone=value=>JSON.parse(JSON.stringify(value));
function stripModule(source){
  const ast=parse(source,{sourceType:'module',ecmaVersion:'latest'});
  let out='',at=0;
  for(const node of ast.body){
    if(node.type==='ImportDeclaration'){out+=source.slice(at,node.start);at=node.end;}
    else if(node.type==='ExportNamedDeclaration'){out+=source.slice(at,node.start);at=node.declaration.start;}
  }
  return out+source.slice(at);
}
function historyKernel(){
  const names=new Set(['tokenKeys','providerHosts','billionRoot','billionSessionKey','billionStreamPath','validSessionId','usageOnly','validUsage','usageSignature','usageBuckets',
    'billionProvider','coverageCounts','observeCoverage','checkedBillionCoverage','coverageResult','billionCoverage','billionCoverageIndex','billionHostMeter']);
  const ast=parse(history,{sourceType:'module',ecmaVersion:'latest'}),parts=[];
  for(const item of ast.body){const node=item.type==='ExportNamedDeclaration'?item.declaration:item;
    if(node?.type==='FunctionDeclaration'&&names.has(node.id.name))parts.push(history.slice(node.start,node.end));
    if(node?.type==='VariableDeclaration'&&node.declarations.some(d=>names.has(d.id.name)))parts.push(history.slice(node.start,node.end));
  }
  return parts.join('\n');
}
function persistent(){return {disk:new Map(),calls:[],records:[],cursors:{},uid:0};}
function harness({state=persistent(),source=patched,holdPoll=false,failFinishSave=false,failNotify=false,failAccount=0}={}){
  const stats={polls:0,refresh:0,native:0,accountAttempts:0},gates=[],timers=[],events=new Map();
  let clock=100000,failWrite=failFinishSave,accountFailures=failAccount,hiddenCallScans=0;
  const root='/synthetic/ledger.json.billion-context',sid='synthetic-owner';
  const key=id=>createHash('sha256').update(id).digest('hex');
  const streamPath=id=>path.join(root,'streams',key(sid),id+'.json');
  const ledger={path:'/synthetic/ledger.json',config:{},usageCursors:state.cursors,
    refresh(){stats.refresh++;},
    account(tokens,model,session,at,provider,meter){
      stats.accountAttempts++;if(accountFailures-->0)throw Error('Synthetic atomic ledger rejection');
      if(meter&&(state.cursors[meter.source]??0)>=meter.seq)return false;
      if(meter)state.cursors[meter.source]=meter.seq;
      state.records.push(clone({tokens,model,session,at,provider,meter:meter??null}));return true;
    },advanceUsageCursor(meter){state.cursors[meter.source]=Math.max(state.cursors[meter.source]??0,meter.seq);},
  };
  const files=()=>[...state.disk].filter(([p])=>p.startsWith(path.join(root,'streams')+path.sep)).map(([p])=>({path:p,key:key(sid),sessionId:sid}));
  const read=p=>{if(!state.disk.has(p))throw Object.assign(Error('Synthetic absent file'),{code:'ENOENT'});return clone(state.disk.get(p));};
  const env={AsyncLocalStorage,createHash,URL,randomUUID:()=>`00000000-0000-4000-8000-${String(++state.uid).padStart(12,'0')}`,
    basename:path.basename,dirname:path.dirname,join:path.join,structuredClone,console:{warn(){}},
    Date:{now:()=>clock},setTimeout:fn=>{clock+=25;queueMicrotask(fn);return {unref(){}};},
    setInterval:fn=>{timers.push(fn);return {unref(){}};},clearInterval(){},
    billionVersionSupported:()=>true,installBillionAuto:()=>()=>{},
    createBillionPeerLookup:()=>({read:async()=>null,invalidate(){},dispose(){}}),
    createBillionInventory:()=>({async poll(){stats.polls++;if(holdPoll)await new Promise(resolve=>gates.push(resolve));return {streams:files(),calls:hiddenCallScans-->0?[]:state.calls,archives:[]};}}),
    writeBillionJson(p,value){if(failWrite&&value.finished)throw Error('Synthetic atomic rename rejection');state.disk.set(p,clone(value));},
    readBillionJson:read,notifyJournalChange(){if(failNotify)throw Error('Synthetic notification failure after atomic commit');},
    listBillionFiles:(_ledger,id)=>state.calls.filter(f=>!id||f.key===key(id)),
    async *iterateBillionCalls(file,start=0){for(let i=start;i<file.rows.length;i++)yield {row:clone(file.rows[i]),offset:i+1};},
    journalInfoAsync:async p=>{const f=state.calls.find(f=>f.path===p);if(!f)throw Object.assign(Error('missing'),{code:'ENOENT'});return {size:f.rows.length,mtime:f.rows.length};},
    lstat:async p=>({isFile:()=>state.disk.has(p),isSymbolicLink:()=>false,size:JSON.stringify(state.disk.get(p)).length,mtimeMs:1}),
    readBillionStreamFileAsync:async f=>read(f.path),
    readBillionStreamAsync:async (_ledger,row)=>state.disk.has(streamPath(row.streamId))?read(streamPath(row.streamId)):null,
    readBillionStreamArchive:async()=>[],archiveUsageJournals:async()=>{},maintainBillionStorage:async()=>{},
  };
  const context=vm.createContext(env,{codeGeneration:{strings:false,wasm:false}});
  new vm.Script(historyKernel()+'\n'+stripModule(source)+'\n'+stripModule(billing)+'\nglobalThis.install=installBillionContextBilling;globalThis.billing=createLlmStreamBilling;')
    .runInContext(context,{timeout:1000});
  const ctx={get(){return null;},on(name,fn){if(!events.has(name))events.set(name,[]);events.get(name).push(fn);},effect(){}};
  const api=context.install(ctx,ledger);
  function scope({group=true,ack=true,status={complete:true},report=usage,rows=[usage]}={}){
    const options={sessionId:sid,provider:'deepseek-official',model:'fixture-model'},scope=api.createScope(options,clock);
    let groupId,streamId,appendUsage;
    if(group){groupId=scope.run(()=>api.begin('http://127.0.0.1:9000/bili/openai/example'));
      api.ack(groupId,ack);if(status)state.disk.set(path.join(root,'groups',groupId+'.status.json'),clone(status));
      const metadata=read(path.join(root,'groups',groupId+'.json'));streamId=metadata.streamId;
      const sourceId=`10000000-0000-4000-8000-${String(++state.uid).padStart(12,'0')}`;
      const journal={path:'/synthetic/calls/'+sourceId,key:key(sid),source:sourceId,rows:[]};
      appendUsage=u=>journal.rows.push({protocol:1,source:sourceId,seq:journal.rows.length+1,streamId,groupId,sessionId:sid,kind:'model',status:u?'complete':'error',complete:!!u,
        model:'fixture-model',usage:u,upstream:'https://api.deepseek.com',startedAtMs:clock,attempt:journal.rows.length+1});
      rows.forEach(appendUsage);state.calls.push(journal);
    }
    const iterator=context.billing({bridge:{createScope:()=>scope},account(u,model,session,at,provider){stats.native++;ledger.account(u,model,session,at,provider);}})
      (options,()=>({async *[Symbol.asyncIterator](){if(report)yield {type:'usage',usage:report};yield {type:'finish',reason:{kind:'stop'}};}}))[Symbol.asyncIterator]();
    return {scope,iterator,streamId,groupId,appendUsage,async finish(){if(report)assert.equal((await iterator.next()).value.type,'usage');assert.equal((await iterator.next()).value.type,'finish');return iterator.next();}};
  }
  return {state,stats,api,scope,ledger,events,streamPath,read,async drain(){await api.ingest();await turn();},
    release(){assert.ok(gates.length,'A synthetic scan must be waiting');gates.shift()();},tick(){return api.ingest();},
    allowWrites(){failWrite=false;},delayCallInventory(n){hiddenCallScans=n;},pendingGates:()=>gates.length,dispose:()=>api.dispose()};
}

test('cost-meter finish transformation rejects unknown program and version/file combinations',()=>{
  assert.throws(()=>patchCostMeterFinish('synthetic',{version:'other'}),/version/);
  assert.throws(()=>patchCostMeterFinish('synthetic',{version:'1.9.72',file:'lib/store.js'}),/file/);
  assert.throws(()=>patchCostMeterFinish('synthetic',{version:'1.9.72'}),/hash/);
});
test('exact cost-meter transform is idempotent and preserves a one-file reviewed interface',active,()=>{
  assert.equal(sha(original),COST_METER_FINISH_PATCH.before_sha256);
  assert.equal(reviewedBefore(patched),original);assert.equal(reviewedBefore(original),original);
  assert.equal(patchCostMeterFinish(patched,{version:'1.9.72'}).receipt.unchanged,true);
  assert.throws(()=>patchCostMeterFinish(patched+'\n',{version:'1.9.72'}),/hash/);
  const [entry]=costMeterFinishTransforms();assert.equal(entry.path,COST_METER_FINISH_PATCH.file);
  assert.equal(entry.transform(original,{version:'1.9.72'}),patched);
  assert.equal(createHash('sha256').update(patched).digest('hex'),COST_METER_FINISH_PATCH.after_sha256);
});
test('patched stream exhausts after durable receipt while unrelated global backfill is still blocked',active,async()=>{
  const h=harness({holdPoll:true});await turn();const s=h.scope();let ended=false;
  const finish=s.finish().then(v=>{ended=v.done;});await turn();assert.equal(ended,true);await finish;
  assert.equal(h.read(h.streamPath(s.streamId)).finished,true);assert.equal(h.stats.native,0);
  assert.equal(h.state.records.length,0);h.release();await turn();h.dispose();
});
test('original exact installed stream waits for unrelated scans and overlapping timer reruns',active,async()=>{
  const h=harness({source:original,holdPoll:true});await turn();const s=h.scope();let ended=false;
  const finish=s.finish().then(v=>{ended=v.done;});await turn();assert.equal(ended,false);
  const ticks=[];for(let i=0;i<3;i++){ticks.push(h.tick());h.release();await turn();assert.equal(ended,false);}
  h.release();await finish;await Promise.all(ticks);assert.equal(ended,true);h.dispose();
});
test('overlapping timer ingests join a pass instead of forcing endless reruns',active,async()=>{
  const h=harness({holdPoll:true});await turn();const a=h.tick(),b=h.tick();h.release();await a;await b;await turn();
  assert.equal(h.stats.polls,1);assert.equal(h.pendingGates(),0);h.dispose();
});
test('no-group host streams preserve native billing including legitimate input-only usage',active,async()=>{
  const h=harness();await h.drain();for(const report of [usage,{inputTokens:4,cacheReadTokens:0,cacheWriteTokens:0,outputTokens:0,reasoningTokens:0}]){
    assert.equal((await h.scope({group:false,report}).finish()).done,true);
  }
  await h.drain();assert.equal(h.stats.native,2);assert.equal(h.state.records.length,2);
  assert.deepEqual(h.state.records[1].tokens,{inputTokens:4,cacheReadTokens:0,cacheWriteTokens:0,outputTokens:0,reasoningTokens:0});
  assert.equal([...h.state.disk.values()].filter(value=>value.streamId).length,0);h.dispose();
});
test('proxy attempt usage settles once and survives repeated scans and process restart',active,async()=>{
  const h=harness();await h.drain();const s=h.scope();await s.finish();assert.equal(h.stats.native,0);
  await h.drain();await h.drain();assert.equal(h.state.records.length,1);assert.ok(h.state.records[0].meter);
  assert.deepEqual(h.state.records[0].tokens,{input:3,output:2,cacheRead:5,cacheWrite:0,reasoning:0});
  const state=h.state;h.dispose();const reopened=harness({state});await reopened.drain();await reopened.drain();
  assert.equal(state.records.length,1);reopened.dispose();
});
test('all paid proxy attempts retain their own token buckets instead of being collapsed to one host sample',active,async()=>{
  const h=harness();await h.drain();const s=h.scope({rows:[usage,{...usage,inputTokens:7},{...usage,outputTokens:11}]});
  await s.finish();await h.drain();await h.drain();assert.equal(h.stats.native,0);assert.equal(h.state.records.length,3);
  assert.deepEqual(h.state.records.map(r=>[r.tokens.input,r.tokens.output,r.tokens.cacheRead]),[[3,2,5],[7,2,5],[3,11,5]]);h.dispose();
});
test('compaction attempts keep separate model/provider charges alongside one host fallback sample',active,async()=>{
  const h=harness();await h.drain();const s=h.scope();const row=h.state.calls[0].rows[0];
  row.kind='compaction';row.model='summary-fixture';row.upstream='https://api.openai.com';
  await s.finish();await h.drain();await h.drain();assert.equal(h.state.records.length,2);
  assert.deepEqual(h.state.records.map(r=>[r.provider,r.model]).sort(),[['deepseek-official','fixture-model'],['openai','summary-fixture']]);h.dispose();
});
test('durable proxy journals without the live acknowledgement still settle once without duplicate native fallback',active,async()=>{
  const h=harness();await h.drain();const s=h.scope({ack:false});await s.finish();await h.drain();await h.drain();
  assert.equal(h.stats.native,0);assert.equal(h.state.records.length,1);assert.equal(h.read(h.streamPath(s.streamId)).covered,false);h.dispose();
});
test('a crash after durable finish but before backfill recovers exactly once from persisted stream and calls',active,async()=>{
  const h=harness({holdPoll:true});await turn();const s=h.scope();await s.finish();assert.equal(h.state.records.length,0);
  const state=h.state;h.dispose();h.release();await turn();const reopened=harness({state});await reopened.drain();await reopened.drain();
  assert.equal(state.records.length,1);assert.equal(state.records[0].provider,'deepseek-official');reopened.dispose();
});
test('failed proxy completion uses the host receipt once and never charges skipped proxy attempts',active,async()=>{
  const h=harness();await h.drain();const s=h.scope({status:{complete:true,failed:true}});await s.finish();
  const meta=h.read(h.streamPath(s.streamId));assert.equal(meta.policies[s.groupId],'fallback');assert.equal(meta.covered,false);
  await h.drain();await h.drain();assert.equal(h.stats.native,0);assert.equal(h.state.records.length,1);
  assert.match(h.state.records[0].meter.source,new RegExp('^'+s.streamId+':'));h.dispose();
});
test('partial and unknown attempt coverage remains unresolved instead of claiming full usage',active,async()=>{
  const h=harness();await h.drain();const s=h.scope({rows:[{...usage,inputTokens:17},null]});await s.finish();await h.drain();
  const meta=h.read(h.streamPath(s.streamId));assert.equal(meta.coverage.mode,'unresolved');
  assert.equal(h.api.status().unresolved,1);assert.equal(h.state.records.length,1);assert.equal(h.state.records[0].tokens.input,17);
  await h.drain();assert.equal(h.state.records.length,1);h.dispose();
});
test('missing completion without host usage retains partial policy and never fabricates a host charge',active,async()=>{
  const h=harness();await h.drain();const s=h.scope({status:null,report:null,rows:[null]});await s.finish();await h.drain();
  const meta=h.read(h.streamPath(s.streamId));assert.equal(meta.policies[s.groupId],'partial');assert.equal(meta.coverage.mode,'unresolved');
  assert.equal(h.state.records.length,0);h.dispose();
});
test('failure before atomic handoff keeps native fallback and never later double-imports proxy usage',active,async()=>{
  const h=harness({failFinishSave:true});await h.drain();const s=h.scope();await s.finish();assert.equal(h.stats.native,1);
  h.allowWrites();await h.drain();await h.drain();assert.equal(h.state.records.length,1);assert.equal(h.read(h.streamPath(s.streamId)).finished,false);h.dispose();
});
test('notification failure after atomic handoff does not invoke duplicate native fallback',active,async()=>{
  const h=harness({failNotify:true});await h.drain();const s=h.scope();await s.finish();await h.drain();
  assert.equal(h.stats.native,0);assert.equal(h.state.records.length,1);h.dispose();
});
test('atomic ledger rejection retains retry metadata and later settles exactly once',active,async()=>{
  const h=harness({failAccount:1});await h.drain();const s=h.scope();await s.finish();await h.drain();
  assert.equal(h.state.records.length,0);await h.drain();await h.drain();assert.equal(h.state.records.length,1);h.dispose();
});
test('delayed inventory discovery never bills a host fallback before the already-durable proxy journal',active,async()=>{
  const h=harness();await h.drain();const s=h.scope();await s.finish();h.delayCallInventory(2);
  await h.drain();assert.equal(h.read(h.streamPath(s.streamId)).coverage.mode,'proxy');assert.equal(h.state.records.length,0);
  await h.drain();assert.equal(h.state.records.length,0);await h.drain();await h.drain();
  assert.equal(h.state.records.length,1);assert.equal(h.stats.native,0);h.dispose();
});
test('late attempts after an incomplete proxy receipt retain the original host fallback policy without double billing',active,async()=>{
  const h=harness();await h.drain();const s=h.scope({status:null,rows:[]});await s.finish();await h.drain();
  assert.equal(h.state.records.length,1);assert.equal(h.read(h.streamPath(s.streamId)).policies[s.groupId],'fallback');
  s.appendUsage(usage);await h.drain();await h.drain();assert.equal(h.state.records.length,1);h.dispose();
});
test('legacy native-fallback stream receipts are not newly billed as host usage',active,async()=>{
  const h=harness();await h.drain();const s=h.scope();await s.finish();const meta=h.read(h.streamPath(s.streamId));
  meta.hostEligible=false;meta.covered=false;meta.policies[s.groupId]='fallback';h.state.disk.set(h.streamPath(s.streamId),meta);
  const state=h.state;h.dispose();const reopened=harness({state});await reopened.drain();await reopened.drain();
  assert.equal(state.records.length,0);reopened.dispose();
});
