import test from 'node:test';
import assert from 'node:assert/strict';
import {newLife} from '../extensions/aurabot/fish-world/state.mjs';
import {rememberOwnerTurn,ownerTaskCandidates,ownerTaskSnapshot,ownerTaskGuard,reconcileOwnerTasks} from '../extensions/aurabot/fish-world/owner-tasks.mjs';
import {preparePlanChanges,applyPlanChanges} from '../extensions/aurabot/fish-world/plans.mjs';
import {normalizePlanTriggers,inspectPlanTrigger} from '../extensions/aurabot/fish-world/plan-triggers.mjs';
import {chatWorldContext} from '../extensions/aurabot/fish-world/chat-context.mjs';
import {installMaintenance} from '../extensions/aurabot/fish-world/maintenance.mjs';
import {carryForward} from '../extensions/aurabot/fish-world/world-window.mjs';
import {LifeEngine} from '../extensions/aurabot/fish-world/life.mjs';
import fs from 'node:fs';
import path from 'node:path';
const temporal=await import('../extensions/aurabot/fish-world/temporal.mjs').catch(error=>{if(error.code==='ERR_MODULE_NOT_FOUND')return {};throw error;});
const at=text=>Date.parse(text+'+08:00'),START=at('2026-11-29T17:18:52'),LATER=at('2026-12-01T12:00:00'),who={owner:'synthetic-owner',persona:'synthetic-persona'},sid='synthetic-private';
const EVENT='今天7点到8点有钓鱼大赛，你吃晚饭可以过去参加或者看看',DAILY='你每天晚上23：45睡觉前，规划一下明天在鱼的世界要干什么，然后告诉我，第二天就去做';
function fixture(){const l={...newLife(START),...who},data={fishId:'synthetic#1',state:{where:{kind:'home',text:'合成家'}},at:{state:START},life:l};return {l,data,turn:(text=EVENT,now=START,key='first')=>rememberOwnerTurn(l,who,{text,sessionId:sid,turnKey:key,confirmedWorld:true},now)};}
const plan=(patch={})=>({goal:'合成具体未完事项',reason:'合成依据',nextStep:'核对成果',status:'pending',nextAt:LATER,...patch});

test('one-off owner timing is anchored to its source and leaves later candidates and active chat without deleting history',()=>{
 const f=fixture(),t=f.turn();Object.assign(t,{phase:'ready',nextAt:START});const before=structuredClone(t);
 assert.equal(t.timeScope.mode,'once');assert.equal(t.timeScope.day,'2026-11-29');assert.equal(t.timeScope.anchorAt,t.source.at);assert.equal(t.timeScope.endAt,at('2026-11-29T20:00:00'));
 assert.ok(ownerTaskCandidates(f.l,at('2026-11-29T19:15:00'),f.data).some(c=>c.ownerTaskId===t.id));assert.ok(!ownerTaskCandidates(f.l,LATER,f.data).some(c=>c.ownerTaskId===t.id));
 assert.equal(ownerTaskSnapshot(f.l,null,LATER).some(item=>item.id===t.id),false);
 assert.ok(!chatWorldContext({...f.data,at:{state:LATER}},f.l,{now:LATER}).includes('钓鱼大赛'));assert.deepEqual(t,before);assert.equal(t.status,'active');
});

test('today tomorrow and calendar dates remain fixed while an immediate unfinished purchase and standing planning remain open',()=>{
 for(const [text,day]of [['今天去合成商店看看','2026-11-29'],['明天去合成商店看看','2026-11-30'],['请在2026-12-03去合成商店看看','2026-12-03']]){const f=fixture(),t=f.turn(text);assert.equal(t.timeScope.day,day);assert.equal(temporal.taskTimeScope(t).day,day);}
 const f=fixture(),medicine=f.turn('那现在去买药试试'),daily=f.turn(DAILY,START,'daily');Object.assign(medicine,{phase:'ready',nextAt:START});
 assert.ok(ownerTaskCandidates(f.l,LATER,f.data).some(c=>c.ownerTaskId===medicine.id));assert.equal(daily.kind,'planning');assert.equal(daily.timeScope.mode,'standing');
 const before=structuredClone(daily);assert.equal(temporal.taskTimeEligible(daily,LATER),true);assert.deepEqual(daily,before);
});

