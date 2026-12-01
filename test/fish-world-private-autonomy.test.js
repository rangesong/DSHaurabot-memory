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
