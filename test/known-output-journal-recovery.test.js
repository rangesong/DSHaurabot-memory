import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import childProcess from 'node:child_process';
import {createHash} from 'node:crypto';
import {constants,zstdCompressSync} from 'node:zlib';
import {pathToFileURL} from 'node:url';
import {extractRuntime} from './helpers/extract-host-runtime.js';
import {testRuntimeRoot} from '../scripts/lib/test-workspace.js';
import {knownOutputEventSha256} from '../adapters/aurabot/module/lib/known-output-notice.js';
import {buildRecoveryJournal,decodeRecoveryJournal,normalizeKnownOutputSnapshot,stageKnownOutputJournal,applyStagedKnownOutputJournal,checkedLocalPath} from '../scripts/repair-known-output-journal.js';
const asar='D:/DeepSeek Harness/resources/app.asar',sha=bytes=>createHash('sha256').update(bytes).digest('hex');let sdk;
async function fixture(t){
  if(!fs.existsSync(asar)){t.skip('Installed current SDK unavailable');return null;}
  const scratch=fs.mkdtempSync(path.join(testRuntimeRoot(null),'known-output-recovery-'));
  if(!sdk){const runtime=extractRuntime(asar,scratch,['@deepseek-ai/dsh-session-format-catalog','@deepseek-ai/dsh-session-format-v3-to-v4']),get=name=>import(pathToFileURL(path.join(runtime,'node_modules/@deepseek-ai',name,'lib/index.js')).href),[catalog,v4,session]=await Promise.all([get('dsh-session-format-catalog'),get('dsh-session-format-v3-to-v4'),get('dsh-session')]);sdk={catalog:catalog.sessionFormatCatalog,relationships:v4.assertReleasedV4Relationships,types:session.KNOWN_SESSION_EVENT_TYPES};}
  const header={version:4,id:'synthetic-recovery-session',cwd:scratch,createdAt:1,isSeeded:false,delegationDepth:0},row=(type,data,seq)=>({type,data,seq,time:seq+1});
  const prefix=[row('turn/start',{turn:1},0),row('step/start',{turn:1,step:1},1),{...row('user/message',{id:'synthetic-user',role:'user',source:{kind:'runtime-context',form:'notice',summary:'synthetic'},content:[{type:'text',text:'合成原始内容逐字保留🐟。'}]},2),surfaceOp:'append'},row('step/end',{turn:1,step:1},3),row('turn/end',{turn:1,reason:{kind:'completed'}},4)];
  const notice={...row('developer/message',{message:{id:'known-output-notice:'+'a'.repeat(64),role:'developer',source:{kind:'thinkstar-known-output-notice',sourceEventSeq:2},content:[{type:'text',text:'合成纠正证据，仅修记录包装。'}]}},5),surfaceOp:'append',sourceEventSeqs:[2]},events=[...prefix,notice],snapshot={schema:1,purpose:'complete-owner-session-before-notice-recovery',sessionId:header.id,seq:events.length,header,cwd:scratch,inheritedEventCount:0,events};
  const physical=sdk.catalog.encodeCurrentHeader(header,0),options={params:{[constants.ZSTD_c_checksumFlag]:1}},source=Buffer.concat([zstdCompressSync(Buffer.from(JSON.stringify(physical)+'\n'),options),zstdCompressSync(Buffer.from(prefix.map(event=>JSON.stringify(sdk.catalog.encodeCurrentEvent(event))+'\n').join('')),options)]),proof={seq:5,messageId:notice.data.message.id,sha256:knownOutputEventSha256(notice),sessionId:header.id,cwd:scratch};
  return {scratch,header,prefix,notice,snapshot,source,proof};
}
test('official current codec and complete relationships reject the bad raw notice and accept only its exact normalized copy',async t=>{
  const f=await fixture(t);if(!f)return;assert.throws(()=>sdk.catalog.encodeCurrentEvent(f.notice),/developer\/message turn/);
  const before=JSON.stringify(f.snapshot),result=buildRecoveryJournal(f.snapshot,f.source,f.proof,sdk),decoded=decodeRecoveryJournal(result.bytes,sdk).artifact;
  assert.equal(JSON.stringify(f.snapshot),before);assert.deepEqual(decoded.header,f.header);assert.deepEqual(decoded.events.slice(0,5),f.prefix);assert.equal(decoded.events[5].type,'user/message');assert.equal(decoded.events[5].data.role,'user');assert.deepEqual(decoded.events[5].data.content,f.notice.data.message.content);assert.deepEqual(decoded.events[5].sourceEventSeqs,[2]);assert.equal(decoded.events[5].seq,5);assert.equal(decoded.events[5].time,6);assert.ok(result.metadata.fullV4CodecAndRelationships);assert.ok(result.metadata.independentHeaderFrameVerified);
});
test('wrong source, extra wrapper fields, changed durable prefix or another bad event fail closed',async t=>{
  const f=await fixture(t);if(!f)return;
  assert.throws(()=>normalizeKnownOutputSnapshot(f.snapshot,{...f.proof,sha256:'f'.repeat(64)}),/did not match/);
  const other=structuredClone(f.snapshot);other.events[5].data.extra='cannot discard';assert.throws(()=>normalizeKnownOutputSnapshot(other,{...f.proof,sha256:knownOutputEventSha256(other.events[5])}),/additional developer data/);
  const changed=structuredClone(f.snapshot);changed.events[2].data.content[0].text+='changed';assert.throws(()=>buildRecoveryJournal(changed,f.source,f.proof,sdk),/Stored prefix differs/);
  const extra=structuredClone(f.snapshot);extra.events.push({...f.notice,seq:6,time:7});extra.seq++;assert.throws(()=>buildRecoveryJournal(extra,f.source,f.proof,sdk),/developer\/message turn/);
});
test('preview stages privately without touching canonical; apply process guard and stale hashes refuse, then exact synthetic atomic apply retains original backup',async t=>{
  const f=await fixture(t);if(!f)return;const input=path.join(f.scratch,'snapshot.private.json'),journal=path.join(f.scratch,'session.v4.jsonl.zstd'),directory=path.join(f.scratch,'stage');fs.writeFileSync(input,JSON.stringify(f.snapshot));fs.writeFileSync(journal,f.source);
  const staged=await stageKnownOutputJournal({input,expectedInputSha256:sha(fs.readFileSync(input)),journal,expectedJournalSha256:sha(f.source),directory,asar,expectedAsarSha256:sha(fs.readFileSync(asar)),proof:f.proof});assert.deepEqual(fs.readFileSync(journal),f.source);
  const originalCall=childProcess.execFileSync;let checks=0;t.mock.method(childProcess,'execFileSync',(file,args,options)=>{assert.equal(file,'powershell.exe');assert.ok(args.includes('-NonInteractive'));assert.equal(options.windowsHide,true);checks++;return JSON.stringify([{ProcessId:123,Name:'DeepSeek Harness.exe'}]);});
  await assert.rejects(applyStagedKnownOutputJournal({receiptFile:staged.receiptFile,expectedReceiptSha256:staged.receiptSha256}),/still running/);assert.deepEqual(fs.readFileSync(journal),f.source);
  childProcess.execFileSync=()=>{checks++;return '[]';};fs.appendFileSync(journal,'changed');await assert.rejects(applyStagedKnownOutputJournal({receiptFile:staged.receiptFile,expectedReceiptSha256:staged.receiptSha256}),/compare-and-swap/);fs.writeFileSync(journal,f.source);
  const applied=await applyStagedKnownOutputJournal({receiptFile:staged.receiptFile,expectedReceiptSha256:staged.receiptSha256});assert.ok(checks>=4);assert.deepEqual(fs.readFileSync(applied.originalBackup),f.source);assert.equal(decodeRecoveryJournal(fs.readFileSync(journal),sdk).artifact.events[5].type,'user/message');assert.ok(applied.allOtherEventsUnchanged);childProcess.execFileSync=originalCall;
});
test('redirected and hard-linked target files are rejected',async t=>{
  const f=await fixture(t);if(!f)return;const file=path.join(f.scratch,'original'),linked=path.join(f.scratch,'linked');fs.writeFileSync(file,'synthetic');fs.linkSync(file,linked);assert.throws(()=>checkedLocalPath(linked),/Hard-linked/);
});
