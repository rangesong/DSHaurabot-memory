import {createHash} from 'node:crypto';

const DAY=86400000,ZONE=28800000,PROTOCOL='fish-world-time-scope/1';
const validAt=value=>Number.isSafeInteger(value)&&value>0;
const day=value=>validAt(value)?new Date(value+ZONE).toISOString().slice(0,10):null;
const start=value=>Date.parse(value+'T00:00:00+08:00');
const hash=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const session=value=>String(value||'').replace(/^session-/u,'');
const parsed=value=>{try{return typeof value==='string'?JSON.parse(value):value;}catch{return null;}};
const eventHash=e=>hash({type:e.type,seq:e.seq,time:e.time,data:e.data});
const frequency=/(?:每天|每日|每晚|每周|每月)/u;
const standing=text=>[...text.matchAll(/每天|每日|每晚|每周|每月/gu)].some(match=>{
 const before=text.slice(0,match.index).split(/[，,。；;\n]/u).at(-1),after=text.slice(match.index+match[0].length);
 return !/(?:不是|并非|不再|不用|不要|取消|停止|别|不必).{0,6}$/u.test(before)&&!/^(?:都|也|就)?(?:不用|不要|不必|不再|不是|别|取消|停止)/u.test(after);
});
function businessDay(text,anchor){
 if(!validAt(anchor))return null;
 const calendar=/(?:(20\d{2})[-年])?(\d{1,2})[-月](\d{1,2})(?:日|号)?(?!\d)/u.exec(text);
 if(calendar){const value=(calendar[1]||day(anchor).slice(0,4))+'-'+calendar[2].padStart(2,'0')+'-'+calendar[3].padStart(2,'0'),n=start(value);return Number.isFinite(n)&&day(n)===value?value:null;}
 const offset=/后天/u.test(text)?2:/明天|次日/u.test(text)?1:/今天|今日|今晚|今早|当晚/u.test(text)?0:null;
 return offset===null?null:day(start(day(anchor))+offset*DAY);
}
function eventRange(text,business){
 const evening=/今晚|晚上|晚饭|晚餐|傍晚|下午/u.test(text),morning=/上午|早上|早晨|凌晨/u.test(text);
 const deadline=/(?:截止(?:到)?\s*)?([0-2]?\d)(?:[:：]([0-5]\d)|点(?:([0-5]?\d)分)?)\s*(?:前|之前|截止)/u.exec(text);
 if(deadline){let hour=Number(deadline[1]);if(hour<=23&&(hour>=12||evening||morning)){if(hour<12&&evening)hour+=12;return {endAt:start(business)+hour*3600000+Number(deadline[2]||deadline[3]||0)*60000};}}
 if(!/(?:大赛|大会|比赛|赛事|演出|讲座|预约|限时|活动)/u.test(text))return null;
 const range=/([0-2]?\d)(?:[:：]([0-5]\d)|点(?:([0-5]?\d)分)?)\s*(?:到|至|[-–—~～])\s*([0-2]?\d)(?:[:：]([0-5]\d)|点(?:([0-5]?\d)分)?)/u.exec(text);
 if(!range)return null;
 let a=Number(range[1]),b=Number(range[4]);if(a>23||b>23)return null;
 if(a<12&&b<12){if(!evening&&!morning)return null;if(evening){a+=12;b+=12;}}
 const from=start(business)+a*3600000+Number(range[2]||range[3]||0)*60000,to=start(business)+b*3600000+Number(range[5]||range[6]||0)*60000;
 return to>from?{startAt:from,endAt:to}:null;
}

/** Relative dates always refer to the original owner source, never the check time. */
export function taskTimeScope(task){
 const anchor=task?.source?.at,text=task?.originalPurpose||task?.instruction||'';
 if(!validAt(anchor))return null;
 const sourceKey=hash([task.source,text]);
 if(standing(text)||task.kind==='planning'&&!frequency.test(text))return {protocol:PROTOCOL,mode:'standing',anchorAt:anchor,sourceKey};
 const business=businessDay(text,anchor);if(!business)return null;
 return {protocol:PROTOCOL,mode:'once',anchorAt:anchor,sourceKey,day:business,...eventRange(text,business)||{}};
}
export function taskTimeEligible(task,now=Date.now()){
 const scope=taskTimeScope(task);return !scope||scope.mode!=='once'||(day(now)<=scope.day&&(!scope.endAt||now<scope.endAt));
}
export function planTimeScope(plan){
 if(plan.timeScope?.protocol===PROTOCOL&&plan.timeScope.mode==='once')return plan.timeScope;
 if(plan.planType!=='daily-overview')return null;
 const anchor=plan.createdAt,business=validAt(plan.businessAt)?day(plan.businessAt):businessDay(plan.originalGoal||plan.goal||'',anchor);
 return business?{protocol:PROTOCOL,mode:'once',type:'daily-overview',anchorAt:anchor,day:business}:null;
}
export function planTimeIssue(plan,now=Date.now()){
 const scope=planTimeScope(plan);if(!scope)return null;
 if(day(now)>scope.day||scope.endAt&&now>=scope.endAt)return {code:scope.type==='daily-overview'?'past-daily-overview':'past-owner-time-scope'};
 return null;
}
export function ownerPlanOrigin(l,round,now){
 const task=(l.ownerTasks||[]).find(t=>t.id===round?.ownerTaskId&&t.owner===l.owner&&t.persona===l.persona);if(!task)return null;
 const timeScope=taskTimeScope(task);return {originTaskId:task.id,originSource:structuredClone(task.source),purposeSource:task.purposeSource||'owner-current',...(timeScope?{timeScope:structuredClone(timeScope)}:{}),elapsed:timeScope?.mode==='once'&&!taskTimeEligible(task,now)};
}

