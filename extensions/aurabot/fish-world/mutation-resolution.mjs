import {createHash} from 'node:crypto';
import {purchaseQuote,knownWorldRejection} from './tool-output.mjs';
import {sameSession,sessionKey} from './session-identity.mjs';
import {activityOutcomeProof} from './activity-outcome.mjs';
import {parseWorldNowActivity} from './plan-activity.mjs';

const W='mcp__fish-world__world_',PROTOCOL='fish-world-observed-mutation/v1';
const canonical=v=>Array.isArray(v)?v.map(canonical):v&&typeof v==='object'?Object.fromEntries(Object.keys(v).sort().map(k=>[k,canonical(v[k])])):v;
const hash=v=>createHash('sha256').update(JSON.stringify(canonical(v))??'undefined').digest('hex');
const parse=v=>{try{return typeof v==='string'?JSON.parse(v):v;}catch{return null;}};
const day=n=>{const date=new Date(Number.isFinite(n)?n+28800000:NaN);return Number.isFinite(date.getTime())?date.toISOString().slice(0,10):'';};
const plain=v=>v&&typeof v==='object'&&!Array.isArray(v);
const transport=/timeout|timed[ \t_-]*out|abort|ECONNRESET|ENOTCONN|not[ \t_-]*connected|超时|断线|连接(?:中断|断开)/iu;
const reference=row=>({callId:row.id,sha256:hash(row)});
const scoped=(l,row,fishId)=>(row.owner===undefined||row.owner===l.owner)&&(row.persona===undefined||row.persona===l.persona)&&(row.fishId===undefined||row.fishId===fishId);
// Private to one synchronous proof batch. Public entry points never accept an
// index supplied by callers; every batch derives ownership and duplicates anew.
function proofBatch(l){
 let index;
 return ()=>{
  if(index)return index;
  const journal=l.journal||[],ids=new Map(),rows=new Map(),tools=new Map(),rounds=new Map(),windows=new Map();
  const add=(map,key,row)=>{const list=map.get(key);if(list)list.push(row);else map.set(key,[row]);};
  for(const row of journal){const count=(ids.get(row.id)||0)+1;ids.set(row.id,count);rows.set(row.id,count===1?row:null);add(tools,row.tool,row);add(rounds,row.round,row);}
  for(const w of l.contextWindow?.windows||[])if(typeof w.key==='string'&&w.key&&typeof w.sessionId==='string'&&Number.isFinite(w.at)){const key=sessionKey(w.sessionId);windows.set(key,Math.min(windows.get(key)??Infinity,w.at));}
  return index={ids,rows,tools,rounds,windows};
 };
}
function owned(l,row,fishId,windows){
 return scoped(l,row,fishId)&&typeof row.sessionId==='string'&&Number.isFinite(row.at)&&windows.has(sessionKey(row.sessionId))&&windows.get(sessionKey(row.sessionId))<=row.at;
}
function readable(l,row,tool,fishId,now,{windows,ids}){
 const args=parse(row.args);
 return row.tool===W+tool&&row.status==='confirmed'&&!row.isError&&typeof row.id==='string'&&row.id&&typeof row.result==='string'&&plain(args)&&!args.fish&&owned(l,row,fishId,windows)&&Number.isFinite(row.finishedAt)&&row.finishedAt>=row.at&&row.finishedAt<=now&&ids.get(row.id)===1;
}
function currentNowHeader(row,date){
 if(!parseWorldNowActivity(row.result))return false;
 const m=/^(\d{2}-\d{2}) 周[一二三四五六日天] ((?:[01]\d|2[0-3]):[0-5]\d) · /u.exec(row.result);
 if(!m||m[1]!==date.slice(5))return false;
 const at=Date.parse(date+'T'+m[2]+':00+08:00');return at>=row.at-180000&&at<=row.finishedAt;
}
function purchaseEvent(line,at,quote,label,unit){
 const m=/^([01]\d|2[0-3]):([0-5]\d)[ \t]+买了[ \t]+([1-9]\d*)[ \t]+([^，,\r\n]+)[，,][ \t]*花了[ \t]+(\d+(?:\.\d{1,6})?)[ \t]*贝[。]?$/u.exec(line);
 if(!m||Number(m[3])!==quote.quantity||Number(m[5])!==quote.expectedCost||![unit+label,unit+' '+label].includes(m[4]))return null;
 const minute=Date.parse(day(at)+'T'+m[1]+':'+m[2]+':00+08:00');
 return {line,minute,quantity:quote.quantity,unit,label,cost:quote.expectedCost};
}
/** A purchase is proved by two independent official views of the same timed event. */
export function purchaseOutcomeProof(l,row,{fishId,now=Date.now()}={}){
 return purchaseProof(l,row,{fishId,now},proofBatch(l));
}
function purchaseProof(l,row,{fishId,now},getIndex){
 if(!l?.owner||!l.persona||typeof fishId!=='string'||!fishId||!Number.isFinite(now)||row?.tool!==W+'do'||!['uncertain','failed'].includes(row.status)||row.isError===false||!transport.test(row.result||'')||typeof row.round!=='string'||!row.round||!Number.isFinite(row.finishedAt)||row.finishedAt<row.at||row.finishedAt>now)return null;
 const args=parse(row.args);if(!plain(args)||Object.keys(args).some(k=>!['id','count','request_id'].includes(k)))return null;
 const count=args.count??1;if(!Number.isSafeInteger(count)||count<1||count>10)return null;
 const index=getIndex(),{ids,windows,tools,rounds}=index;if(!owned(l,row,fishId,windows)||ids.get(row.id)!==1||day(row.at)!==day(row.finishedAt))return null;
 const before=(rounds.get(row.round)||[]).filter(r=>r.round===row.round&&r.finishedAt<=row.at&&r.finishedAt>=row.at-180000&&sameSession(r.sessionId,row.sessionId)&&readable(l,r,'now',fishId,now,index)).sort((a,b)=>b.finishedAt-a.finishedAt)[0];
 if(!before||!currentNowHeader(before,day(row.at)))return null;
 const quote=purchaseQuote(before.result,args);if(quote.status!=='quoted')return null;
 const m=/^(.+?)\s+([a-z][a-z0-9_-]{0,79})\s+(?:——\s*)?(\d+(?:\.\d{1,6})?)\s*贝/u.exec(quote.evidence),unit=/^(?:一|每|[/／])([\p{L}]{1,4})$/u.exec(quote.unit)?.[1];
 const label=m?.[2]===args.id?m[1].replace(/^·[ \t]*/u,'').split(/[：:]/u).at(-1).trim():'';
 if(!unit||!label||label.length>100||/[，,。\r\n]/u.test(label))return null;
 const minimumMinute=Math.floor(row.at/60000)*60000,maximumMinute=Math.floor((row.finishedAt+60000)/60000)*60000;
 const otherSubmission=(tools.get(W+'do')||[]).some(r=>r!==row&&r.tool===W+'do'&&r.at<maximumMinute+60000&&(Number.isFinite(r.finishedAt)?r.finishedAt:r.at)>=minimumMinute&&owned(l,r,fishId,windows)&&(['executing','confirmed','uncertain'].includes(r.status)||r.status==='failed'&&!knownWorldRejection(r)));
 if(otherSubmission)return null;
 const observations=[];
 for(const after of tools.get(W+'now')||[]){
  if(after.tool!==W+'now'||!Number.isFinite(after.at)||!Number.isFinite(after.finishedAt)||after.at<row.finishedAt||after.finishedAt>row.finishedAt+600000||day(after.at)!==day(row.at)||!readable(l,after,'now',fishId,now,index)||!currentNowHeader(after,day(row.at)))continue;
  const lines=after.result.split(/\r?\n/),headings=lines.flatMap((text,i)=>text==='上次看过之后：'?[i]:[]);if(headings.length!==1)continue;
  const section=[];for(let i=headings[0]+1;i<lines.length&&/^[0-2]\d:[0-5]\d[ \t]+/u.test(lines[i]);i++)section.push(lines[i]);
  const events=section.map(line=>purchaseEvent(line,row.at,quote,label,unit)).filter(Boolean);if(events.length!==1)continue;
  const event=events[0];if(event.minute<minimumMinute||event.minute>maximumMinute)continue;
  const histories=(tools.get(W+'history')||[]).filter(history=>history.tool===W+'history'&&Number.isFinite(history.at)&&history.at>=row.finishedAt&&day(history.at)===day(row.at)&&readable(l,history,'history',fishId,now,index)&&history.result.split(/\r?\n/).filter(line=>line===event.line).length===1).sort((a,b)=>a.at-b.at);
  if(histories.length)observations.push({after,event,history:histories[0]});
 }
 if(!observations.length)return null;
 observations.sort((a,b)=>a.after.at-b.after.at);const {after,event,history}=observations[0];
 return {kind:'purchase-completed',callId:row.id,fishId,owner:l.owner,persona:l.persona,original:reference(row),before:reference(before),after:reference(after),history:reference(history),eventAt:event.minute,eventLine:event.line,purchase:{id:args.id,label,unit,quantity:quote.quantity,cost:quote.expectedCost}};
}
function proofFor(l,row,options,getIndex){
 const proofs=[purchaseProof(l,row,options,getIndex),activityOutcomeProof(l,row,options)].filter(Boolean);
 return proofs.length===1?proofs[0]:null;
}
/** Retain original uncertainty and store only a separately re-verifiable outcome. */
export function reconcileMutationResolutions(l,{fishId,now=Date.now(),actionId}={}){
 const callIds=[];if(!l?.owner||!l.persona||!fishId)return {changed:0,callIds};const getIndex=proofBatch(l);
 for(const row of l.journal||[]){
  if(row.tool!==W+'do'||!['uncertain','failed'].includes(row.status)||actionId!==undefined&&parse(row.args)?.id!==actionId||(l.mutationResolutions||[]).some(r=>r.callId===row.id))continue;
  const proof=proofFor(l,row,{fishId,now},getIndex);if(!proof)continue;
  (l.mutationResolutions??=[]).push({protocol:PROTOCOL,callId:row.id,kind:proof.kind,fishId,owner:l.owner,persona:l.persona,recordedAt:now,originalSha256:hash(row),proof,proofSha256:hash(proof)});callIds.push(row.id);
 }
 return {changed:callIds.length,callIds};
}
export function verifiedMutationResolution(l,row,{fishId,now=Date.now()}={}){
 return verifiedResolution(l,row,{fishId,now},proofBatch(l));
}
function verifiedResolution(l,row,{fishId,now},getIndex){
 const matches=(l.mutationResolutions||[]).filter(r=>r.callId===row?.id);if(matches.length!==1)return null;
 const r=matches[0];if(r.protocol!==PROTOCOL||r.fishId!==fishId||r.owner!==l.owner||r.persona!==l.persona||!Number.isFinite(r.recordedAt)||r.recordedAt>now||r.originalSha256!==hash(row)||r.proofSha256!==hash(r.proof))return null;
 const proof=proofFor(l,row,{fishId,now},getIndex);return proof&&r.kind===proof.kind&&r.proofSha256===hash(proof)?r:null;
}
export function resolutionAllowsNewOperation(l,row,exec,{fishId,now=Date.now(),source}={}){
 if(!verifiedMutationResolution(l,row,{fishId,now})||exec.callId===row.id||exec.signal?.aborted)return false;
 const old=parse(row.args)||{},args=exec.arguments||{};
 if(old.request_id&&args.request_id===old.request_id)return false;
 if(source?.kind==='background'){
  const r=l.round;return !!r&&r.id!==row.round&&r.status==='running'&&r.revision===l.revision&&sameSession(r.sessionId,exec.agent?.session?.id)&&Number.isFinite(r.startedAt)&&r.startedAt>row.finishedAt&&r.startedAt<=now;
 }
 if(!['owner','autonomy','schedule'].includes(source?.kind)||source.worldAuthorized!==true||source.evidence!=='events'||typeof source.sourceMessageId!=='string'||!source.sourceMessageId||!Number.isSafeInteger(source.turn)||source.turn<1)return false;
 if(row.privateSource?.sourceMessageId===source.sourceMessageId)return false;
 return !l.round||l.round.id!==row.round;
}

