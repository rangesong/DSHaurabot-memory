import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {inspect} from 'node:util';
import {FishBridge} from '../extensions/aurabot/fish-world/bridge.mjs';
import {writeRuntimeJsonSync} from '../extensions/aurabot/fish-world/persistence.mjs';
import {testRuntimeRoot,writeTestResult} from '../scripts/lib/test-workspace.js';

const secret='fw_SYNTHETIC_PRIVATE_ERROR_PAYLOAD';
const fail=(code,syscall='rename')=>Object.assign(new Error(secret),{code,syscall});
function fixture(t,{io=fs,platform='win32',wait=()=>{}}={}){
  const folder=fs.mkdtempSync(path.join(testRuntimeRoot(null),'fish-save-')),file=path.join(folder,'runtime.json');
  let changes=0;
  const bridge=new FishBridge({file,credential:()=>'',fetcher:()=>{throw Error('No network in synthetic persistence tests');},
    persist:(target,value)=>writeRuntimeJsonSync(target,value,{io,platform,wait}),changed:()=>changes++});
  t.after(()=>bridge.dispose());return {bridge,folder,file,get changes(){return changes;}};
}
const drafts=f=>fs.readdirSync(f.folder).filter(name=>name.startsWith('runtime.json.')&&name.endsWith('.tmp'));

test('known Windows rename interference retries only replacement of one exclusively created complete draft',t=>{
  for(const code of ['EACCES','EBUSY','EPERM']){
    let opens=0,writes=0,attempts=0,serializations=0;const delays=[],opened=[];
    const f=fixture(t),old='{"marker":"old"}\n';fs.writeFileSync(f.file,old);
    const legacy=f.file+'.tmp';fs.writeFileSync(legacy,'LEGACY-SYNTHETIC-DRAFT');
    const io={...fs,openSync(file,flags,mode){opens++;opened.push(file);assert.equal(flags,'wx');assert.equal(mode,0o600);return fs.openSync(file,flags,mode);},
      writeFileSync(...args){writes++;return fs.writeFileSync(...args);},renameSync(from,to){attempts++;assert.equal(fs.readFileSync(to,'utf8'),old);assert.equal(JSON.parse(fs.readFileSync(from)).marker,'new');if(attempts<=3)throw fail(code);return fs.renameSync(from,to);},unlinkSync(){assert.fail('Canonical or draft deletion is forbidden');}};
    writeRuntimeJsonSync(f.file,{toJSON(){serializations++;return {marker:'new',payload:'合成保存'};}},{io,platform:'win32',wait:ms=>delays.push(ms)});
    assert.deepEqual(JSON.parse(fs.readFileSync(f.file)),{marker:'new',payload:'合成保存'});assert.equal(serializations,1);assert.equal(opens,1);assert.equal(writes,1);assert.equal(attempts,4);assert.deepEqual(delays,[20,40,80]);
    assert.notEqual(opened[0],legacy);assert.equal(fs.readFileSync(legacy,'utf8'),'LEGACY-SYNTHETIC-DRAFT');assert.deepEqual(drafts(f),['runtime.json.tmp']);
  }
});

test('exhausted transient rename failures retain the new draft and old canonical without leaking the original message',t=>{
  const f=fixture(t),old='{"marker":"committed"}\n';fs.writeFileSync(f.file,old);let attempts=0;const delays=[];
  const io={...fs,renameSync(){attempts++;throw fail('EPERM');},unlinkSync(){assert.fail('Failure must retain state drafts');}};
  let error;try{writeRuntimeJsonSync(f.file,{marker:'uncommitted'},{io,platform:'win32',wait:ms=>delays.push(ms)});}catch(e){error=e;}
  assert.ok(error);assert.equal(error.stage,'rename');assert.equal(error.code,'EPERM');assert.equal(error.attempts,5);assert.equal(error.tempRetained,true);assert.equal(error.cause.code,'EPERM');assert.equal(error.cause.syscall,'rename');
  assert.equal(attempts,5);assert.deepEqual(delays,[20,40,80,100]);assert.equal(delays.reduce((a,b)=>a+b,0),240);assert.equal(fs.readFileSync(f.file,'utf8'),old);
  const retained=drafts(f);assert.equal(retained.length,1);assert.equal(JSON.parse(fs.readFileSync(path.join(f.folder,retained[0]))).marker,'uncommitted');assert.ok(!inspect(error).includes(secret));
});