test('an ambiguous clock does not invent a hard deadline and a newer identical owner message is a new one-off instance',()=>{
 const f=fixture(),ambiguous=f.turn('今天7点到8点有合成活动，你可以过去看看');assert.equal(ambiguous.timeScope.endAt,undefined);
 const old=f.turn(EVENT,START,'old');Object.assign(old,{phase:'ready',nextAt:START});const newer=f.turn(EVENT,LATER,'new');assert.notEqual(newer.id,old.id);assert.equal(newer.timeScope.day,'2026-12-01');assert.equal(old.timeScope.day,'2026-11-29');
});

test('negative references to daily repetition never turn a one-off request into a standing obligation',()=>{
 for(const instruction of ['今天去合成活动一次，不是每天','今天去合成活动一次，以后每天都不用']){
  const scope=temporal.taskTimeScope({instruction,kind:'activity',source:{at:START}});assert.equal(scope.mode,'once');assert.equal(scope.day,'2026-11-29');
 }
 const f=fixture(),deadline=f.turn('今天19点前去合成商店看看');assert.equal(deadline.timeScope.endAt,at('2026-11-29T19:00:00'));
});

test('elapsed timing does not complete unknown or in-flight operations or add world-tool restrictions',()=>{
 for(const phase of ['uncertain','travelling','waiting_event']){
  const f=fixture(),t=f.turn();Object.assign(t,{phase,nextAt:START,travelAt:START});f.l.journal.push({id:'old-call',ownerTaskId:t.id,tool:'mcp__fish-world__world_do',args:'{"id":"synthetic-old"}',status:'uncertain',at:START,result:'timeout'});
  const before=structuredClone(f.l);reconcileOwnerTasks(f.l,f.data,LATER);assert.deepEqual(f.l,before);assert.equal(t.status,'active');assert.equal(ownerTaskCandidates(f.l,LATER,f.data).length,0);
  assert.equal(ownerTaskGuard(f.l,f.data,{name:'mcp__fish-world__world_do',arguments:{id:'new-fishing'},callId:'fresh',agent:{session:{id:sid}}},false,LATER),undefined);
 }
});

test('owner-derived plans retain their original occurrence and an elapsed origin cannot create a fresh daily plan',()=>{
 const f=fixture(),t=f.turn(),round={id:'same-day-round',ownerTaskId:t.id,startedAt:START,events:[],receipts:[]};
 const same=preparePlanChanges(f.l,{plans:[plan({goal:'今晚去合成赛事',nextAt:at('2026-11-29T19:00:00')})]},{round,now:START,fishId:f.data.fishId});applyPlanChanges(f.l,same,{now:START});
 assert.equal(f.l.plans[0].originTaskId,t.id);assert.equal(f.l.plans[0].timeScope.day,'2026-11-29');assert.equal(f.l.plans[0].expiresAt,at('2026-11-29T20:00:00'));
 const old=structuredClone(f.l.plans),later=preparePlanChanges(f.l,{plans:[plan({goal:'主人今天交代去合成赛事',nextAt:at('2026-12-01T19:00:00')})]},{round:{...round,id:'later-round'},now:LATER,fishId:f.data.fishId});
 assert.equal(later[0].op,'past-owner-scope');applyPlanChanges(f.l,later,{now:LATER});assert.deepEqual(f.l.plans,old);
 const fresh=preparePlanChanges(f.l,{plans:[plan({goal:'我自己今天去普通钓鱼'})]},{round:{id:'self-round',receipts:[]},now:LATER,fishId:f.data.fishId});assert.equal(fresh[0].op,'create');
 const sameRoundSelf=preparePlanChanges(f.l,{plans:[plan({goal:'我自己今天去普通钓鱼',purposeSource:'agent-proposed'})]},{round:{...round,id:'self-in-old-round'},now:LATER,fishId:f.data.fishId});assert.equal(sameRoundSelf[0].op,'create');assert.equal(sameRoundSelf[0].plan.originTaskId,undefined);assert.equal(sameRoundSelf[0].plan.purposeSource,'agent-proposed');
 f.l.ownerInstructions=[{text:EVENT,at:START},{text:DAILY,at:START}];const packet=carryForward({l:f.l,bridge:{data:f.data},cfg:{}},who,LATER,{planIds:[f.l.plans[0].id],events:[]});assert.equal(packet.ownerInstructions.some(row=>row.text===EVENT),false);assert.equal(packet.ownerInstructions.some(row=>row.text===DAILY),true);assert.equal(packet.plans[f.l.plans[0].id].originTaskId,t.id);assert.equal(packet.plans[f.l.plans[0].id].timeScope.day,'2026-11-29');
});