function derivedPlanProof(l,link,sourceEvents){
 const p=(l.plans||[]).find(p=>p.id===link.planId),task=(l.ownerTasks||[]).find(t=>t.id===link.ownerTaskId),history=(l.planHistory||[]).find(h=>h.id===link.planId&&h.op==='create');
 if(!p||!task||task.owner!==l.owner||task.persona!==l.persona||p.owner!==undefined&&p.owner!==l.owner||p.persona!==undefined&&p.persona!==l.persona||link.reviewedOriginalGoal!==(p.originalGoal||p.goal))throw Error('派生计划需要精确核对原任务与原始goal');
 const scope=taskTimeScope(task);if(scope?.mode!=='once'||!scope.endAt)throw Error('派生来源不是明确限时的单次原安排');
 const cost=(l.costs?.rounds||[]).find(c=>c.roundId===link.roundId),round=(l.journal||[]).find(r=>r.id===link.roundId&&r.type==='round');
 if(history?.roundId!==link.roundId||!cost||!round||round.status!=='completed'||session(cost.sessionId)!==session(link.sessionId)||!(l.contextWindow?.windows||[]).some(w=>session(w.sessionId)===session(link.sessionId)&&w.key===cost.windowId))throw Error('派生计划缺正式本身份创建回合');
 const events=sourceEvents?.get(link.sessionId),prompt=events?.find(e=>e.seq===link.promptSeq),finish=events?.find(e=>e.seq===link.finishSeq);
 if(prompt?.type!=='user/message'||prompt.data?.source?.kind!=='aurabot'||finish?.type!=='tool/call'||finish.data?.name!=='fish_life_finish'||!(cost.at<=prompt.time&&prompt.time<=finish.time&&finish.time<=history.at))throw Error('派生来源缺正式原prompt/finish事件');
 const snapshots=[];
 for(const block of prompt.data.content||[])if(block.type==='text')for(const line of block.text.split('\n')){
  const prefix=['完整交接快照（当前任务）：','本轮任务快照：'].find(prefix=>line.startsWith(prefix));if(!prefix)continue;
  const packet=parsed(line.slice(prefix.length));if(packet?.schema===2&&packet.currentRound?.id===link.roundId)snapshots.push(packet);
 }
 if(snapshots.length!==1)throw Error('派生来源快照缺失或不唯一');
 const packet=snapshots[0],original=(packet.ownerTasks||[]).find(t=>t.id===task.id);
 if(packet.identity?.owner!==l.owner||packet.identity?.persona!==l.persona||p.fishId&&packet.identity.fishId!==p.fishId||!original||hash(original.source)!==hash(task.source)||(original.originalPurpose||original.instruction)!==(task.originalPurpose||task.instruction))throw Error('派生快照不是精确原主人source实例');
 const selectedAsOwner=packet.currentRound.events?.includes(task.id)===true,anchor=link.reviewedSourceAnchor;
 if(!selectedAsOwner&&!(typeof anchor==='string'&&anchor.length>=4&&anchor.length<=80&&(task.originalPurpose||task.instruction).includes(anchor)&&link.reviewedOriginalGoal.includes(anchor)))throw Error('未selected的来源需要原goal与主人原文中直接同字关联的人工核对anchor');
 const args=parsed(finish.data.arguments),submitted=[...(args?.plans||[]),...(args?.planChanges||[]).filter(c=>c.op==='create').map(c=>c.plan)].filter(plan=>plan?.goal===link.reviewedOriginalGoal);
 const result=events.find(e=>{const m=e.data?.message;return e.type==='tool/result'&&m?.toolCallId===finish.data.callId&&!m.isError&&e.time>=finish.time&&e.time<=history.at;});
 const reply=result&&parsed((result.data.message.content||[]).filter(b=>b.type==='text').map(b=>b.text).join('\n'));
 if(submitted.length!==1||reply?.ok!==true||!reply.preparedPlans?.some(plan=>plan.op==='create'&&plan.id===p.id))throw Error('派生计划缺原goal和成功创建回执');
 return {scope,proof:{roundId:link.roundId,sessionId:link.sessionId,ownerTaskId:task.id,ownerSourceSha256:hash(task.source),historySha256:hash(history),costSha256:hash(cost),prompt:{seq:prompt.seq,sha256:eventHash(prompt)},finish:{seq:finish.seq,callId:finish.data.callId,sha256:eventHash(finish)},result:{seq:result.seq,sha256:eventHash(result)},selectedAsOwner,...!selectedAsOwner?{reviewedSourceAnchor:anchor}:{},reviewedOriginalGoalSha256:hash(link.reviewedOriginalGoal)}};
}