/** A bounded read-only correction to old receipts, never evidence for a new operation. */
export function mutationOutcomeView(l,{fishId,now=Date.now(),callIds,limit=4,maxChars=1200}={}){
 const view={historicalOnly:true,note:'当前核对更正：所列已结清旧动作不再构成当前故障；原请求不可重放，不证明今天新动作成功。',items:[]};
 if(!l?.owner||!l.persona||!fishId)return view;
 const selected=callIds?new Set(callIds):null;
 const candidates=(l.mutationResolutions||[]).filter(r=>(!selected||selected.has(r.callId))&&r.owner===l.owner&&r.persona===l.persona&&r.fishId===fishId).sort((a,b)=>(b.proof?.eventAt||0)-(a.proof?.eventAt||0));
 const count=Math.max(0,Math.min(8,Number.isSafeInteger(limit)?limit:4)),cap=Math.max(256,Math.min(1200,Number.isSafeInteger(maxChars)?maxChars:1200));
 if(!count||!candidates.length)return view;
 const getIndex=proofBatch(l),{rows}=getIndex();
 for(const candidate of candidates){
  if(view.items.length>=count)break;
  const row=rows.get(candidate.callId);if(!row||typeof row.id!=='string'||row.id.length>200)continue;
  const resolution=verifiedResolution(l,row,{fishId,now},getIndex);if(!resolution)continue;
  const proof=resolution.proof,args=parse(row.args),actionId=args?.id;if(typeof actionId!=='string'||actionId.length>80||!Number.isFinite(proof.eventAt))continue;
  const short=value=>Array.from(String(value||'')).slice(0,48).join('');
  const outcome=proof.kind==='purchase-completed'?`买了${proof.purchase.quantity}${short(proof.purchase.unit+proof.purchase.label)}，花了${proof.purchase.cost}贝`:proof.kind==='finite-activity'?`${short(proof.label)}已完成`:'';
  if(!outcome)continue;
  const item={callId:row.id,actionId,eventAt:proof.eventAt,outcome,noReplay:true};
  if(JSON.stringify({...view,items:[...view.items,item]}).length<=cap)view.items.push(item);
 }
 return view;
}
