import {createHash} from 'node:crypto';
import {sameSession,sessionKey} from './session-identity.mjs';
import {knownWorldRejection} from './tool-output.mjs';
const W='mcp__fish-world__world_';
const canonical=value=>Array.isArray(value)?value.map(canonical):value&&typeof value==='object'?Object.fromEntries(Object.keys(value).sort().map(key=>[key,canonical(value[key])])):value;
const hash=value=>createHash('sha256').update(JSON.stringify(canonical(value))).digest('hex');
const args=row=>{try{const value=typeof row?.args==='string'?JSON.parse(row.args):row?.args;return value&&typeof value==='object'&&!Array.isArray(value)?value:null;}catch{return null;}};
const ident=value=>typeof value==='string'&&value.length>0&&value.length<=200&&!/[\u0000-\u001f\u007f]/u.test(value);
const day=at=>new Date(at+8*3600000).toISOString().slice(0,10);
const clock=(date,value)=>/^(?:[01]\d|2[0-3]):[0-5]\d$/u.test(value)?Date.parse(date+'T'+value+':00+08:00'):NaN;
const escape=value=>value.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
function header(text,date){
 if(typeof text!=='string')return null;const lines=text.split(/\r?\n/),match=/^(\d{2}-\d{2}) 周[一二三四五六日天] ((?:[01]\d|2[0-3]):[0-5]\d) · [^\r\n]+$/u.exec(lines[0]||'');
 if(!match||match[1]!==date.slice(5)||!/^你在：[^\r\n]+$/u.test(lines[1]||''))return null;
 let index=2,activity=null;if(/^在做：/u.test(lines[index]||''))activity=lines[index++].slice(3);
 if(/^同时：/u.test(lines[index]||''))index++;
 return /^身体：[^\r\n]+$/u.test(lines[index]||'')?{lines,activity,at:clock(date,match[2])}:null;
}
function menuOffers(text,label,id){
 let menu=false;const exact=new RegExp('(?:^|[（(:：、·]\\s*)'+escape(label)+'\\s+'+escape(id)+'(?![A-Za-z0-9_-])','u');
 for(const line of text.split(/\r?\n/)){
  if(/^.+（world_do[^\r\n]*）：$/u.test(line)){menu=true;continue;}
  if(/^(?:上次看过之后|今天到现在|这里有)[：:]/u.test(line)){menu=false;continue;}
  if(menu&&/^[ \t]*· /u.test(line)&&exact.test(line))return true;
 }
 return false;
}

/** Only the observed bath protocol is supported. This proves a past operation;
 * it never submits an action, changes its original record, or advances a task. */