test('a completed unbounded or standing task is not treated as an expired one-off when planning another activity',()=>{
 for(const text of ['那现在去买药试试',DAILY]){const f=fixture(),t=f.turn(text);t.status='completed';const op=preparePlanChanges(f.l,{plans:[plan({goal:'新的合成生活安排'})]},{round:{id:'after-completion',ownerTaskId:t.id,receipts:[]},now:LATER,fishId:f.data.fishId});assert.equal(op[0].op,'create');}
});

test('structured daily overviews hold after their business day without treating identity windows as transaction deadlines',()=>{
 const f=fixture(),round={id:'planning',receipts:[],events:[]},day=at('2026-11-30T00:00:00');
 const changes=preparePlanChanges(f.l,{plans:[plan({planType:'daily-overview',goal:'合成任意表述的整日总览',businessAt:day,nextAt:day+3600000}),plan({goal:'合成尚未买成的药',windowStart:START-86400000,windowEnd:START-1000})]},{round,now:START,fishId:f.data.fishId});applyPlanChanges(f.l,changes,{now:START});
 normalizePlanTriggers(f.l,{now:LATER});const overview=f.l.plans.find(p=>p.planType==='daily-overview'),purchase=f.l.plans.find(p=>p.goal==='合成尚未买成的药');
 assert.equal(overview.status,'blocked');assert.equal(overview.scheduleIssue.code,'past-daily-overview');assert.equal(purchase.status,'pending');assert.equal(inspectPlanTrigger(purchase,f.l,{now:LATER}).valid,true);
 assert.throws(()=>preparePlanChanges(f.l,{plans:[plan({planType:'daily-overview',steps:[{tool:'world_do',arguments:{id:'rice'},nextStep:'买米'}]})]},{round,now:START,fishId:f.data.fishId}),/总览|overview|具体/);
});

test('explicit legacy temporal repair is scoped, idempotent, checks concurrent changes and keeps all business evidence',()=>{
 const f=fixture(),t=f.turn(),daily=f.turn(DAILY,START,'daily'),medicine=f.turn('那现在去买药试试',START,'medicine');delete t.timeScope;
 f.l.plans=[{id:'overview-one',revision:2,createdAt:START,goal:'12-01 周二按睡前规划过一天',nextAt:LATER,status:'pending'},{id:'overview-two',revision:1,createdAt:at('2026-11-30T22:20:21'),goal:'23:45前睡觉，睡前把明天在鱼的世界想做的事规划好',nextAt:LATER,status:'pending'}];
 const before=structuredClone(f.l),proposal=temporal.previewTemporalRepair(f.l,{now:LATER,ownerTaskIds:[t.id],planIds:['overview-one','overview-two']});assert.deepEqual(f.l,before);assert.equal(proposal.changes.length,3);
 const result=temporal.applyTemporalRepair(f.l,proposal);assert.equal(result.changed,3);assert.equal(temporal.applyTemporalRepair(f.l,proposal).changed,0);assert.deepEqual(daily,before.ownerTasks.find(x=>x.id===daily.id));assert.deepEqual(medicine,before.ownerTasks.find(x=>x.id===medicine.id));assert.deepEqual(f.l.journal,before.journal);assert.equal(t.instruction,EVENT);assert.equal(t.status,'active');
 assert.equal(f.l.plans[0].timeScope.day,'2026-12-01');assert.equal(f.l.plans[1].timeScope.day,'2026-12-01');
 const other=structuredClone(before),preview=temporal.previewTemporalRepair(other,{now:LATER,ownerTaskIds:[t.id]});other.ownerTasks[0].nextStep='较新安排';assert.throws(()=>temporal.applyTemporalRepair(other,preview),/变化|conflict/);
 const forged=temporal.previewTemporalRepair(before,{now:LATER,ownerTaskIds:[t.id]});forged.changes[0].patch.instruction='冒充新的主人安排';assert.throws(()=>temporal.applyTemporalRepair(before,forged),/patch|契约/);
 assert.throws(()=>temporal.previewTemporalRepair(before,{now:LATER,ownerTaskIds:[daily.id,medicine.id]}),/明确|standing|期限/);
});

