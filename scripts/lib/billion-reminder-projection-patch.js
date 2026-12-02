import path from 'node:path';
import {createHash} from 'node:crypto';
import {projectReminderWire} from '../../adapters/aurabot/module/lib/reminder-egress.js';

export const BILI_REMINDER_VERSION='0.1.218';
export const BILI_REMINDER_MARKER='thinkstar-source-bound-reminder-v1';
export const BILI_REMINDER_HEADER='X-Thinkstar-Reminder-Projection';
export const BILI_REMINDER_NATIVE_HEADER='X-Thinkstar-Reminder-Native';
const sha=value=>createHash('sha256').update(value).digest('hex');
const LEGACY_HELPER='9705ba39987af465e9e98a4b3903c44de28acc79eec836eaa63e81429fbe7e91';
const installedVariants={
 'dist/index.js':{previous:'6be4924e416c239d09485b1a26b68bdf52584b681d5974ad2f41ecd267679747',current:'204dca385f847740dfeb72e5f0aabf6d757acc22d2eaa59bfec348876ed5f2a6'},
 'dist/agent/dsh-native.js':{previous:'08571295976f10775804c72ed137231eb62906198ccd51879e441aae27a7c049',current:'74ecb6771cd991a4330629e6a7b11fdbe9069b56ad5d12ae077f4674c42f2914'},
};
const expected={
 'dist/index.js':{shedEgressIfOverBudget:'744ec1b002f09537e75cfc25c5bc8d3fc57d4892b07afd87de9ce4689b1e4099',handlePluginManifest:'8ddac23a97b9b4ec40c78709d5dc4949da7341b921d8759765e67a7571590ca3',requestSummaryBody:'d52728485a27e85bcac511f42b5b2a96a3e289729eecf07d9a96dd84c59bc04e',executeThreadsReforge:'e3e186278ab8332955bdaf7206f416f2fef3356918c824c59853188d208e3bcf'},
 'dist/agent/dsh-native.js':{shedEgressIfOverBudget:'1f5c295a8ec26092eedc37b98199230e354307d9c9962d9a6a5b65752e5bc683',handlePluginManifest:'8ddac23a97b9b4ec40c78709d5dc4949da7341b921d8759765e67a7571590ca3',requestSummaryBody:'d52728485a27e85bcac511f42b5b2a96a3e289729eecf07d9a96dd84c59bc04e',executeThreadsReforge:'23adeafd50c036eb194b8f1976171312567254cd7c857211b4fc8a4c0ff47e1f'},
};
export function reminderEngineFunction(source,name){
 const signature='function '+name+'(',index=source.indexOf(signature);if(index<0||source.indexOf(signature,index+signature.length)>=0)throw Error('Unrecognized engine function: '+name);
 const start=source.slice(index-6,index)==='async '?index-6:index;let end=source.indexOf('function ',index+signature.length);if(end<0)throw Error('Unrecognized function boundary');if(source.slice(end-6,end)==='async ')end-=6;
 if(name==='executeThreadsReforge'){const nextImport=source.indexOf('import ',index+signature.length);if(nextImport>index&&nextImport<end)end=nextImport;}
 return {name,start,end,text:source.slice(start,end)};
}
export function patchBillionReminderProjection(source,{version,file='dist/index.js',policyFile}={}){
 if(version!==BILI_REMINDER_VERSION||!expected[file])throw Error('Unsupported reminder-projection engine version or bundle');
 if(!path.isAbsolute(policyFile??'')||path.basename(policyFile)!=='reminder-projection.json')throw Error('An absolute owned reminder-projection.json path is required');
 const helper=projectReminderWire.toString(),helperSha256=sha(helper);
 if(source.includes(BILI_REMINDER_MARKER)){
  const beforeSha256=sha(source),variant=installedVariants[file],old=reminderEngineFunction(source,'projectReminderWire');
  if(!source.includes('readFileSync('+JSON.stringify(policyFile)+')'))throw Error('Installed reminder policy path mismatch');
  let patched,unchanged=false;
  if(beforeSha256===variant.current&&sha(old.text)===helperSha256){patched=source;unchanged=true;}
  else{
   if(beforeSha256!==variant.previous||sha(old.text)!==LEGACY_HELPER)throw Error('Unknown installed reminder-projection variant');
   const expectedOccurrences=file==='dist/index.js'?2:3;if(source.split(LEGACY_HELPER).length-1!==expectedOccurrences)throw Error('Installed reminder marker/header shape mismatch');
   patched=(source.slice(0,old.start)+helper+source.slice(old.end)).split(LEGACY_HELPER).join(helperSha256);
  }
  const wrappers=['shedEgressIfOverBudget','requestSummaryBody','executeThreadsReforge'].map(name=>{const before=reminderEngineFunction(source,name),after=reminderEngineFunction(patched,name);if(before.text!==after.text)throw Error('Reminder upgrade changed an owning wrapper');return {name,originalSha256:sha(before.text),patchedSha256:sha(after.text)};});
  return {source:patched,receipt:{schema:1,patch:BILI_REMINDER_MARKER,version,file,sourceSha256:beforeSha256,patchedSha256:sha(patched),helperSha256,policyFile,unchanged,upgradeFromHelper:unchanged?null:LEGACY_HELPER,functions:wrappers,loadedProbe:{method:'GET',path:'/__bili/plugin/manifest',header:BILI_REMINDER_HEADER,value:BILI_REMINDER_MARKER+'; helper='+helperSha256},...(file==='dist/agent/dsh-native.js'?{nativeLoadedProbe:{method:'GET',path:'/bili/origin',header:BILI_REMINDER_NATIVE_HEADER,value:BILI_REMINDER_MARKER+'; helper='+helperSha256}}:{}),storedSummariesModified:false,sourceRecordsModified:false}};
 }
 const functions=Object.keys(expected[file]).map(name=>reminderEngineFunction(source,name));for(const fn of functions)if(sha(fn.text)!==expected[file][fn.name])throw Error('Upstream reminder-projection hash mismatch: '+fn.name);
 const load=`function thinkstarReminderPolicy(){try{const bytes=require("node:fs").readFileSync(${JSON.stringify(policyFile)});if(bytes.length>2097152)return null;return JSON.parse(bytes.toString("utf8"))}catch{return null}}`;
 const project=`async function thinkstarReminderBody(body,protocol,ctx){const log=(level,text)=>{try{ctx?.log?.(level,text)}catch{}};try{const policy=thinkstarReminderPolicy();if(!Array.isArray(policy?.entries)||policy.entries.length>128)return body;const sourceMessages=[];const reads=new Map;const hash=value=>require("node:crypto").createHash("sha256").update(value).digest("hex");for(const rule of policy.entries){if(rule?.sessionId!==ctx.sessionId)continue;for(const proof of [rule.origin,rule.closure]){if(!/^m\\d{1,12}$/.test(proof?.ref??"")||reads.has(proof.ref))continue;reads.set(proof.ref,true);try{const message=await buildMessageContent(ctx.sessionId,proof.ref);const id=ctx.session?.state?.messageRefs?.byRef?.[proof.ref];if(id&&message.ok&&message.role==="user"&&!message.truncated&&typeof message.text==="string"&&hash(message.text)===proof.wireSha256)sourceMessages.push({id,role:"user",text:message.text})}catch{}}}const result=projectReminderWire(body,protocol,{...ctx,sourceMessages},policy,hash,SUMMARY_HEADER);if(result.applications.length)log("info","[${BILI_REMINDER_MARKER}] projected "+result.applications.length+" verified historical objective(s)");return result.body}catch{log("warn","[${BILI_REMINDER_MARKER}] projection unavailable; original payload retained");return body}}`;
 const changed=functions.map(fn=>{
  let text=fn.text;
  if(fn.name==='shedEgressIfOverBudget')text=text.replace('ctx){','ctx){body=await thinkstarReminderBody(body,protocol,ctx);');
  if(fn.name==='requestSummaryBody')text=text.replace('stream2){','stream2){body=await thinkstarReminderBody(body,deps.protocol,{sessionId:deps.session?.id,session:deps.session,phase:"summary",log:deps.log});');
  if(fn.name==='executeThreadsReforge')text=text.replace('body:JSON.stringify(summaryReq)','body:await thinkstarReminderBody(JSON.stringify(summaryReq),"anthropic",{sessionId:session.id,session,phase:"summary",log:log2})');
  if(fn.name==='handlePluginManifest')text=text.replace('toolPrompts){',`toolPrompts){res.setHeader(${JSON.stringify(BILI_REMINDER_HEADER)},${JSON.stringify(BILI_REMINDER_MARKER+'; helper='+helperSha256)});`);
  return {...fn,patched:text};
 });
 let patched=source;for(const fn of [...changed].sort((a,b)=>b.start-a.start))patched=patched.slice(0,fn.start)+fn.patched+patched.slice(fn.end);
 const first=changed.find(fn=>fn.name==='shedEgressIfOverBudget').patched;
 patched=patched.replace(first,`/*${BILI_REMINDER_MARKER} helper=${helperSha256}*/`+helper+load+project+first);
 if(file==='dist/agent/dsh-native.js'){
  const before='const originRoute={kind:"exact",path:"/bili/origin",handler:(_req,res)=>{const origin=currentOrigin();';if(patched.split(before).length!==2)throw Error('Upstream native origin diagnostic route changed');
  patched=patched.replace(before,before.replace('const origin=currentOrigin();',`res.setHeader(${JSON.stringify(BILI_REMINDER_NATIVE_HEADER)},${JSON.stringify(BILI_REMINDER_MARKER+'; helper='+helperSha256)});const origin=currentOrigin();`));
 }
 return {source:patched,receipt:{schema:1,patch:BILI_REMINDER_MARKER,version,file,sourceSha256:sha(source),patchedSha256:sha(patched),helperSha256,policyFile,functions:changed.map(fn=>({name:fn.name,originalSha256:sha(fn.text),patchedSha256:sha(fn.patched)})),loadedProbe:{method:'GET',path:'/__bili/plugin/manifest',header:BILI_REMINDER_HEADER,value:BILI_REMINDER_MARKER+'; helper='+helperSha256},...(file==='dist/agent/dsh-native.js'?{nativeLoadedProbe:{method:'GET',path:'/bili/origin',header:BILI_REMINDER_NATIVE_HEADER,value:BILI_REMINDER_MARKER+'; helper='+helperSha256}}:{}),storedSummariesModified:false,sourceRecordsModified:false}};
}