export function activityOutcomeProof(l,row,{now=Date.now(),fishId}={}){
 try{
  const input=args(row),journal=l?.journal,queue=l?.queue;
  if(!Number.isFinite(now)||!Array.isArray(journal)||!Array.isArray(queue)||!ident(fishId)||!ident(l.owner)||!ident(l.persona)||!ident(row?.id)||!ident(row.sessionId)||!ident(row.round)||row.tool!==W+'do'||input?.id!=='bath'||Object.keys(input).some(key=>!['id','request_id'].includes(key)))return null;
  if(!['uncertain','failed'].includes(row.status)||row.isError!==true||!/timeout|timed[ _-]*out|abort|ECONNRESET|断线|超时|Error POSTing/iu.test(row.result||'')||!Number.isSafeInteger(row.at)||!Number.isSafeInteger(row.finishedAt)||row.finishedAt<row.at||row.finishedAt>now)return null;
  if(journal.filter(item=>item.id===row.id).length!==1||hash(journal.find(item=>item.id===row.id))!==hash(row))return null;
  const scope=item=>(item.owner===undefined||item.owner===l.owner)&&(item.persona===undefined||item.persona===l.persona)&&(item.fishId===undefined||item.fishId===fishId);
  if(!scope(row))return null;
  const ownSessions=new Set([l.sessionId,...(l.contextWindow?.windows||[]).map(window=>window.sessionId)].map(sessionKey).filter(Boolean));
  if(!ownSessions.has(sessionKey(row.sessionId)))return null;
  const date=day(row.at);if(day(row.finishedAt)!==date)return null;
  const owned=item=>ownSessions.has(sessionKey(item.sessionId));
  const successful=(item,tool)=>item.tool===tool&&item.status==='confirmed'&&item.isError!==true&&Number.isSafeInteger(item.at)&&Number.isSafeInteger(item.finishedAt)&&item.finishedAt>=item.at&&item.finishedAt<=now&&day(item.at)===date&&ident(item.id)&&scope(item)&&owned(item);
  const preceding=journal.filter(item=>item.round===row.round&&item.finishedAt<=row.at&&row.at-item.at<=180000&&sameSession(item.sessionId,row.sessionId)&&successful(item,W+'now')).sort((a,b)=>a.at-b.at),before=preceding.at(-1);
  const profiles=journal.filter(item=>item.round===row.round&&item.finishedAt<=row.at&&row.at-item.at<=180000&&sameSession(item.sessionId,row.sessionId)&&successful(item,W+'profile')&&args(item)&&!args(item).fish).sort((a,b)=>a.at-b.at),profile=profiles.at(-1);
  const beforeHeader=before&&header(before.result,date);
  if(!beforeHeader||!profile||profile.result?.split(/\r?\n/,1)[0].trim()!==fishId||beforeHeader.at>row.at||row.at-beforeHeader.at>180000)return null;
  const later=journal.filter(item=>item.at>=row.finishedAt&&item.at-row.finishedAt<=600000&&successful(item,W+'now')).sort((a,b)=>a.at-b.at);
  for(const after of later){
   const observed=header(after.result,date),activity=/^([^（）\r\n]{1,80})（((?:[01]\d|2[0-3]):[0-5]\d) 结束）$/u.exec(observed?.activity||'');
   if(!observed||!activity||observed.at>after.finishedAt||after.finishedAt-observed.at>180000)continue;
   const label=activity[1],endAt=clock(date,activity[2]);if(endAt<=after.at||!menuOffers(before.result,label,'bath'))continue;
   const startIndex=observed.lines.indexOf('上次看过之后：');if(startIndex<0)continue;
   const starts=[];for(const line of observed.lines.slice(startIndex+1)){if(!line.trim())break;const start=/^((?:[01]\d|2[0-3]):[0-5]\d)\s+开始：(.+)$/u.exec(line);if(start?.[2]===label)starts.push(clock(date,start[1]));}
   if(starts.length!==1||starts[0]<Math.floor(row.at/60000)*60000||starts[0]>Math.floor(row.finishedAt/60000)*60000)continue;
   const done=queue.filter(event=>scope(event)&&ident(event.id)&&event.kind==='done'&&event.provenance?.trusted===true&&event.provenance.source==='world-notify'&&event.t===endAt&&event.receivedAt>=event.t&&event.receivedAt<=now&&day(event.t)===date&&new RegExp('^'+escape(label)+'[：:]').test(event.text||'')&&/完|结束|做好/u.test(event.text||'')&&!/未|没|失败|取消|中断|打断|放弃/u.test(event.text||''));
   if(done.length!==1)continue;
   const intervalStart=Math.min(before.at,Math.floor(row.at/60000)*60000);
   const competing=journal.some(item=>item.id!==row.id&&item.tool===W+'do'&&item.at>=intervalStart&&item.at<=endAt&&(['executing','uncertain','confirmed'].includes(item.status)||item.status==='failed'&&!knownWorldRejection(item))&&scope(item)&&owned(item)&&(args(item)?.id==='bath'||ident(args(item)?.id)&&menuOffers(before.result,label,args(item).id)));
   if(competing)return null;
   return {kind:'finite-activity',callId:row.id,fishId,owner:l.owner,persona:l.persona,originalSha256:hash(row),beforeCallId:before.id,beforeSha256:hash(before),identityCallId:profile.id,identitySha256:hash(profile),afterCallId:after.id,afterSha256:hash(after),doneEventId:done[0].id,doneSha256:hash(done[0]),label,startedAt:starts[0],eventAt:endAt};
  }
  return null;
 }catch{return null;}
}