test('the formal temporal maintenance endpoint previews then commits with backups while autonomy and all other ledgers stay unchanged',async()=>{
 const f=fixture(),t=f.turn();delete t.timeScope;f.l.controls={autonomy:true,stopped:false};const before=structuredClone(f.l),root=fs.mkdtempSync(path.join(process.env.THINKSTAR_TEST_TMP,'temporal-api-')),file=path.join(root,'runtime.json'),routes=new Map();
 fs.writeFileSync(file,JSON.stringify(f.data,null,2)+'\n');const engine={l:f.l,bridge:{data:f.data,file,fatal:''},closed:false,clock:()=>LATER,cfg:{autonomy:true},change(fn){const value=fn(f.l);fs.writeFileSync(file,JSON.stringify(f.data,null,2)+'\n');return value;}};
 installMaintenance({dataDir:(...parts)=>path.join(root,...parts),route:(name,fn,options)=>{assert.equal(options.access,'panel');routes.set(name,fn);},core:{http:{body:async req=>req.body}}},()=>engine,()=>true);
 const route=routes.get('/temporal-scope'),preview=await route({method:'POST',body:{mode:'preview',ownerTaskIds:[t.id]}});assert.deepEqual(f.l,before);
 const body={mode:'apply',proposal:preview.proposal,expectedHash:preview.proposalSha256},applied=await route({method:'POST',body});assert.equal(applied.changed,1);assert.equal((await route({method:'POST',body})).repeated,true);
 for(const key of ['controls','journal','outbox','days','queue'])assert.deepEqual(f.l[key],before[key]);const receipt=JSON.parse(fs.readFileSync(applied.receiptPath));assert.equal(receipt.status,'applied');assert.ok(fs.existsSync(receipt.backupPath));assert.equal(receipt.worldMutations,0);assert.equal(receipt.modelCalls,0);assert.equal(engine.maintenanceBusy,false);
 await assert.rejects(route({method:'POST',body:{...body,expectedHash:'tampered'}}),/哈希/);
});

