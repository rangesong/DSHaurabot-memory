import test from 'node:test';
import assert from 'node:assert/strict';
import {LifeEngine,mutating} from '../extensions/aurabot/fish-world/life.mjs';
import {newLife,budget} from '../extensions/aurabot/fish-world/state.mjs';
const W='mcp__fish-world__world_',at=Date.parse('2026-11-29T15:00:00+08:00');
const who={owner:'synthetic-owner',persona:'synthetic-persona'},source={kind:'autonomy',worldAuthorized:true,evidence:'events',turn:3,sourceMessageId:'synthetic-prompt'};
function base(settings={}){
 const data={fishId:'synthetic#1',state:{where:{kind:'home'}},at:{state:at},life:{...newLife(at),...who}},engine=new LifeEngine({bridge:{data,change:fn=>fn(data)},host:{cancel:async()=>{}},identity:()=>who,clock:()=>at,settings:()=>settings});
 const agent={session:{id:'synthetic-private'}},signal=new AbortController().signal;
 return {data,engine,agent,signal,exec:(name,args={},id='synthetic-call')=>({name:W+name,arguments:args,callId:id,agent,signal})};
}
test('private autonomy requires a program proof while an actual owner retains its existing manual path',()=>{
 const f=base({singleSpend:0,dailySpend:0}),exec=f.exec('do',{id:'buy-synthetic'});
 assert.match(f.engine.guard(exec,false,true,source),/自主.*核对/);
 assert.equal(f.engine.l.journal.length,0);
 assert.equal(f.engine.guard(exec,false,true,{...source,kind:'owner'}),undefined);
});
async function fixture(settings={},options={}){
 const f=base(settings),{createPrivateAutonomy}=await import('../extensions/aurabot/fish-world/private-autonomy.mjs');
 const state={source:{...source},profile:options.profile??'synthetic#1\n家：合成住所',now:options.now??['11-29 周日 15:00 · 晴 6°C','你在：合成菜园','身体：合成精力','· 浇水 water','· 坐下 sit','在这里能买（world_do 填 id，count 是买几件）：','· 合成米 synthetic-rice 3 贝一袋（每袋5份）'].join('\n')},trace=[];
 let helper;
 const tools={async execute(batch){const results=[];for(const call of batch.calls){
  const exec={name:call.name,arguments:JSON.parse(call.arguments),callId:call.id,agent:f.agent,signal:f.signal};
  await helper.prepare(exec);const ctx={...state.source,...mutating(exec.name,exec.arguments)?{autonomy:helper.cost(exec,state.source)}:{}};
  const denial=f.engine.guard(exec,false,true,ctx);assert.equal(denial,undefined);trace.push(exec);
  const result={content:[{type:'text',text:exec.name===W+'now'?state.now:exec.name===W+'profile'?state.profile:exec.name===W+'go'&&!exec.arguments.by?'去合成菜园有 2 种走法，world_go 时 by 填其中一个：\n· 公交 bus —— 15 分钟，车费 4 贝\n· 步行 walk —— 30 分钟':'好的，已执行合成动作。'}],isError:false};f.engine.result(exec,result);results.push({callId:call.id,result});
 }return {results};}};
 helper=createPrivateAutonomy({getEngine:()=>f.engine,tools,getContext:()=>state.source});
 async function act(name,args={},id='parent'){
  const exec=f.exec(name,args,id);await helper.prepare(exec);const approved=helper.cost(exec,state.source),denial=f.engine.guard(exec,false,true,{...state.source,autonomy:approved});
  return {exec,approved,denial};
 }
 return {...f,helper,state,trace,act};
}
test('an ordinary autonomous action automatically obtains this turn observation and exact self identity',async()=>{
 const f=await fixture(),r=await f.act('do',{id:'water'});
 assert.equal(r.denial,undefined);assert.deepEqual(f.trace.map(e=>e.name),[W+'now',W+'profile']);assert.equal(r.approved.cost,0);
 const row=f.engine.l.journal.at(-1);assert.equal(row.privateSource.sourceMessageId,source.sourceMessageId);assert.equal(row.ownerOrigin,undefined);
 f.engine.result(r.exec,{isError:false,content:[{type:'text',text:'好的，合成浇水成功。'}]});
 const next=await f.act('do',{id:'sit'},'next');assert.equal(next.denial,undefined);assert.equal(f.trace.filter(e=>e.name===W+'profile').length,1);assert.equal(f.trace.filter(e=>e.name===W+'now').length,2,'successful mutations require a fresh following observation');
});
test('autonomous purchases reserve the exact price per item and remain within configured limits',async()=>{
 const f=await fixture({singleSpend:10,dailySpend:10}),r=await f.act('do',{id:'synthetic-rice',count:2});assert.equal(r.denial,undefined);assert.equal(r.approved.cost,6);assert.equal(budget(f.engine.l,at).spend,6);
 f.engine.result(r.exec,{isError:false,content:[{type:'text',text:'好的，你买了合成米，花了6贝。'}]});
 await assert.rejects(()=>f.act('do',{id:'synthetic-rice',count:3},'second'),/消费预算/);assert.equal(budget(f.engine.l,at).spend,6);
 const low=await fixture({singleSpend:5});await assert.rejects(()=>low.act('do',{id:'synthetic-rice',count:2}),/消费预算/);assert.equal(low.engine.l.journal.filter(j=>j.tool===W+'do').length,0);
});
test('wrong fish and changed current input cannot authorize private autonomy',async()=>{
 const wrong=await fixture({}, {profile:'other#2\n家：其它住所'});await assert.rejects(()=>wrong.act('do',{id:'water'}),/本鱼身份/);assert.equal(wrong.engine.l.journal.filter(j=>j.tool===W+'do').length,0);
 const f=await fixture(),exec=f.exec('do',{id:'water'});await f.helper.prepare(exec);f.state.source={...source,sourceMessageId:'new-prompt',turn:4};assert.throws(()=>f.helper.cost(exec,f.state.source),/来源|失效/);
});
test('paid transport gets its exact current route preview and reserves the original fare automatically',async()=>{
 const f=await fixture({singleSpend:10,dailySpend:10}),r=await f.act('go',{place:'synthetic-garden',by:'bus'});
 assert.equal(r.denial,undefined);assert.equal(r.approved.cost,4);assert.equal(budget(f.engine.l,at).spend,4);assert.deepEqual(f.trace.map(e=>[e.name,e.arguments]),[[W+'now',{}],[W+'profile',{}],[W+'go',{place:'synthetic-garden'}]]);
});
test('autonomy cannot bypass disabled gift, stock or identity-change permissions',async()=>{
 for(const [name,args,pattern]of [['say',{fish:'#2',text:'合成',give:'synthetic-item'},/自主范围/],['do',{id:'stock-buy'},/自主范围/],['update',{name:'changed'},/身份|外貌/]]){
  const f=await fixture({}, {now:'11-29 周日 15:00 · 晴 6°C\n你在：合成菜园\n身体：合成精力\n· 股票买入 stock-buy\n· 合成朋友 #2'});
  await assert.rejects(()=>f.act(name,args),pattern);assert.equal(f.engine.l.journal.filter(j=>j.tool===W+name).length,0);
 }
});
test('changing request identifiers cannot replay a confirmed or uncertain autonomous action',async()=>{
 for(const uncertain of [false,true]){
  const f=await fixture(),first=await f.act('do',{id:'water',request_id:'first'});
  f.engine.result(first.exec,{isError:uncertain,content:[{type:'text',text:uncertain?'Request timed out':'好的，合成浇水成功。'}]});
  await assert.rejects(()=>f.act('do',{id:'water',request_id:'different'},'different-call'),/禁止.*重复/);
  assert.equal(f.engine.l.journal.filter(row=>row.tool===W+'do').length,1);
 }
});
test('the guard rechecks spending limits after preparation and autonomous receipts do not borrow owner tasks',async()=>{
 const f=await fixture({singleSpend:10,dailySpend:10}),exec=f.exec('do',{id:'synthetic-rice',count:2});await f.helper.prepare(exec);const permit=f.helper.cost(exec,f.state.source);
 budget(f.engine.l,at).spend=8;assert.match(f.engine.guard(exec,false,true,{...source,autonomy:permit}),/消费预算/);assert.equal(f.engine.l.journal.filter(j=>j.tool===W+'do').length,0);
});

