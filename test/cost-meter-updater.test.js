import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import {COST_METER_PUBLIC_PROGRAM,costMeterSnapshot,updateCostMeter} from '../scripts/lib/cost-meter-updater.js';
import {COST_METER_FINISH_PATCH,patchCostMeterFinish} from '../scripts/lib/cost-meter-finish-patch.js';
import {stoppedHostValidator} from '../scripts/lib/stopped-host-validator.js';
import {readZipEntries} from '../scripts/lib/zip.js';

const scratch=process.env.THINKSTAR_TEST_TMP;
const project=fileURLToPath(new URL('../',import.meta.url));
const source=process.env.COST_METER_SOURCE||'D:/DSH/profiles/desktop/node_modules/dsh-cost-meter';
const available=fs.existsSync(path.join(source,COST_METER_FINISH_PATCH.file)),active={skip:!available};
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
function fixture(label){
 const root=path.join(scratch,'cost-updater-'+label),folder=path.join(root,'meter');
 fs.mkdirSync(path.join(root,'release'),{recursive:true});fs.mkdirSync(folder);
 fs.writeFileSync(path.join(root,'release/backup-policy.json'),JSON.stringify({repository:'example/project',include_private_data:false,verify_public_download:true,verify_disk_restoration:true}));
 for(const item of COST_METER_PUBLIC_PROGRAM.files){const file=path.join(folder,item.path);fs.mkdirSync(path.dirname(file),{recursive:true});fs.copyFileSync(path.join(source,item.path),file);}
 const target=path.join(folder,COST_METER_FINISH_PATCH.file);fs.writeFileSync(target,reviewedBefore(fs.readFileSync(target,'utf8')));
 assert.equal(sha(fs.readFileSync(target)),COST_METER_FINISH_PATCH.before_sha256);
 fs.mkdirSync(path.join(folder,'node_modules'));fs.writeFileSync(path.join(folder,'node_modules/private.txt'),'synthetic private dependency marker');
 fs.mkdirSync(path.join(folder,'data'));fs.writeFileSync(path.join(folder,'data/private.json'),'{"synthetic-private":"keep"}');
 return{root,folder};
}
function client({failPublic=false,onPublic}={}){
 const assets=[];return{assetsForTest:assets,async release(){return{id:1,html_url:'https://example.test/recovery'};},async assets(){return assets;},async publish(release){return release;},
 async upload(release,name,bytes){const item={id:assets.length+1,name,bytes:Buffer.from(bytes)};assets.push(item);return item;},
 async download(item,{publicOnly=false}={}){if(publicOnly&&failPublic)throw Error('synthetic public verification failed');if(publicOnly)onPublic?.();return item.bytes;}};
}
function cli(args){return spawnSync(process.execPath,['scripts/update-aurabot-module.js',...args],{cwd:project,encoding:'utf8',windowsHide:true,timeout:30000});}