function legacyDerived(){
 const f=fixture(),t=f.turn(),roundId='original-round',sessionId='owned-world',goal='合成旧赛事后续，保留未完事项';
 const p={id:'legacy-derived',revision:1,owner:who.owner,persona:who.persona,fishId:f.data.fishId,originalGoal:goal,goal,status:'active',nextAt:LATER,createdAt:START+2500,sourceEvidenceIds:['old-evidence']};f.l.plans=[p,{...p,id:'ordinary-new-fishing',goal:'新安排去普通钓鱼',originalGoal:'新安排去普通钓鱼'}];
 f.l.planHistory=[{id:p.id,op:'create',roundId,at:START+3000}];f.l.costs.rounds=[{roundId,sessionId,windowId:'owned-key',at:START+500}];f.l.contextWindow={windows:[{key:'owned-key',sessionId,at:START}]};f.l.journal=[{id:roundId,type:'round',status:'completed',at:START+3000},{id:'unknown-preserved',tool:'mcp__fish-world__world_do',args:'{"id":"unrelated"}',status:'uncertain',result:'timeout',at:START}];
 const events=[{type:'user/message',seq:10,time:START+1000,data:{source:{kind:'aurabot'},content:[{type:'text',text:'完整交接快照（当前任务）：'+JSON.stringify({schema:2,identity:{...who,fishId:f.data.fishId},currentRound:{id:roundId,events:[t.id]},ownerTasks:[structuredClone(t)]})}]}},{type:'tool/call',seq:20,time:START+2000,data:{name:'fish_life_finish',callId:'original-finish',arguments:JSON.stringify({plans:[{goal}]})}},{type:'tool/result',seq:21,time:START+2200,data:{message:{toolCallId:'original-finish',isError:false,content:[{type:'text',text:JSON.stringify({ok:true,preparedPlans:[{op:'create',id:p.id}]})}]}}}];
 return {...f,t,p,events,sourceEvents:new Map([[sessionId,events]]),link:{planId:p.id,ownerTaskId:t.id,roundId,sessionId,promptSeq:10,finishSeq:20,reviewedOriginalGoal:goal}};
}

test('legacy derived plans inherit only an operator-selected exact original source through owned prompt and successful finish evidence',()=>{
 const f=legacyDerived(),before=structuredClone(f.l),proposal=temporal.previewTemporalRepair(f.l,{now:LATER,derivedPlans:[f.link],sourceEvents:f.sourceEvents});
 assert.equal(proposal.changes.length,1);assert.equal(proposal.changes[0].kind,'plan-origin');temporal.applyTemporalRepair(f.l,proposal,{sourceEvents:f.sourceEvents});assert.equal(f.p.originTaskId,f.t.id);assert.equal(f.p.timeScope.day,'2026-11-29');assert.equal(f.p.originProof.finish.callId,'original-finish');
 assert.deepEqual(f.p.sourceEvidenceIds,before.plans[0].sourceEvidenceIds);assert.deepEqual(f.l.journal,before.journal);assert.deepEqual(f.l.plans[1],before.plans[1]);normalizePlanTriggers(f.l,{now:LATER});assert.equal(f.p.status,'blocked');assert.equal(f.p.scheduleIssue.code,'past-owner-time-scope');assert.equal(f.l.plans[1].status,'active');
});

test('a theme word, a different source instance, foreign prompt, failed finish or changed source cannot authorize legacy inheritance',()=>{
 for(const change of [f=>f.link.reviewedOriginalGoal='同主题但不是原goal',f=>f.events[0].data.source.kind='user',f=>f.events[0].data.content[0].text=f.events[0].data.content[0].text.replace(String(START),String(START+1)),f=>f.events[1].data.arguments='{"plans":[{"goal":"新安排去普通钓鱼"}]}',f=>f.events[2].data.message.content[0].text='{"ok":false}',f=>f.l.contextWindow.windows=[],f=>f.l.planHistory[0].roundId='different-round']){
  const f=legacyDerived();change(f);assert.throws(()=>temporal.previewTemporalRepair(f.l,{now:LATER,derivedPlans:[f.link],sourceEvents:f.sourceEvents}),/原|来源|派生|正式|快照/);
 }
 const f=legacyDerived(),proposal=temporal.previewTemporalRepair(f.l,{now:LATER,derivedPlans:[f.link],sourceEvents:f.sourceEvents}),before=structuredClone(f.l);f.events[2].data.message.content[0].text='{"ok":false}';assert.throws(()=>temporal.applyTemporalRepair(f.l,proposal,{sourceEvents:f.sourceEvents}),/回执/);assert.deepEqual(f.l,before);
 const unrelated=legacyDerived(),packet=JSON.parse(unrelated.events[0].data.content[0].text.slice('完整交接快照（当前任务）：'.length));packet.currentRound.events=['independent-work'];unrelated.events[0].data.content[0].text='完整交接快照（当前任务）：'+JSON.stringify(packet);assert.throws(()=>temporal.previewTemporalRepair(unrelated.l,{now:LATER,derivedPlans:[unrelated.link],sourceEvents:unrelated.sourceEvents}),/selected|直接|原goal|关联/);
});

