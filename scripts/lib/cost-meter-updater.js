import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {checkedPath} from './context-module-updater.js';
import {sha256} from './work-hours-patches.js';
import {updateWorkHours} from './work-hours-updater.js';
import {COST_METER_FINISH_PATCH,patchCostMeterFinish} from './cost-meter-finish-patch.js';

export const COST_METER_PUBLIC_PROGRAM=Object.freeze(JSON.parse(fs.readFileSync(new URL('./cost-meter-public-program.json',import.meta.url),'utf8')));
const program=new Map(COST_METER_PUBLIC_PROGRAM.files.map(item=>[item.path,item]));
const publicRoots=new Set(['lib','docs','locale']);
const excludedRoots=new Set(['node_modules','.git','.cache','cache','runtime-data','data','logs','models','credentials','sessions','backups']);
const need=(ok,message)=>{if(!ok)throw Error(message);};
const fingerprint=entries=>sha256(JSON.stringify([...entries].map(([name,value])=>({name,sha256:sha256(value)})).sort((a,b)=>a.name.localeCompare(b.name,'en'))));
function replacementHunk(before,after){
 const old=before.toString('utf8').split('\n'),next=after.toString('utf8').split('\n');
 return `@@ -1,${old.length} +1,${next.length} @@\n`+old.map(line=>'-'+line).concat(next.map(line=>'+'+line)).join('\n')+'\n';
}

export function costMeterSnapshot(folder){
 need(path.isAbsolute(folder??''),'Absolute cost-meter program root required');folder=checkedPath(folder,folder);
 const entries=new Map();let bytes=0;
 function walk(relative=''){
  const directory=checkedPath(folder,path.join(folder,relative));
  for(const item of fs.readdirSync(directory,{withFileTypes:true})){
   const name=relative?relative+'/'+item.name:item.name;
   if(!relative&&item.isDirectory()&&excludedRoots.has(item.name))continue;
   need(!item.isSymbolicLink(),'Linked cost-meter program entry refused');
   if(item.isDirectory()){
    need(publicRoots.has(name.split('/')[0])&&[...program.keys()].some(file=>file.startsWith(name+'/')),'Unreviewed cost-meter directory: '+name);
    walk(name);continue;
   }
   const expected=program.get(name);need(item.isFile()&&expected,'Unreviewed cost-meter program entry: '+name);
   const value=fs.readFileSync(checkedPath(folder,path.join(folder,name))),hash=sha256(value);
   need(hash===expected.sha256||(name===COST_METER_FINISH_PATCH.file&&hash===COST_METER_FINISH_PATCH.after_sha256),'Unrecognized cost-meter public program hash: '+name);
   bytes+=value.length;need(bytes<=48*1024*1024&&entries.size<512,'Cost-meter public program exceeds reviewed bounds');
   entries.set('host/'+name,value);
  }
 }
 walk();need(entries.size===program.size&&[...program.keys()].every(name=>entries.has('host/'+name)),'Incomplete cost-meter public program');
 const pkg=JSON.parse(entries.get('host/package.json'));
 need(pkg.name===COST_METER_PUBLIC_PROGRAM.name&&pkg.version===COST_METER_FINISH_PATCH.version,'Unreviewed cost-meter program version');
 return {folder,version:pkg.version,entries,bytes,tree:fingerprint(entries)};
}

export async function updateCostMeter({root,folder,apply=false,client,validateHost}={}){
 need(path.isAbsolute(root??''),'Absolute maintenance project root required');root=checkedPath(root,root);
 const before=costMeterSnapshot(folder),file=COST_METER_FINISH_PATCH.file,key='host/'+file;
 const transformed=patchCostMeterFinish(before.entries.get(key).toString('utf8'),{version:before.version,file}),after=Buffer.from(transformed.source);
 const summary={plugin:'dsh-cost-meter',version:before.version,marker:COST_METER_FINISH_PATCH.marker,target:path.join(before.folder,file),changes:[{area:'host',path:file,before:sha256(before.entries.get(key)),after:sha256(after)}],archivedProgramFiles:before.entries.size,archivedProgramBytes:before.bytes,configuration_modified:false,private_data_included:false,restart_required:apply};
 if(transformed.receipt.unchanged)return{...summary,unchanged:true,changes:[],restart_required:false};
 const syntax=spawnSync(process.execPath,['--check','--input-type=module'],{input:transformed.source,encoding:'utf8',windowsHide:true});need(syntax.status===0,'Cost-meter patched syntax invalid');
 const entries=new Map(before.entries);entries.set(key,after);
 const manifest={schema:1,entries:[...entries].map(([name,next])=>{const old=before.entries.get(name),oldHash=sha256(old),newHash=sha256(next);return{area:'host',path:name.slice(5),before:oldHash,after:newHash,hunks:oldHash===newHash?'':replacementHunk(old,next)};})};
 if(apply){need(typeof validateHost==='function','Applying cost-meter repair requires an idle or stopped host validator');await validateHost();}
 const beforeCommit=async()=>{await validateHost?.();need(costMeterSnapshot(before.folder).tree===before.tree,'Cost-meter program file set changed during recovery verification');};
 const receipt=await updateWorkHours({root,host:before.folder,modules:before.folder,manifest,apply,client,archiveLabel:'cost-meter',beforeCommit});
 return{...receipt,...summary,changes:summary.changes,oldTree:before.tree,...(apply?{backup_manifest_sha256:sha256(fs.readFileSync(checkedPath(root,path.join(receipt.backup,'backup-manifest.json')))),backup_receipt_sha256:sha256(fs.readFileSync(checkedPath(root,path.join(receipt.backup,'receipt.json'))))}:{})};
}