test('private autonomy accepts the native dashed rice quote while preserving quantity, budget and replay checks',async()=>{
 const now='11-29 周日 15:00 · 晴 6°C\n你在：合成超市\n身体：合成精力\n在这里能买（world_do 填 id，count 是买几件）：\n· 大米 rice —— 20 贝一袋（10 份），东北大米（中件）';
 const f=await fixture({singleSpend:40,dailySpend:40},{now}),first=await f.act('do',{id:'rice',count:2});assert.equal(first.denial,undefined);assert.equal(first.approved.cost,40);assert.equal(budget(f.engine.l,at).spend,40);
 f.engine.result(first.exec,{isError:false,content:[{type:'text',text:'好的，你买了合成大米，花了40贝。'}]});await assert.rejects(()=>f.act('do',{id:'rice',count:2,request_id:'different'},'different-call'),/禁止.*重复/);
 const limited=await fixture({singleSpend:19},{now});await assert.rejects(()=>limited.act('do',{id:'rice',count:1}),/消费预算/);assert.equal(limited.engine.l.journal.filter(row=>row.tool===W+'do').length,0);
});

const spoiledHome=['11-29 周日 15:00 · 晴 6°C','你在：家 · 厨房','你的家（合成住所）· 不要的东西 world_do 填 throw- 加 id 扔掉，count 是扔几件','你的食材（做饭用）：鸡蛋 egg 5 个（坏了）、大米 rice 1 袋'].join('\n');
function oldDiscard(f,overrides={}){
 const row={id:'old-egg-call',tool:W+'do',args:'{"id":"throw-egg","count":5,"request_id":"old-egg-request"}',status:'failed',isError:true,result:'Error: Error POSTing to endpoint: ',at:at-3600000,finishedAt:at-3595000,sessionId:f.agent.session.id,round:null,privateSource:{...source,sourceMessageId:'old-prompt',turn:2},fishId:f.data.fishId,...who,...overrides};
 f.engine.l.journal.push(row);return row;
}
test('private autonomy accepts the original spoiled-food template without inventing a live round or receipt',async()=>{
 const f=await fixture({}, {now:spoiledHome}),r=await f.act('do',{id:'throw-egg',count:2});
 assert.equal(r.denial,undefined);assert.equal(r.approved.cost,0);assert.equal(r.approved.evidence,spoiledHome.split('\n').at(-1));
 assert.equal(f.engine.l.round,null);assert.deepEqual(f.trace.map(e=>e.name),[W+'now',W+'profile']);
 assert.ok(f.engine.l.journal.every(row=>row.round===null));assert.equal(f.engine.l.journal.filter(row=>row.tool===W+'do').length,1);
});
test('a new source may discard freshly observed remaining spoiled eggs without resolving or replaying the old unknown result',async()=>{
 const f=await fixture({}, {now:spoiledHome}),old=oldDiscard(f),before=structuredClone(old),r=await f.act('do',{id:'throw-egg',count:2,request_id:'new-egg-request'});
 assert.equal(r.denial,undefined);assert.deepEqual(old,before);assert.equal(f.engine.l.mutationResolutions?.length||0,0);
 f.engine.result(r.exec,{isError:true,content:[{type:'text',text:'Error: Error POSTing to endpoint: '}]});
 f.state.source={...source,sourceMessageId:'next-prompt',turn:4};f.engine.clock=()=>at+60000;
 const again=await f.act('do',{id:'throw-egg',count:1,request_id:'third-request'},'third-call');
 assert.match(again.denial,/未确认|重放/,'a second unknown cannot start an unlimited retry chain');
 assert.equal(f.engine.l.journal.filter(row=>row.tool===W+'do').length,2);assert.deepEqual(old,before);
});
test('a current spoiled-food observation cannot release an old call, request, source or still-executing discard',async()=>{
 for(const mode of ['call','request','source','executing','future','fish']){
  const f=await fixture({}, {now:spoiledHome});
  oldDiscard(f,mode==='source'?{privateSource:{...source}}:mode==='executing'?{status:'executing'}:mode==='future'?{finishedAt:at+1}:mode==='fish'?{fishId:'other#2'}:{});
  const r=await f.act('do',{id:'throw-egg',count:1,request_id:mode==='request'?'old-egg-request':'new-request'},mode==='call'?'old-egg-call':'new-call');
  assert.match(r.denial,/未确认|重放/,mode);assert.equal(f.engine.l.journal.filter(row=>row.tool===W+'do').length,1);
 }
});
test('spoiled private discard rejects fresh, merely aging, quoted, duplicate, foreign and excessive inventory evidence',async()=>{
 const last=spoiledHome.split('\n').at(-1);
 for(const now of [spoiledHome.replace('（坏了）','（新鲜）'),spoiledHome.replace('（坏了）','（不新鲜了）'),spoiledHome.replace(last,'> '+last),spoiledHome+'\n'+last,spoiledHome.replace('家 · 厨房','合成超市'),spoiledHome.replace('、大米 rice','、另一个鸡蛋 egg 2 个（坏了）、大米 rice')]){
  const f=await fixture({}, {now});oldDiscard(f);await assert.rejects(()=>f.act('do',{id:'throw-egg',count:1}),/原行|完整 id/);assert.equal(f.engine.l.journal.filter(row=>row.tool===W+'do').length,1);
 }
 for(const args of [{id:'throw-egg-1',count:1},{id:'throw-egg',count:6},{id:'throw-egg',count:0},{id:'throw-egg',count:1.5}]){
  const f=await fixture({}, {now:spoiledHome});await assert.rejects(()=>f.act('do',args),/原行|完整 id/);assert.equal(f.engine.l.journal.filter(row=>row.tool===W+'do').length,0);
 }
});
test('the submission guard rechecks spoiled evidence after preparation against later unknown mutations',async()=>{
 const f=await fixture({}, {now:spoiledHome});oldDiscard(f);const exec=f.exec('do',{id:'throw-egg',count:1},'new-call');
 await f.helper.prepare(exec);const approved=f.helper.cost(exec,f.state.source);
 f.engine.l.journal.push({id:'later-failure',tool:W+'do',args:'{"id":"cook-fixture"}',status:'failed',isError:true,result:'Error POSTing to endpoint',at,finishedAt:at,sessionId:f.agent.session.id});
 assert.match(f.engine.guard(exec,false,true,{...source,autonomy:approved}),/未确认|现场|丢弃/);assert.equal(f.engine.l.journal.some(row=>row.id==='new-call'),false);
});
test('a failed newer private observation cannot revive an older spoiled scene at submission',async()=>{
 const f=await fixture({}, {now:spoiledHome});oldDiscard(f);const exec=f.exec('do',{id:'throw-egg',count:1},'new-call');
 await f.helper.prepare(exec);const approved=f.helper.cost(exec,f.state.source),read=f.exec('now',{},'failed-new-observation');
 assert.equal(f.engine.guard(read,false,true,f.state.source),undefined);f.engine.result(read,{isError:true,content:[{type:'text',text:'Error POSTing to endpoint'}]});
 assert.match(f.engine.guard(exec,false,true,{...source,autonomy:approved}),/未确认|现场|丢弃/);assert.equal(f.engine.l.journal.some(row=>row.id==='new-call'),false);
 const refreshed=await f.act('do',{id:'throw-egg',count:1},'refreshed-call');assert.equal(refreshed.denial,undefined);assert.equal(f.trace.filter(row=>row.name===W+'now').length,2,'failed latest observation is refreshed through the normal read path');
});
test('an actual new owner turn can clean current spoiled stock after its own real fresh reads',()=>{
 const f=base(),old=oldDiscard(f,{args:'{"id":"throw-egg","count":5}'}),before=structuredClone(old),owner={...source,kind:'owner'};
 for(const [name,text]of [['now',spoiledHome],['profile','synthetic#1\n家：合成住所']]){
  const exec=f.exec(name,{},'owner-'+name);assert.equal(f.engine.guard(exec,false,true,owner),undefined);f.engine.result(exec,{isError:false,content:[{type:'text',text}]});
 }
 assert.equal(f.engine.guard(f.exec('do',{id:'throw-egg',count:1},'owner-cleanup'),false,true,owner),undefined);
 assert.deepEqual(old,before);assert.equal(f.engine.l.mutationResolutions?.length||0,0);
});
test('an independent normal life round can clean current spoiled stock while old and read-only rounds cannot',()=>{
 for(const mode of ['new','old','readonly']){
  const f=base(),old=oldDiscard(f,{round:'old-round',privateSource:undefined}),before=structuredClone(old);
  const r=f.engine.l.round={id:mode==='old'?'old-round':'new-round',sessionId:f.agent.session.id,status:'running',revision:f.engine.l.revision,startedAt:at,readOnly:false,receipts:[],calls:0,observation:''};
  for(const [name,text]of [['now',spoiledHome],['profile','synthetic#1\n家：合成住所']]){
   const exec=f.exec(name,{},'life-'+name);assert.equal(f.engine.guard(exec,true,false),undefined);f.engine.result(exec,{isError:false,content:[{type:'text',text}]});
  }
  if(mode==='readonly')r.readOnly=true;
  const input={tool:W+'do',arguments:'{"id":"throw-egg","count":1}',cost:0,category:'daily',evidence:spoiledHome.split('\n').at(-1)},approved=f.engine.intent(input),denied=f.engine.guard(f.exec('do',approved.arguments,'life-cleanup'),true,false);
  if(mode==='new')assert.equal(denied,undefined);else assert.match(denied,/未确认|恢复|重放/);
  assert.deepEqual(old,before);assert.equal(f.engine.l.mutationResolutions?.length||0,0);
 }
});