function pollutedStage(){
 const f=fixture(),t=f.turn(),id='independent-work',clean={goal:'合成班次后核对能否继续打工',reason:'真实工作目的',nextStep:'看当前工钱与身体决定下一班',trigger:'当前真实现场'},now=LATER+10000;
 f.l.plans=[{id,revision:8,originalGoal:clean.goal,goal:'合成工作后去钓鱼大赛',reason:'旧赛事附加要求',nextStep:'到家后去钓鱼大赛',trigger:'到家',status:'active',nextAt:LATER+99999,steps:[{tool:'world_do',arguments:{id:'work'}}],receipts:['real-work'],progress:'已有真实工作进展',updatedAt:LATER+7000}];
 const patch1={nextStep:'休息后去钓鱼大赛',status:'pending'},patch2={goal:f.l.plans[0].goal,reason:f.l.plans[0].reason,nextStep:f.l.plans[0].nextStep,trigger:'到家',status:'active'},sourceEvents=new Map(),updates=[];
 f.l.planHistory=[];f.l.costs.rounds=[];f.l.contextWindow={windows:[]};f.l.journal=[{id:'unknown-real',tool:'mcp__fish-world__world_do',args:'{"id":"other"}',status:'uncertain',result:'timeout'}];
 for(const [i,patch,fromRevision,toRevision,before]of [[0,patch1,4,5,{...clean,revision:4}],[1,patch2,7,8,{...clean,nextStep:patch1.nextStep,revision:7}]]){
  const roundId='pollution-round-'+i,sessionId='owned-pollution-'+i,start=LATER+i*4000,key='pollution-key-'+i;
  f.l.planHistory.push({op:'update',id,roundId,fromRevision,toRevision,at:start+3000,before,patch});f.l.costs.rounds.push({roundId,sessionId,windowId:key,planId:id,at:start});f.l.contextWindow.windows.push({key,sessionId,at:start});f.l.journal.push({type:'round',id:roundId,status:'completed',at:start+3000});
  const events=[{type:'user/message',seq:10,time:start+1000,data:{source:{kind:'aurabot'},content:[{type:'text',text:'完整交接快照（当前任务）：'+JSON.stringify({schema:2,identity:who,currentRound:{id:roundId,events:[id]},ownerTasks:[structuredClone(t)]})}]}},{type:'tool/call',seq:20,time:start+2000,data:{name:'fish_life_finish',callId:'polluting-finish-'+i,arguments:JSON.stringify({planChanges:[{op:'update',id,expectedRevision:fromRevision,patch}]})}},{type:'tool/result',seq:21,time:start+2200,data:{message:{toolCallId:'polluting-finish-'+i,isError:false,content:[{type:'text',text:JSON.stringify({ok:true,preparedPlans:[{op:'update',id,revision:fromRevision}]})}]}}}];sourceEvents.set(sessionId,events);updates.push({roundId,sessionId,promptSeq:10,finishSeq:20,fromRevision,toRevision});
 }
 return {...f,id,t,clean,now,sourceEvents,input:{planId:id,expectedRevision:8,sourceTaskId:t.id,sourceAnchor:'钓鱼大赛',updates}};
}

test('a stage correction derives only four pure-work narrative fields from proved pre-pollution history and preserves execution state',()=>{
 const f=pollutedStage(),before=structuredClone(f.l),proposal=temporal.previewStageCorrection(f.l,f.input,{now:f.now,sourceEvents:f.sourceEvents});assert.deepEqual(f.l,before);assert.deepEqual(proposal.patch,f.clean);
 const result=temporal.applyStageCorrection(f.l,proposal,{now:f.now,sourceEvents:f.sourceEvents});assert.equal(result.changed,1);const p=f.l.plans[0];for(const field of Object.keys(f.clean))assert.equal(p[field],f.clean[field]);
 for(const key of ['status','nextAt','steps','receipts','progress','originalGoal'])assert.deepEqual(p[key],before.plans[0][key]);for(const key of ['journal','queue','outbox','days','controls','ownerTasks'])assert.deepEqual(f.l[key],before[key]);assert.deepEqual(f.l.planHistory.slice(0,2),before.planHistory);assert.equal(p.revision,9);assert.equal(temporal.applyStageCorrection(f.l,proposal,{now:f.now,sourceEvents:f.sourceEvents}).repeated,true);
});

