import fs from 'node:fs';
import path from 'node:path';
import childProcess from 'node:child_process';
import {createHash,randomUUID} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {constants,zstdCompressSync,zstdDecompressSync} from 'node:zlib';
import {extractRuntime} from '../test/helpers/extract-host-runtime.js';
import {createTestWorkspace,cleanupTestWorkspace} from './lib/test-workspace.js';

const KIND='thinkstar-known-output-journal-recovery/v1',PURPOSE='complete-owner-session-before-notice-recovery';
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const stable=(_key,value)=>value&&typeof value==='object'&&!Array.isArray(value)?Object.fromEntries(Object.keys(value).sort().map(key=>[key,value[key]])):value;
const eventSha=value=>sha(JSON.stringify(value,stable));
const requireThat=(condition,message)=>{if(!condition)throw Error(message);};
const digest=value=>/^[a-f0-9]{64}$/.test(value??'');
const equal=(a,b,label)=>requireThat(isDeepStrictEqual(a,b),label);

export function checkedLocalPath(value,{missing=false}={}){
  requireThat(typeof value==='string'&&path.isAbsolute(value)&&!value.startsWith('\\\\')&&!value.startsWith('\\?\\')&&!value.slice(3).includes(':'),'Expected an absolute local path without device names or streams');
  const resolved=path.resolve(value),root=path.parse(resolved).root;
  for(let current=resolved;;current=path.dirname(current)){
    if(fs.existsSync(current)){
      const stat=fs.lstatSync(current);requireThat(!stat.isSymbolicLink(),'Path contains a symbolic link or reparse redirect');
      requireThat(fs.realpathSync.native(current).toLowerCase()===current.toLowerCase(),'Path resolves through a directory redirect');
      if(current===resolved&&stat.isFile())requireThat(stat.nlink===1,'Hard-linked files are not recovery targets');
    }else requireThat(missing,'Recovery path is absent');
    if(current===root)break;
  }
  return resolved;
}
function readChecked(file,expected){
  checkedLocalPath(file);const bytes=fs.readFileSync(file);requireThat(digest(expected)&&sha(bytes)===expected,'File SHA-256 compare-and-swap failed: '+path.basename(file));return bytes;
}
function writePrivate(file,bytes){
  checkedLocalPath(file,{missing:true});const fd=fs.openSync(file,'wx',0o600);try{fs.writeFileSync(fd,bytes);fs.fsyncSync(fd);}finally{fs.closeSync(fd);}requireThat(sha(fs.readFileSync(file))===sha(bytes),'Private recovery write verification failed');
}
async function loadSdk(asar,expected){
  readChecked(asar,expected);const root=fileURLToPath(new URL('../',import.meta.url)),workspace=createTestWorkspace(root,{label:'known-output-codec'});let released=false;
  const release=()=>{if(released)return;released=true;const cleanup=cleanupTestWorkspace(root,workspace.folder);fs.writeFileSync(path.join(workspace.report,'summary.json'),JSON.stringify({schema:1,id:workspace.marker.id,label:'known-output-codec',publicProgramOnly:true,privatePayloadWrittenToScratch:false,status:'released',cleanup},null,2)+'\n');};
  try{
    const runtime=extractRuntime(asar,workspace.scratch,['@deepseek-ai/dsh-session-format-catalog','@deepseek-ai/dsh-session-format-v3-to-v4']);
    const get=name=>import(pathToFileURL(path.join(runtime,'node_modules/@deepseek-ai',name,'lib/index.js')).href);
    const [catalog,v4,session]=await Promise.all([get('dsh-session-format-catalog'),get('dsh-session-format-v3-to-v4'),get('dsh-session')]);
    return {catalog:catalog.sessionFormatCatalog,relationships:v4.assertReleasedV4Relationships,types:session.KNOWN_SESSION_EVENT_TYPES,release};
  }catch(error){release();throw error;}
}
export function decodeRecoveryJournal(bytes,sdk){
  const plain=zstdDecompressSync(bytes,{maxOutputLength:512*1024*1024}),text=plain.toString('utf8');requireThat(text.endsWith('\n'),'Canonical JSONL has an incomplete tail');
  const lines=text.slice(0,-1).split('\n');requireThat(lines.length>0,'Empty canonical journal');const physicalHeader=JSON.parse(lines.shift());
  requireThat(physicalHeader.type==='session'&&physicalHeader.version===4,'Only current canonical V4 Zstandard journals are supported');
  const restore=sdk.catalog.createRestore(physicalHeader,{recovery:'strict',validation:'current'});for(const line of lines){requireThat(line.length>0,'Empty physical event row');restore.decodeRow(JSON.parse(line));}
  const artifact=restore.finish();sdk.relationships(artifact,sdk.types);return {artifact,physicalHeader,headerLine:JSON.stringify(physicalHeader)+'\n'};
}
export function normalizeKnownOutputSnapshot(snapshot,proof){
  requireThat(snapshot?.schema===1&&snapshot.purpose===PURPOSE&&Array.isArray(snapshot.events),'A complete private in-memory recovery backup is required');
  requireThat(snapshot.sessionId===proof.sessionId&&snapshot.header?.id===proof.sessionId&&snapshot.header.version===4&&snapshot.header.cwd===proof.cwd&&snapshot.cwd===proof.cwd,'Session identity or cwd does not match the recovery proof');
  requireThat(snapshot.seq===snapshot.events.length&&Number.isSafeInteger(snapshot.seq),'Recovery snapshot is incomplete');
  const inherited=snapshot.inheritedEventCount??(snapshot.header.isSeeded?undefined:0);requireThat(Number.isSafeInteger(inherited)&&inherited>=0&&inherited<=snapshot.seq,'Exact inherited event count is required');
  const original=snapshot.events[proof.seq];requireThat(original?.seq===proof.seq&&original.type==='developer/message'&&original.surfaceOp==='append'&&eventSha(original)===proof.sha256,'Exact malformed source event did not match');
  const message=original.data?.message;requireThat(message?.id===proof.messageId&&/^known-output-notice:[a-f0-9]{64}$/.test(message.id)&&message.role==='developer'&&message.source?.kind==='thinkstar-known-output-notice','Only the precisely identified module-owned notice is eligible');
  equal(Object.keys(original.data),['message'],'Refuse to discard any additional developer data');
  requireThat(Array.isArray(message.content)&&message.content.length===1&&message.content[0].type==='text','Unexpected notice content');
  const events=snapshot.events.slice(),replacement={...original,type:'user/message',data:{...message,role:'user'}};events[proof.seq]=replacement;
  equal(replacement.data.id,message.id,'Notice identity changed');equal(replacement.data.source,message.source,'Notice source changed');equal(replacement.data.content,message.content,'Notice content changed');
  equal({...replacement,type:original.type,data:original.data},original,'Only the event type and direct message envelope may change');
  return {header:snapshot.header,inheritedEventCount:inherited,events};
}
export function buildRecoveryJournal(snapshot,sourceBytes,proof,sdk){
  const source=decodeRecoveryJournal(sourceBytes,sdk),artifact=normalizeKnownOutputSnapshot(snapshot,proof);
  equal(source.artifact.header,artifact.header,'Original canonical header differs from the memory backup');equal(source.artifact.inheritedEventCount,artifact.inheritedEventCount,'Inherited prefix changed');
  requireThat(source.artifact.events.length<=snapshot.events.length,'Canonical journal is newer than the private memory backup');
  source.artifact.events.forEach((event,i)=>equal(event,snapshot.events[i],'Stored prefix differs at event '+i));
  // Both current framing admission and complete lifecycle relationships are mandatory.
  sdk.catalog.encodeCurrentHeader(artifact.header,artifact.inheritedEventCount);sdk.relationships(artifact,sdk.types);
  const rows=artifact.events.map(event=>JSON.stringify(sdk.catalog.encodeCurrentEvent(event))+'\n').join('');
  const options={params:{[constants.ZSTD_c_checksumFlag]:1}},header=Buffer.from(source.headerLine),body=Buffer.from(rows);
  // The host requires one independent header-only frame, followed by event frames.
  const headerFrame=zstdCompressSync(header,options),eventFrame=body.length?zstdCompressSync(body,options):Buffer.alloc(0),bytes=Buffer.concat([headerFrame,eventFrame]);
  const decoded=decodeRecoveryJournal(bytes,sdk);equal(decoded.physicalHeader,source.physicalHeader,'Physical canonical header changed');equal(decoded.artifact.header,artifact.header,'Decoded logical header changed');equal(decoded.artifact.inheritedEventCount,artifact.inheritedEventCount,'Decoded inherited prefix changed');
  requireThat(decoded.artifact.events.length===snapshot.events.length,'Recovered event count changed');
  decoded.artifact.events.forEach((event,i)=>equal(event,artifact.events[i],'Zstandard round trip differs at event '+i));
  return {bytes,artifact,metadata:{events:artifact.events.length,storedPrefixEvents:source.artifact.events.length,repairedSeq:proof.seq,beforeEventSha256:proof.sha256,afterEventSha256:eventSha(artifact.events[proof.seq]),headerSha256:eventSha(artifact.header),headerFrameBytes:headerFrame.length,independentHeaderFrameVerified:equal(zstdDecompressSync(headerFrame),header,'Header frame is not independent')===undefined,fullV4CodecAndRelationships:true,allOtherEventsUnchanged:true}};
}
export async function stageKnownOutputJournal({input,expectedInputSha256,journal,expectedJournalSha256,directory,asar,expectedAsarSha256,proof}){
  input=checkedLocalPath(input);journal=checkedLocalPath(journal);asar=checkedLocalPath(asar);directory=checkedLocalPath(directory,{missing:true});
  requireThat(path.basename(journal)==='session.v4.jsonl.zstd','Target must be the canonical V4 Zstandard filename');requireThat(!fs.existsSync(directory),'Use a fresh private recovery output directory');fs.mkdirSync(directory,{recursive:true,mode:0o700});checkedLocalPath(directory);
  const inputBytes=readChecked(input,expectedInputSha256),sourceBytes=readChecked(journal,expectedJournalSha256),snapshot=JSON.parse(inputBytes),sdk=await loadSdk(asar,expectedAsarSha256);
  try{
  const result=buildRecoveryJournal(snapshot,sourceBytes,proof,sdk);
  // Refuse a source that advanced while the supported codec was running.
  readChecked(journal,expectedJournalSha256);readChecked(input,expectedInputSha256);
  const staged=path.join(directory,'staged-session.v4.jsonl.zstd');writePrivate(staged,result.bytes);
  const receipt={schema:1,kind:KIND,createdAt:new Date().toISOString(),input,expectedInputSha256,journal,expectedJournalSha256,asar,expectedAsarSha256,staged,stagedSha256:sha(result.bytes),proof,...result.metadata,previewOnly:true,privatePayload:true};
  const receiptFile=path.join(directory,'receipt.private.json'),receiptBytes=Buffer.from(JSON.stringify(receipt,null,2)+'\n');writePrivate(receiptFile,receiptBytes);
  return {receiptFile,receiptSha256:sha(receiptBytes),events:result.metadata.events,repairedSeq:proof.seq,previewOnly:true};
  }finally{sdk.release();}
}
function assertDshStopped(){
  requireThat(process.platform==='win32','Offline apply requires the Windows DSH process guard');
  const command="$ErrorActionPreference='Stop'; @(Get-CimInstance Win32_Process | Where-Object { $exe=([string]$_.ExecutablePath).Replace([char]92,[char]47); $cmd=([string]$_.CommandLine).Replace([char]92,[char]47); $_.Name -eq 'DeepSeek Harness.exe' -or ($_.Name -eq 'electron.exe' -and $exe.StartsWith('D:/DSH/electron/',[StringComparison]::OrdinalIgnoreCase)) -or ((@('node.exe','nodejs.exe') -contains $_.Name) -and $cmd -match 'D:/DSH/(profiles|dsh-runtimes)/') } | Select-Object ProcessId,Name) | ConvertTo-Json -Compress";
  const output=childProcess.execFileSync('powershell.exe',['-NoLogo','-NoProfile','-NonInteractive','-Command',command],{encoding:'utf8',windowsHide:true});
  const found=output.trim()?JSON.parse(output):[];requireThat((Array.isArray(found)?found:[found]).length===0,'DSH processes are still running; no journal writes are allowed');
}
export async function applyStagedKnownOutputJournal({receiptFile,expectedReceiptSha256}){
  receiptFile=checkedLocalPath(receiptFile);const receipt=JSON.parse(readChecked(receiptFile,expectedReceiptSha256));requireThat(receipt.schema===1&&receipt.kind===KIND&&receipt.previewOnly===true,'Unrecognized private recovery receipt');
  assertDshStopped();const directory=checkedLocalPath(path.dirname(receiptFile)),journal=checkedLocalPath(receipt.journal);requireThat(path.basename(journal)==='session.v4.jsonl.zstd','Refuse a noncanonical journal target');
  const staged=checkedLocalPath(receipt.staged);requireThat(path.dirname(staged)===directory,'Staged payload left its private recovery directory');
  const original=readChecked(journal,receipt.expectedJournalSha256),input=JSON.parse(readChecked(receipt.input,receipt.expectedInputSha256)),stageBytes=readChecked(staged,receipt.stagedSha256),sdk=await loadSdk(receipt.asar,receipt.expectedAsarSha256);
  try{
  const verified=buildRecoveryJournal(input,original,receipt.proof,sdk);equal(decodeRecoveryJournal(stageBytes,sdk).artifact,verified.artifact,'Staged payload no longer matches the exact verified repair');
  const backup=path.join(directory,'original-canonical-'+receipt.expectedJournalSha256+'.zstd');if(fs.existsSync(backup))readChecked(backup,receipt.expectedJournalSha256);else writePrivate(backup,original);
  const temporary=path.join(path.dirname(journal),'.thinkstar-known-output-'+randomUUID()+'.tmp');writePrivate(temporary,stageBytes);
  // Original and all source identities are checked again directly before replacement.
  assertDshStopped();checkedLocalPath(journal);checkedLocalPath(temporary);readChecked(journal,receipt.expectedJournalSha256);readChecked(receipt.input,receipt.expectedInputSha256);readChecked(staged,receipt.stagedSha256);readChecked(receiptFile,expectedReceiptSha256);
  fs.renameSync(temporary,journal);readChecked(journal,receipt.stagedSha256);equal(decodeRecoveryJournal(fs.readFileSync(journal),sdk).artifact,verified.artifact,'Installed journal failed its full codec readback');
  const result={schema:1,kind:KIND,appliedAt:new Date().toISOString(),journal,beforeSha256:receipt.expectedJournalSha256,afterSha256:receipt.stagedSha256,originalBackup:backup,events:verified.metadata.events,repairedSeq:receipt.proof.seq,fullV4CodecAndRelationships:true,allOtherEventsUnchanged:true,privatePayload:true};
  writePrivate(path.join(directory,'apply-receipt-'+randomUUID()+'.private.json'),JSON.stringify(result,null,2)+'\n');return result;
  }finally{sdk.release();}
}
async function main(){
  const args=process.argv.slice(2),get=name=>{const i=args.indexOf('--'+name);return i<0?undefined:args[i+1];};
  if(args.includes('--help')){console.log('Preview: --input <private full snapshot> --input-sha256 <sha256> --journal <session.v4.jsonl.zstd> --journal-sha256 <sha256> --output-dir <new private directory> --asar <current app.asar> --asar-sha256 <sha256> --session-id <exact id> --cwd <exact cwd> --seq <bad notice seq> --message-id <exact known-output-notice id> --event-sha256 <full stable event digest>. Apply only after DSH has stopped: --apply --receipt <private receipt> --receipt-sha256 <sha256>. Never restarts, sends, changes routes, or deletes history.');return;}
  const result=args.includes('--apply')?await applyStagedKnownOutputJournal({receiptFile:get('receipt'),expectedReceiptSha256:get('receipt-sha256')}):await stageKnownOutputJournal({input:get('input'),expectedInputSha256:get('input-sha256'),journal:get('journal'),expectedJournalSha256:get('journal-sha256'),directory:get('output-dir'),asar:get('asar'),expectedAsarSha256:get('asar-sha256'),proof:{sessionId:get('session-id'),cwd:get('cwd'),seq:Number(get('seq')),messageId:get('message-id'),sha256:get('event-sha256')}});
  console.log(JSON.stringify(result,null,2));
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url))main().catch(error=>{console.error(error.message);process.exitCode=1;});