test('cost-meter snapshot admits only the complete reviewed public file hashes',active,()=>{
 const f=fixture('snapshot'),s=costMeterSnapshot(f.folder);assert.equal(s.entries.size,301);assert.equal(s.version,'1.9.72');
 assert.ok([...s.entries.keys()].every(name=>!name.includes('/node_modules/')&&!name.includes('/data/')));
 fs.writeFileSync(path.join(f.folder,'lib/private.js'),'export const privateMaterial = 1;');assert.throws(()=>costMeterSnapshot(f.folder),/Unreviewed/);
 fs.unlinkSync(path.join(f.folder,'lib/private.js'));fs.appendFileSync(path.join(f.folder,'README.md'),'\nunknown private addition');assert.throws(()=>costMeterSnapshot(f.folder),/public program hash/);
});
test('cost-meter preview is read-only and verified public disk recovery precedes the single source replacement',active,async()=>{
 const f=fixture('apply'),before=costMeterSnapshot(f.folder),target=path.join(f.folder,COST_METER_FINISH_PATCH.file),old=fs.readFileSync(target),untouched=fs.statSync(path.join(f.folder,'lib/index.js')).mtimeMs;
 const preview=await updateCostMeter(f);assert.equal(preview.changes.length,1);assert.deepEqual(fs.readFileSync(target),old);
 let validations=0;const cloud=client(),receipt=await updateCostMeter({...f,apply:true,client:cloud,validateHost:async()=>{validations++;}});
 assert.ok(validations>=2);assert.equal(receipt.public_download_verified,true);assert.equal(receipt.code_restoration_verified,true);assert.equal(receipt.archivedProgramFiles,301);assert.equal(receipt.status,'installed-awaiting-host-validation');
 assert.equal(receipt.changes[0].after,COST_METER_FINISH_PATCH.after_sha256);assert.equal(fs.statSync(path.join(f.folder,'lib/index.js')).mtimeMs,untouched);
 const archive=readZipEntries(cloud.assetsForTest.find(item=>item.name.endsWith('.zip')).bytes);assert.equal(archive.size,before.entries.size);
 assert.equal(sha(archive.get('host/'+COST_METER_FINISH_PATCH.file)),COST_METER_FINISH_PATCH.before_sha256);
 for(const [name,bytes]of before.entries)assert.deepEqual(archive.get(name),bytes,name);
 assert.equal(fs.readFileSync(path.join(f.folder,'data/private.json'),'utf8'),'{"synthetic-private":"keep"}');
 assert.deepEqual(fs.readFileSync(path.join(receipt.backup,'host',COST_METER_FINISH_PATCH.file)),old);
 const again=await updateCostMeter(f);assert.equal(again.unchanged,true);assert.equal(again.changes.length,0);
});
test('failed public cost-meter recovery and a busy host preserve all installed code',active,async()=>{
 const f=fixture('public-failure'),before=costMeterSnapshot(f.folder).tree;
 await assert.rejects(updateCostMeter({...f,apply:true,client:client({failPublic:true}),validateHost:async()=>{}}),/public verification failed/);
 assert.equal(costMeterSnapshot(f.folder).tree,before);
 await assert.rejects(updateCostMeter({...f,apply:true,client:client()}),/validator/);
 let count=0;await assert.rejects(updateCostMeter({...f,apply:true,client:client(),validateHost:async()=>{if(++count>1)throw Error('synthetic became busy');}}),/became busy/);
 assert.equal(costMeterSnapshot(f.folder).tree,before);
});
test('cost-meter CAS rejects an extra public entry introduced during recovery without writing target code',active,async()=>{
 const f=fixture('cas'),target=path.join(f.folder,COST_METER_FINISH_PATCH.file),old=fs.readFileSync(target);let added=false;
 await assert.rejects(updateCostMeter({...f,apply:true,validateHost:async()=>{},client:client({onPublic:()=>{if(!added){added=true;fs.writeFileSync(path.join(f.folder,'lib/parallel.js'),'export const parallel = 1;');}}})}),/Unreviewed/);
 assert.deepEqual(fs.readFileSync(target),old);
});
test('stopped executable validation refuses relative missing non-exe running and failed queries, and checks the exact path repeatedly',async()=>{
 const dir=path.join(scratch,'stopped-validator');fs.mkdirSync(dir);const exe=path.join(dir,'DeepSeek Harness.exe');fs.writeFileSync(exe,'synthetic executable');
 assert.throws(()=>stoppedHostValidator('relative.exe'),/absolute/);assert.throws(()=>stoppedHostValidator(path.join(dir,'missing.exe')),/does not exist/);
 const txt=path.join(dir,'host.txt');fs.writeFileSync(txt,'synthetic');assert.throws(()=>stoppedHostValidator(txt),/absolute/);
 await assert.rejects(stoppedHostValidator(exe,{query:async()=>1})(),/still running/);
 await assert.rejects(stoppedHostValidator(exe,{query:async()=>NaN})(),/query failed/);
 await assert.rejects(stoppedHostValidator(exe,{query:async()=>{throw Error('synthetic CIM query failed');}})(),/CIM/);
 const seen=[],validator=stoppedHostValidator(exe,{query:async file=>{seen.push(file);return 0;}});await validator();await validator();assert.deepEqual(seen,[exe,exe]);
 fs.appendFileSync(exe,'changed');await assert.rejects(validator(),/changed/);
});
test('Windows stopped-host validator runs a read-only CIM query with an exact path passed separately from shell source',{skip:process.platform!=='win32'},async()=>{
 const dir=path.join(scratch,'stopped-cim');fs.mkdirSync(dir);const exe=path.join(dir,'synthetic-DSH.exe');fs.writeFileSync(exe,'synthetic executable marker');
 await stoppedHostValidator(exe)();
});
test('CLI names both new repairs, rejects missing and conflicting targets and leaves dry runs offline',active,()=>{
 const help=cli(['--help']);assert.equal(help.status,0);assert.match(help.stdout,/--repair-owner-delivery/);assert.match(help.stdout,/--native-cost-meter/);assert.match(help.stdout,/--stopped-host/);
 const f=fixture('cli'),data=path.join(f.root,'data');fs.mkdirSync(data);
 for(const args of [['--repair-owner-delivery'],['--repair-cost-meter-finish'],['--native-cost-meter',f.folder],['--native-cost-meter',f.folder,'--native-host',f.folder,'--repair-cost-meter-finish']])assert.notEqual(cli(['--data-dir',data,...args]).status,0);
 const preview=cli(['--data-dir',data,'--native-cost-meter',f.folder,'--repair-cost-meter-finish','--stopped-host','missing.exe']);assert.equal(preview.status,0,preview.stderr);assert.equal(JSON.parse(preview.stdout).changes.length,1);
});