test('stage correction rejects freeform patches, stale current revisions, a changed source and an unrelated old task in a snapshot',()=>{
 for(const change of [f=>f.input.patch={goal:'任意目标'},f=>f.input.expectedRevision=7,f=>f.l.planHistory[0].before.nextStep='本来就是钓鱼大赛',f=>f.sourceEvents.get('owned-pollution-1')[2].data.message.content[0].text='{"ok":false}']){const f=pollutedStage();change(f);assert.throws(()=>temporal.previewStageCorrection(f.l,f.input,{now:f.now,sourceEvents:f.sourceEvents}));}
 const f=pollutedStage(),proposal=temporal.previewStageCorrection(f.l,f.input,{now:f.now,sourceEvents:f.sourceEvents});f.l.plans[0].nextStep='主人较新的安排';const before=structuredClone(f.l);assert.throws(()=>temporal.applyStageCorrection(f.l,proposal,{now:f.now,sourceEvents:f.sourceEvents}),/变化|conflict/);assert.deepEqual(f.l,before);
});

test('stage proof accepts the existing reload trigger normalization but rejects an unrelated current trigger',()=>{
 const f=pollutedStage();f.l.plans[0].trigger='arrive';const proposal=temporal.previewStageCorrection(f.l,f.input,{now:f.now,sourceEvents:f.sourceEvents});assert.equal(proposal.patch.trigger,f.clean.trigger);
 const changed=pollutedStage();changed.l.plans[0].trigger='主人较新的时点';assert.throws(()=>temporal.previewStageCorrection(changed.l,changed.input,{now:changed.now,sourceEvents:changed.sourceEvents}),/已变化/);
});

test('formal stage maintenance re-reads both owned sessions and commits only the derived narrative correction with a private receipt',async()=>{
 const f=pollutedStage(),before=structuredClone(f.l),root=fs.mkdtempSync(path.join(process.env.THINKSTAR_TEST_TMP,'stage-api-')),file=path.join(root,'runtime.json'),routes=new Map();let reads=0;
 fs.writeFileSync(file,JSON.stringify(f.data,null,2)+'\n');const engine={l:f.l,bridge:{data:f.data,file,fatal:''},closed:false,clock:()=>f.now,cfg:{autonomy:true},change(fn){const result=fn(f.l);fs.writeFileSync(file,JSON.stringify(f.data,null,2)+'\n');return result;}};
 const api={dataDir:(...parts)=>path.join(root,...parts),route:(name,fn)=>routes.set(name,fn),core:{http:{body:async req=>req.body}},dsh:{get:name=>name==='sessionQuery'?{readSession:async id=>{reads++;return {events:structuredClone(f.sourceEvents.get(id))};}}:null}};installMaintenance(api,()=>engine,()=>true);
 const route=routes.get('/stage-correction'),preview=await route({method:'POST',body:{mode:'preview',input:f.input}});assert.equal(reads,2);assert.deepEqual(f.l,before);
 const body={mode:'apply',proposal:preview.proposal,expectedHash:preview.proposalSha256},result=await route({method:'POST',body});assert.equal(reads,4);assert.equal(result.revision,9);assert.equal(result.completionClaimed,false);assert.equal(f.l.plans[0].status,'active');assert.equal(f.l.plans[0].nextAt,before.plans[0].nextAt);assert.equal((await route({method:'POST',body})).repeated,true);
 const receipt=JSON.parse(fs.readFileSync(result.receiptPath));assert.equal(receipt.status,'applied');assert.ok(fs.existsSync(receipt.backupPath));assert.equal(receipt.completionClaimed,false);assert.deepEqual(f.l.controls,before.controls);assert.deepEqual(f.l.journal,before.journal);assert.equal(engine.maintenanceBusy,false);
});