test('unknown errors and non-Windows failures are never retried',t=>{
  for(const [code,platform]of [['EIO','win32'],['EBUSY','linux'],['ENOENT','win32']]){
    const f=fixture(t),old='{"marker":"old"}\n';fs.writeFileSync(f.file,old);let attempts=0;
    const io={...fs,renameSync(){attempts++;throw fail(code);}};
    assert.throws(()=>writeRuntimeJsonSync(f.file,{marker:'draft'},{io,platform,wait(){assert.fail('No retry for this error');}}),error=>error.stage==='rename'&&error.code===code&&error.attempts===1&&error.tempRetained===true);
    assert.equal(attempts,1);assert.equal(fs.readFileSync(f.file,'utf8'),old);assert.equal(drafts(f).length,1);
  }
});

test('serialization fails before any filesystem write and its cause contains no private payload',t=>{
  const f=fixture(t),old='{"marker":"old"}\n';fs.writeFileSync(f.file,old);let writes=0;
  const io={...fs,mkdirSync(){writes++;assert.fail('Serialization must precede filesystem work');}};
  const value={toJSON(){throw new TypeError(secret);}};
  assert.throws(()=>writeRuntimeJsonSync(f.file,value,{io}),error=>{
    assert.equal(error.stage,'serialize');assert.equal(error.code,'UNKNOWN');assert.equal(error.attempts,0);assert.equal(error.tempRetained,false);assert.equal(error.cause.name,'TypeError');assert.ok(!inspect(error).includes(secret));return true;
  });
  assert.equal(writes,0);assert.equal(fs.readFileSync(f.file,'utf8'),old);assert.deepEqual(drafts(f),[]);
});

test('exclusive-create collision never changes or removes an unowned temporary',t=>{
  const f=fixture(t),collision=f.file+'.fixed-test-nonce.tmp';fs.writeFileSync(f.file,'{"old":true}\n');fs.writeFileSync(collision,'OTHER-SYNTHETIC-WRITER');
  assert.throws(()=>writeRuntimeJsonSync(f.file,{old:false},{nonce:()=> 'fixed-test-nonce'}),error=>error.stage==='open'&&error.code==='EEXIST'&&error.tempRetained===false);
  assert.equal(fs.readFileSync(collision,'utf8'),'OTHER-SYNTHETIC-WRITER');assert.equal(JSON.parse(fs.readFileSync(f.file)).old,true);
});

test('partial write failure closes its descriptor and retains the partial draft without replacing canonical',t=>{
  const f=fixture(t);fs.writeFileSync(f.file,'{"old":true}\n');let closes=0;
  const io={...fs,writeFileSync(fd){fs.writeFileSync(fd,'PARTIAL-SYNTHETIC-DRAFT');throw fail('ENOSPC','write');},closeSync(fd){closes++;return fs.closeSync(fd);},renameSync(){assert.fail('Failed write cannot commit');}};
  assert.throws(()=>writeRuntimeJsonSync(f.file,{old:false},{io}),error=>error.stage==='write'&&error.code==='ENOSPC'&&error.attempts===0&&error.tempRetained===true);
  assert.equal(closes,1);assert.equal(JSON.parse(fs.readFileSync(f.file)).old,true);const retained=drafts(f);assert.equal(retained.length,1);assert.equal(fs.readFileSync(path.join(f.folder,retained[0]),'utf8'),'PARTIAL-SYNTHETIC-DRAFT');
});