/** Explicit operator review only: no scan that closes arbitrary old transactions. */
export function previewTemporalRepair(l,{now=Date.now(),ownerTaskIds=[],planIds=[],derivedPlans=[],sourceEvents}={}){
 if(!l.owner||!l.persona||!validAt(now))throw Error('时间维护需要明确身份和时间');
 const changes=[];
 for(const [kind,ids,rows]of [['owner-task',ownerTaskIds,l.ownerTasks||[]],['plan',planIds,l.plans||[]]]){
  if(new Set(ids).size!==ids.length)throw Error('时间维护对象重复');
  for(const id of ids){
   const row=rows.find(r=>r.id===id);if(!row||row.owner!==undefined&&row.owner!==l.owner||row.persona!==undefined&&row.persona!==l.persona)throw Error('时间维护身份或对象不匹配');
   let scope;
   if(kind==='owner-task'){scope=taskTimeScope(row);if(scope?.mode!=='once'||!scope.endAt)throw Error('只迁移有明确期限的单次活动，不迁移standing或未完购买');}
   else{
    if(!/规划|日程/u.test(row.originalGoal||row.goal||'')||row.steps?.length||row.ownerTaskId||row.travelCallId||row.finalActionCallId||row.expectedAction||row.destination)throw Error('仅明确日期的旧日程总览可标记，不迁移具体未完动作');
    scope=planTimeScope({...row,planType:'daily-overview'});if(!scope)throw Error('旧日程缺明确业务日期');
   }
   const patch={timeScope:scope,...kind==='plan'?{planType:'daily-overview'}:{}},after={...row,...patch};
   changes.push({kind,id,beforeHash:hash(row),afterHash:hash(after),before:Object.fromEntries(Object.keys(patch).map(k=>[k,{present:Object.hasOwn(row,k),value:row[k]??null}])),patch});
  }
 }
 for(const link of derivedPlans){
  if(changes.some(c=>c.id===link.planId))throw Error('时间维护对象重复');
  const row=l.plans.find(p=>p.id===link.planId),task=l.ownerTasks.find(t=>t.id===link.ownerTaskId),{scope,proof}=derivedPlanProof(l,link,sourceEvents);
  const patch={originTaskId:task.id,originSource:structuredClone(task.source),purposeSource:'owner-current',timeScope:scope,originProof:proof},after={...row,...patch};
  changes.push({kind:'plan-origin',id:row.id,beforeHash:hash(row),afterHash:hash(after),before:Object.fromEntries(Object.keys(patch).map(k=>[k,{present:Object.hasOwn(row,k),value:row[k]??null}])),patch});
 }
 return {protocol:PROTOCOL,owner:l.owner,persona:l.persona,at:now,changes,derivedPlans:structuredClone(derivedPlans)};
}
export function applyTemporalRepair(l,proposal,{sourceEvents}={}){
 if(proposal?.protocol!==PROTOCOL||proposal.owner!==l.owner||proposal.persona!==l.persona)throw Error('时间维护身份已变化');
 const checked=previewTemporalRepair(l,{now:proposal.at,ownerTaskIds:proposal.changes.filter(c=>c.kind==='owner-task').map(c=>c.id),planIds:proposal.changes.filter(c=>c.kind==='plan').map(c=>c.id),derivedPlans:proposal.derivedPlans||[],sourceEvents});
 if(checked.changes.length!==proposal.changes.length||proposal.changes.some(change=>!checked.changes.some(c=>c.kind===change.kind&&c.id===change.id&&hash(c.patch)===hash(change.patch))))throw Error('时间维护patch不是核验得到的时间契约');
 const changes=proposal.changes.map(change=>{const row=(change.kind==='owner-task'?l.ownerTasks:l.plans).find(r=>r.id===change.id),actual=hash(row);if(actual!==change.beforeHash&&actual!==change.afterHash)throw Error('时间维护对象已变化，conflict');return {change,row,applied:actual===change.afterHash};});
 // Validate every target before the first mutation. Original status and receipts stay intact.
 for(const {change,row,applied}of changes)if(!applied)Object.assign(row,structuredClone(change.patch));
 return {changed:changes.filter(item=>!item.applied).length,receipt:structuredClone(proposal)};
}