function pendingSessionMaintenance(f){
 const root=fs.mkdtempSync(path.join(process.env.THINKSTAR_TEST_TMP,'source-wait-')),file=path.join(root,'runtime.json'),routes=new Map();let waiting;
 fs.writeFileSync(file,JSON.stringify(f.data,null,2)+'\n');
 const engine={l:f.l,bridge:{data:f.data,file,fatal:''},closed:false,clock:()=>f.now||LATER,cfg:{autonomy:true},identity:()=>who,authorized:()=>true,syncSharingPolicy(){},blocked(message){this.tickReached=message;},tickOnce:LifeEngine.prototype.tickOnce,change(fn){const result=fn(f.l);fs.writeFileSync(file,JSON.stringify(f.data,null,2)+'\n');return result;}};
 const api={dataDir:(...parts)=>path.join(root,...parts),route:(name,fn)=>routes.set(name,fn),core:{http:{body:async req=>req.body}},dsh:{get:()=>({readSession:async id=>{if(waiting){const gate=waiting;waiting=null;gate.start();await gate.wait;}return {events:structuredClone(f.sourceEvents.get(id))};}})}};
 installMaintenance(api,()=>engine,()=>true);
 return {engine,root,call:(route,body)=>routes.get(route)({method:'POST',body}),hold(){let start,release;const started=new Promise(resolve=>{start=resolve;}),wait=new Promise(resolve=>{release=resolve;});waiting={start,wait};return {started,release};}};
}
for(const [name,make,route,body]of [['temporal',legacyDerived,'/temporal-scope',f=>({mode:'preview',derivedPlans:[f.link]})],['stage',pollutedStage,'/stage-correction',f=>({mode:'preview',input:f.input})]]){
 test(`${name} source reads leave actual world guard and tick open and yield to a newly active tool`,async()=>{
  const f=make(),api=pendingSessionMaintenance(f),gate=api.hold(),pending=api.call(route,body(f));await gate.started;
  try{
   assert.equal(!!api.engine.maintenanceBusy,false);await assert.rejects(api.call(route,body(f)),/维护来源正在读取/);await LifeEngine.prototype.tick.call(api.engine);assert.equal(api.engine.tickReached,'等待有效世界身份和现状');
   assert.equal(LifeEngine.prototype.guard.call(api.engine,{name:'mcp__fish-world__world_now',arguments:{},callId:'new-normal-owner-call',agent:{session:{id:'new-owner-session'}}},false,true),undefined);assert.equal(api.engine.lock.callId,'new-normal-owner-call');
   await assert.rejects(api.call(route,body(f)),/维护|完全结束/);
  }finally{gate.release();await pending.catch(()=>{});}
  await assert.rejects(pending,/完全结束/);assert.equal(!!api.engine.maintenanceBusy,false);assert.equal(f.l.maintenanceOperations,undefined);assert.equal(fs.existsSync(path.join(api.root,'maintenance-backups')),false);
 });
 test(`${name} apply rechecks source CAS after an unlocked session read and cannot overwrite a newer source`,async()=>{
  const f=make(),api=pendingSessionMaintenance(f),preview=await api.call(route,body(f)),gate=api.hold(),pending=api.call(route,{mode:'apply',proposal:preview.proposal,expectedHash:preview.proposalSha256});await gate.started;
  try{assert.equal(!!api.engine.maintenanceBusy,false);f.l.ownerTasks.find(t=>t.id===f.t.id).source.at++;}finally{gate.release();await pending.catch(()=>{});}
  await assert.rejects(pending,/变化|来源|原主人/);assert.equal(!!api.engine.maintenanceBusy,false);assert.equal(f.l.maintenanceOperations,undefined);assert.equal(fs.existsSync(path.join(api.root,'maintenance-backups')),false);
 });
}
