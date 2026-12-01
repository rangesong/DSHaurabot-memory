import test from 'node:test';
import assert from 'node:assert/strict';
import {activityOutcomeProof} from '../extensions/aurabot/fish-world/activity-outcome.mjs';
import {LifeEngine} from '../extensions/aurabot/fish-world/life.mjs';
import {newLife} from '../extensions/aurabot/fish-world/state.mjs';
const W='mcp__fish-world__world_',at=Date.parse('2026-11-29T21:25:23.745+08:00'),now=Date.parse('2026-12-01T20:00:00+08:00'),fishId='synthetic#1';
function fixture(){
 const row={id:'unknown-bath',tool:W+'do',args:JSON.stringify({id:'bath',request_id:'original'}),status:'uncertain',isError:true,result:'Error: Request timed out',at,finishedAt:at+15000,round:'bath-round',sessionId:'bath-session'};
 const before={id:'before',tool:W+'now',args:'{}',status:'confirmed',isError:false,at:at-16000,finishedAt:at-15000,round:row.round,sessionId:row.sessionId,result:'11-29 周日 21:25 · 晴 6°C\n你在：家 · 厨房\n同时：做合成饭（21:54 做好）\n身体：合成状态\n\n别的房间（world_do 填那里的事就自己走过去；只过去看看，world_go 填房间名）：\n· 卫生间：热水器（洗个热水澡 bath、泡个脚 foot-soak）、洗手池（洗脸刷牙 wash-up）'};
 const profile={id:'self',tool:W+'profile',args:'{}',status:'confirmed',isError:false,at:at-3000,finishedAt:at-2000,round:row.round,sessionId:row.sessionId,result:fishId+'\n家：合成住所'};
 const after={id:'after',tool:W+'now',args:'{}',status:'confirmed',isError:false,at:at+323000,finishedAt:at+324000,round:'recovery-round',sessionId:'recovery-session',result:'11-29 周日 21:30 · 晴 6°C\n你在：家 · 卫生间\n在做：洗个热水澡（21:40 结束）\n同时：做合成饭（21:54 做好）\n身体：合成状态\n\n上次看过之后：\n21:25  开始：洗个热水澡\n\n卫生间（world_do）：\n热水器：\n  · 洗个热水澡 bath —— 15 分钟'};
 const done={id:'done',kind:'done',t:Date.parse('2026-11-29T21:40:00+08:00'),receivedAt:Date.parse('2026-11-29T21:40:04+08:00'),provenance:{trusted:true,source:'world-notify'},text:'洗个热水澡：洗完了澡，头发用毛巾包了起来'};
 const l={owner:'synthetic-owner',persona:'synthetic-persona',journal:[before,profile,row,after],queue:[done],contextWindow:{windows:[{sessionId:row.sessionId},{sessionId:after.sessionId}]}},options={now,fishId};
 return {l,row,before,profile,after,done,options,read:()=>activityOutcomeProof(l,row,options)};
}
test('a timed-out bath is proved only by its same-round menu and self identity, exact later start, and trusted completion',()=>{
 const f=fixture(),before=structuredClone(f.l),proof=f.read();
 assert.equal(proof.kind,'finite-activity');assert.equal(proof.callId,f.row.id);assert.equal(proof.fishId,fishId);assert.equal(proof.beforeCallId,'before');assert.equal(proof.afterCallId,'after');assert.equal(proof.identityCallId,'self');assert.equal(proof.doneEventId,'done');assert.equal(proof.eventAt,f.done.t);
 assert.deepEqual(f.l,before);
 assert.deepEqual(activityOutcomeProof(f.l,f.row,{...f.options,now:now+3600000}),proof,'proof is stable when checked later');
});
test('state, an ending estimate, or a completion without a matching actual start does not resolve a bath',()=>{
 for(const change of [f=>{f.l.queue=[];},f=>{f.done.provenance.trusted=false;},f=>{f.done.provenance.source='model';},f=>{f.done.text='休息：休息完了';},f=>{f.done.t+=60000;},f=>{f.after.result=f.after.result.replace('21:25  开始：洗个热水澡','21:25  状态：睡着');},f=>{f.after.result=f.after.result.replace('21:40 结束','21:41 结束');},f=>{f.done.text='洗个热水澡：中断了，没有洗完';}]){
  const f=fixture();change(f);assert.equal(f.read(),null);
 }
});
test('foreign identity, session, business date and stale before or after evidence cannot resolve the old operation',()=>{
 for(const change of [f=>{f.profile.result='other#2\n家：别处';},f=>{f.row.owner='other-owner';},f=>{f.after.persona='other-persona';},f=>{f.after.sessionId='foreign-session';},f=>{f.before.round='other-round';},f=>{f.before.result=f.before.result.replace(' bath',' bath-other');},f=>{f.before.at=at-181000;f.before.finishedAt=at-180001;},f=>{f.after.at=at+660000;f.after.finishedAt=at+661000;},f=>{f.after.result=f.after.result.replace('11-29','11-30');},f=>{f.done.receivedAt=now+1000;},f=>{f.before.result='11-29 周日 21:25 · 晴 6°C\n你在：家\n身体：合成状态\n上次看过之后：\n· 洗个热水澡 bath';}]){
  const f=fixture();change(f);assert.equal(f.read(),null);
 }
});
test('a second possible bath submission makes the outcome ambiguous while a formal rejection does not',()=>{
 for(const status of ['confirmed','uncertain','executing','failed']){
  const f=fixture();f.l.journal.splice(3,0,{...f.row,id:'other-bath',at:at+60000,finishedAt:at+61000,status,result:status==='failed'?'Error: Request timed out':'好的，开始了。'});assert.equal(f.read(),null);
 }
 const f=fixture();f.l.journal.splice(3,0,{...f.row,id:'rejected',at:at+60000,finishedAt:at+61000,status:'failed',result:'Error: [E_RULE] 现在不能洗澡'});assert.ok(f.read());
});
test('a prior contender in the same business minute cannot lend its start to this timed-out request',()=>{
 const f=fixture();f.l.journal.splice(2,0,{...f.row,id:'prior-bath',at:at-1000,finishedAt:at-500,status:'uncertain'});assert.equal(f.read(),null);
 const foreign=fixture();foreign.l.contextWindow.windows=foreign.l.contextWindow.windows.filter(window=>window.sessionId!==foreign.row.sessionId);assert.equal(foreign.read(),null,'an origin cannot establish module ownership by matching itself');
});
test('the helper remains limited to the exact supported bath protocol and tracks dependency hashes',()=>{
 for(const change of [f=>{f.row.args='{"id":"rest"}';},f=>{f.row.args='{"id":"bath","count":2}';},f=>{f.row.status='confirmed';},f=>{f.row.result='Error: [E_RULE] 现在不能洗澡';},f=>{f.profile.args='{"fish":"#2"}';}]){const f=fixture();change(f);assert.equal(f.read(),null);}
 const f=fixture(),proof=f.read();assert.match(proof.originalSha256,/^[a-f0-9]{64}$/);assert.match(proof.doneSha256,/^[a-f0-9]{64}$/);f.done.text+='。';assert.notDeepEqual(f.read(),proof);
});
test('a newly received trusted completion is reconciled by the next owner action without changing the original timeout',()=>{
 const f=fixture(),original=JSON.stringify(f.row);f.l.queue=[];
 const data={fishId,state:{where:{kind:'home'}},at:{state:now},life:{...newLife(now),...f.l}},engine=new LifeEngine({bridge:{data,change:fn=>fn(data)},host:{cancel:async()=>{}},clock:()=>now,identity:()=>({owner:f.l.owner,persona:f.l.persona})});
 assert.equal(engine.l.mutationResolutions?.some(resolution=>resolution.callId===f.row.id)||false,false);
 engine.l.queue.push(f.done);
 const exec={name:W+'do',arguments:{id:'bath'},callId:'new-owner-bath',agent:{session:{id:'new-owner-private'}},signal:new AbortController().signal};
 assert.equal(engine.guard(exec,false,true,{kind:'owner',worldAuthorized:true,evidence:'events',sourceMessageId:'new-owner',turn:2}),undefined);
 assert.equal(engine.l.mutationResolutions.find(resolution=>resolution.callId===f.row.id)?.kind,'finite-activity');
 assert.equal(JSON.stringify(engine.l.journal.find(row=>row.id===f.row.id)),original);
});
