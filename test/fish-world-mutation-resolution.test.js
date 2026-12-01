import test from 'node:test';
import assert from 'node:assert/strict';
import {LifeEngine} from '../extensions/aurabot/fish-world/life.mjs';
import {newLife} from '../extensions/aurabot/fish-world/state.mjs';
import {unknownWorldMutationGuard} from '../extensions/aurabot/fish-world/owner-tasks.mjs';
import {carryForward} from '../extensions/aurabot/fish-world/world-window.mjs';

const W='mcp__fish-world__world_',START=Date.parse('2026-11-28T15:07:47.716+08:00'),NOW=Date.parse('2026-12-01T20:00:00+08:00');
const who={owner:'synthetic-owner',persona:'synthetic-persona'},fishId='synthetic#1';
const SOURCE={kind:'owner',worldAuthorized:true,evidence:'events',sourceMessageId:'fresh-owner-message',turn:9};
const MENU='11-28 周六 15:07 · 晴 5°C\n你在：合成超市\n身体：合成精力\n在这里能买（world_do 填 id，count 是买几件）：\n· 大米 rice —— 20 贝一袋（10 份），合成大米（中件）';
const PURCHASE='15:08  买了 1 袋大米，花了 20 贝';
function fixture(alter=()=>{}){
 const l={...newLife(START-60000),...who,contextWindow:{version:1,base:'synthetic-base',key:'cw:current',epoch:3,completed:0,windows:[{key:'cw:old',sessionId:'session-old',at:START-60000},{key:'cw:proof',sessionId:'session-proof',at:START+120000},{key:'cw:history',sessionId:'session-history',at:START+3600000},{key:'cw:current',sessionId:'session-current',at:NOW-60000}],packet:null}};
 const row=(id,tool,result,at,sessionId,round,args={})=>({id,tool:W+tool,result,at,finishedAt:at+1000,sessionId,round,args:JSON.stringify(args),status:'confirmed',isError:false});
 // The official world_now can list nearby fish before its daily summary and
 // notifications; their position is not an authorization boundary.
 l.journal=[row('before','now',MENU,START-6000,'session-old','old-round'),{id:'unknown-rice',tool:W+'do',result:'Error: Request timed out',at:START,finishedAt:START+15324,sessionId:'session-old',round:'old-round',args:'{"id":"rice","count":1,"request_id":"original-request"}',status:'uncertain',isError:true},row('after','now','11-28 周六 15:13 · 晴 5°C\n你在：合成超市\n身体：合成精力\n这里有 2 只鱼（第 1/1 页）：\n· 合成朋友#2 —— 逛货架\n\n今天到现在：买过 1 袋大米\n\n上次看过之后：\n'+PURCHASE+'\n\n在这里能买（world_do 填 id，count 是买几件）：\n· 大米 rice —— 20 贝一袋（10 份）（你有1袋）',START+322000,'session-proof','proof-round'),row('history','history','11-26 10:40  合成旧事\n昨天 22:19  合成旧事\n'+PURCHASE+'\n—— 现在 17:23 · 在合成超市',START+8100000,'session-history','history-round',{query:'大米',limit:10})];
 l.sessionId='session-current';alter(l);
 const before=structuredClone(l),data={version:3,fishId,state:{where:{kind:'home'}},at:{state:NOW},life:l},engine=new LifeEngine({bridge:{data,change:fn=>fn(data)},clock:()=>NOW,identity:()=>who,settings:()=>({}),authorized:()=>true,host:{cancel:async()=>{},idle:async()=>true}});
 const exec=(args={id:'rice',count:1},callId='fresh-call')=>({name:W+'do',arguments:args,callId,agent:{session:{id:'session-private'}},signal:new AbortController().signal});
 const check=(e=exec(),source=SOURCE)=>unknownWorldMutationGuard(l,e,{fishId,now:NOW,source});
 return {l,data,engine,before,exec,check,unknown:l.journal.find(r=>r.id==='unknown-rice')};
}
test('a legacy purchase timeout is reconciled only from exact menu, subsequent own observation and same-day history',()=>{
 const f=fixture();assert.equal(f.l.mutationResolutions?.length,1);assert.deepEqual(f.l.journal,f.before.journal);assert.deepEqual(f.l.ownerTasks,f.before.ownerTasks);assert.deepEqual(f.l.days,f.before.days);assert.deepEqual(f.l.outbox,f.before.outbox);
 const resolution=f.l.mutationResolutions[0];assert.equal(resolution.callId,'unknown-rice');assert.equal(resolution.kind,'purchase-completed');assert.equal(resolution.fishId,fishId);assert.equal(f.unknown.status,'uncertain');assert.equal(f.check(),undefined,'a new actual owner message needs no newly required request_id');
 assert.equal(f.engine.guard(f.exec(),false,true,SOURCE),undefined);assert.equal(f.l.journal.at(-1).id,'fresh-call');assert.equal(f.l.journal.at(-1).status,'executing');
});
test('only the proved old operation is released; original call, request, round and source stay sealed',()=>{
 const f=fixture();assert.match(f.check(f.exec(undefined,'unknown-rice')),/未确认|重放|原/);assert.match(f.check(f.exec({id:'rice',request_id:'original-request'})),/未确认|重放|原/);
 for(const source of [null,{kind:'unknown'}, {...SOURCE,worldAuthorized:false},{...SOURCE,evidence:'derived'}])assert.ok(f.check(f.exec(),source));
 f.l.round={id:'old-round',sessionId:'session-private',status:'running',revision:f.l.revision,startedAt:START};assert.ok(f.check(f.exec(),{kind:'background'}));
 f.l.round={id:'new-round',sessionId:'session-private',status:'running',revision:f.l.revision,startedAt:NOW-1000};assert.equal(f.check(f.exec(),{kind:'background'}),undefined);
 const oldSource=fixture(l=>l.journal[1].privateSource={kind:'autonomy',sourceMessageId:SOURCE.sourceMessageId,turn:SOURCE.turn});assert.ok(oldSource.check());
 assert.ok(oldSource.check(oldSource.exec(),{...SOURCE,turn:SOURCE.turn+1}),'a different turn cannot reauthorize the same original message');
});
test('missing, ambiguous, foreign, stale or mismatched purchase evidence never resolves a timeout',()=>{
 const alterations=[
  l=>l.journal.splice(3,1),l=>l.journal.splice(2,1),l=>l.journal[0].result=MENU.replace('20 贝','21 贝'),
  l=>l.journal[2].result=l.journal[2].result.replace(PURCHASE,PURCHASE.replace('1 袋大米','2 袋大米')),l=>l.journal[2].result=l.journal[2].result.replace('15:08','16:08'),
  l=>l.journal[2].result=l.journal[2].result.replace(PURCHASE,PURCHASE+'\n'+PURCHASE),l=>l.journal[3].result+='\n'+PURCHASE,
  l=>l.journal[3].args='{"fish":"#99"}',l=>l.journal[2].owner='foreign',l=>l.journal[0].persona='foreign',l=>l.journal[3].fishId='other#2',
  l=>l.journal[2].at+=600000,l=>l.journal[3].at+=86400000,l=>l.contextWindow.windows.splice(1,1),
  l=>l.journal.push({...l.journal[1],id:'other-possible-purchase',at:START+1000}),l=>l.journal.push({...l.journal[1],id:'other-possible-alias',args:'{"id":"other-item"}',at:START+1000}),l=>l.journal[1].status='executing',
  l=>l.journal[1].result='POST failed without a transport outcome',l=>l.journal[0].round='other-round',l=>l.journal[0].finishedAt=START+1,
  l=>l.journal[2].result=l.journal[2].result.replace('11-28','11-29'),l=>l.journal[2].result='合成鱼说：\n'+l.journal[2].result,
  l=>l.journal[0].result=l.journal[0].result.replace('15:07','14:00'),l=>l.journal[0].result='> '+l.journal[0].result,
  l=>l.journal[2].at=NaN,l=>delete l.journal[3].at,
 ];
 for(const alter of alterations){const f=fixture(alter);assert.equal(f.l.mutationResolutions?.length||0,0,alter.toString());assert.ok(f.check(),alter.toString());}
});
test('resolution references survive JSON reload and fail closed if any original record or saved proof is altered',()=>{
 const f=fixture(),saved=structuredClone(f.l.mutationResolutions);assert.equal(saved?.length,1);
 const again=fixture(l=>Object.assign(l,JSON.parse(JSON.stringify(f.l))));assert.deepEqual(again.l.mutationResolutions,saved);assert.equal(again.check(),undefined);
 for(const alter of [l=>l.journal[0].result+='\nchanged',l=>l.journal[1].result+=' changed',l=>l.journal[2].result+='\nchanged',l=>l.journal[3].result+='\nchanged',l=>l.mutationResolutions[0].proofSha256='tampered',l=>l.mutationResolutions[0].fishId='other#2']){
  const copy=fixture(l=>{Object.assign(l,JSON.parse(JSON.stringify(f.l)));alter(l);});assert.equal(copy.l.mutationResolutions.length,1);assert.ok(copy.check(),alter.toString());
 }
});
test('handoffs cite proved outcomes without telling the model to recover or replay the original purchase',()=>{
 const f=fixture(),packet=carryForward(f.engine,who,NOW);assert.equal(packet.unconfirmed.some(x=>x.id==='unknown-rice'),false);assert.equal(packet.resolvedMutationOutcomes?.length,1);assert.equal(packet.resolvedMutationOutcomes[0].callId,'unknown-rice');assert.equal(packet.resolvedMutationOutcomes[0].originalStatus,'uncertain');assert.equal(packet.resolvedMutationOutcomes[0].noReplay,true);
 assert.equal(f.l.journal[1].status,'uncertain');assert.equal(f.l.recovery,false);
});