test('real bridge transaction waits for transient rename success and invokes its callback exactly once',t=>{
  let shouldFail=false,attempts=0;const io={...fs,renameSync(from,to){if(shouldFail&&++attempts===1)throw fail('EBUSY');return fs.renameSync(from,to);}};
  const f=fixture(t,{io});f.bridge.save();const changedBefore=f.changes,life=f.bridge.data.life;shouldFail=true;let calls=0;
  assert.equal(f.bridge.change(data=>{calls++;data.life.blocked='confirmed-synthetic-change';return 17;}),17);
  assert.equal(calls,1);assert.equal(attempts,2);assert.equal(f.changes,changedBefore+1);assert.equal(f.bridge.data.life,life);assert.equal(f.bridge.fatal,'');assert.equal(f.bridge.saveError,null);assert.equal(JSON.parse(fs.readFileSync(f.file)).life.blocked,'confirmed-synthetic-change');
});

test('hard bridge failure keeps canonical and whole-state rollback, retains evidence and blocks subsequent writes',t=>{
  let shouldFail=false,attempts=0;const io={...fs,renameSync(from,to){if(shouldFail){attempts++;throw fail('EIO');}return fs.renameSync(from,to);}};
  const f=fixture(t,{io});f.bridge.save();const before=structuredClone(f.bridge.data),disk=fs.readFileSync(f.file),changed=f.changes;shouldFail=true;
  assert.throws(()=>f.bridge.change(data=>{data.life.blocked='uncommitted-synthetic';}),error=>{assert.match(error.message,/无法持久保存/);assert.equal(error.cause.code,'EIO');assert.ok(!inspect(error).includes(secret));return true;});
  assert.deepEqual(f.bridge.data,before);assert.deepEqual(fs.readFileSync(f.file),disk);assert.equal(f.changes,changed);assert.deepEqual(f.bridge.saveError,{stage:'rename',code:'EIO',attempts:1,tempRetained:true});
  assert.deepEqual(f.bridge.snapshot({includeLife:false}).saveError,f.bridge.saveError);assert.equal(drafts(f).length,1);assert.throws(()=>f.bridge.save(),/无法持久保存/);assert.equal(attempts,1);
});

test('hard scoped transaction failure restores selected identities and every untouched live history reference',t=>{
  let shouldFail=false;const io={...fs,renameSync(from,to){if(shouldFail)throw fail('EIO');return fs.renameSync(from,to);}};
  const f=fixture(t,{io});f.bridge.data.life.admission={reason:'committed'};f.bridge.save();const life=f.bridge.data.life,journal=life.journal,admission=life.admission,disk=fs.readFileSync(f.file);shouldFail=true;
  assert.throws(()=>f.bridge.changeLife(['admission'],draft=>{draft.admission={reason:'uncommitted'};}),/无法持久保存/);
  assert.equal(f.bridge.data.life,life);assert.equal(life.journal,journal);assert.equal(life.admission,admission);assert.deepEqual(fs.readFileSync(f.file),disk);assert.equal(drafts(f).length,1);
});

test('save preconditions keep inactive and migration-gated bridges from writing',t=>{
  let saves=0;const f=fixture(t);f.bridge.persist=()=>saves++;f.bridge.migrationRequired=true;
  assert.throws(()=>f.bridge.save(),/显式迁移/);assert.equal(saves,0);f.bridge.migrationRequired=false;f.bridge.dispose();f.bridge.save();assert.equal(saves,0);
});

test('persistence proof metadata excludes live data and real network activity',()=>{
  writeTestResult({synthetic:true,realHistoryRead:false,modelCalls:0,qqSends:0,worldMutations:0,renameRetryWaitLimitMs:240,failedDrafts:'retained in managed synthetic scratch until automatic cleanup',canonicalDeletion:false});
});
