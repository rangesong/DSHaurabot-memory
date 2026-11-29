import test from 'node:test';import assert from 'node:assert/strict';
import {planActivityGuard} from '../extensions/aurabot/fish-world/plan-activity.mjs';
import {LifeEngine} from '../extensions/aurabot/fish-world/life.mjs';
import {newLife} from '../extensions/aurabot/fish-world/state.mjs';
import {executeSequencedAction,noteActionSessionEvent} from '../extensions/aurabot/fish-world/action-sequence.mjs';
const now=Date.parse('2026-11-26T12:32:00+08:00'),W='mcp__fish-world__world_';
const trip={at:{state:now},state:{where:{kind:'trip',to:{id:'home'},arrive:'2026-11-26T13:41:00+08:00'},doing:null}};
test('a second ordinary plan cannot reverse a confirmed journey before arrival',()=>{
  const snapshot=JSON.stringify(trip);
  for(const kind of ['plan','idle'])assert.match(planActivityGuard(trip,{kind},W+'go',{place:'workplace'},now),/真实到达/);
  assert.equal(JSON.stringify(trip),snapshot);
  const arrived={...trip,state:{where:{kind:'home'},doing:null}};
  assert.equal(planActivityGuard(arrived,{kind:'plan'},W+'go',{place:'workplace'},now),undefined);
});
test('the world decides which actions can interrupt or accompany a current activity',()=>{
  for(const doing of [{name:'睡觉',until:'18:00'},{name:'休息',until:'13:00'},{name:'喝茶',until:'12:50'},{name:'做饭',until:'13:10'},{name:'打零工',until:'13:30'},{name:'未知合成活动'}]){
    const data={at:{state:now},state:{where:{kind:'place'},doing}},before=structuredClone(data);
    for(const kind of ['plan','idle'])for(const [tool,args] of [['do',{id:'wake'}],['do',{id:'task-4'}],['do',{id:'synthetic-action'}],['go',{place:'home'}]]){
      assert.equal(planActivityGuard(data,{kind},W+tool,args,now),undefined,JSON.stringify({doing,kind,tool,args}));
    }
    assert.deepEqual(data,before);
  }
});
test('a wake option in the current sleeping status passes the full automatic action pipeline once',async()=>{
  const text=['11-26 周四 12:32 · 晴 6°C','你在：家 · 客厅','在做：睡觉（起床 world_do 填 wake）','身体：合成饱食 · 合成精力','','这里能做：休息 rest'].join('\n');
  const data={fishId:'synthetic#1',at:{state:now},state:{where:{kind:'home'},doing:{name:'睡觉',until:'18:00'}},life:newLife(now)};
  const engine=new LifeEngine({bridge:{data,change:fn=>fn(data)},host:{},clock:()=>now});
  const agent={session:{id:'synthetic-wake-session'}},signal=new AbortController().signal,trace=[];
  engine.l.round={id:'synthetic-wake-round',kind:'plan',sessionId:agent.session.id,status:'running',revision:engine.l.revision,priority:3,calls:0,startedAt:now,receipts:[],observation:'',identityConfirmed:false};
  const definitions=['now','profile','say','do'].map(name=>({name:W+name}));
  const tools={definitions:()=>definitions,selectExecutor:()=>({describe:schemas=>({schemas})}),async execute(batch){
    const results=[];
    for(const call of batch.calls){
      const exec={name:call.name,callId:call.id,arguments:JSON.parse(call.arguments),agent,signal};
      trace.push({name:exec.name,args:exec.arguments});
      assert.equal(engine.guard(exec,true,false),undefined);
      const result={isError:false,content:[{type:'text',text:exec.name===W+'now'?text:exec.name===W+'profile'?'synthetic#1\n合成身份':'你醒了，起来了。'}]};
      engine.result(exec,result);results.push({callId:call.id,result});
    }
    return {results};
  }};
  const exec={agent,signal,callId:'synthetic-wake-parent'},input={tool:W+'do',arguments:'{"id":"wake"}',category:'daily',cost:0};
  noteActionSessionEvent(engine,agent.session,{type:'tool/call',seq:1,data:{name:'fish_life_action',callId:exec.callId,turn:1,step:1}});
  const result=await executeSequencedAction({engine,tools,exec},input);
  assert.equal(result.ok,true);assert.deepEqual(trace.map(call=>call.name),[W+'now',W+'profile',W+'do']);assert.equal(trace.at(-1).args.id,'wake');
  const duplicate=await executeSequencedAction({engine,tools,exec},input);assert.equal(duplicate.reused,true);assert.equal(duplicate.receiptId,result.receiptId);assert.equal(trace.length,3);
});
test('private owner actions, trusted event work, social actions and read-only checks retain their paths',()=>{
  for(const kind of ['owner-task','owner','work','health','doorbell','message','recovery'])assert.equal(planActivityGuard(trip,{kind},W+'go',{place:'new-owner-target'},now),undefined);
  for(const name of ['now','profile','history','find','say','friends','update'])assert.equal(planActivityGuard(trip,{kind:'plan'},W+name,{},now),undefined);
  assert.equal(planActivityGuard({...trip,at:{state:now-180001}},{kind:'plan'},W+'go',{},now),undefined);
});
test('the real engine rejects a conflicting background route before journaling or spending but permits private routes',()=>{
  const data={...structuredClone(trip),fishId:'fixture#1',life:newLife(now)};
  const bridge={data,change:fn=>fn(data)},engine=new LifeEngine({bridge,host:{},clock:()=>now});
  engine.l.round={id:'r',kind:'plan',sessionId:'bg',status:'running',revision:engine.l.revision,priority:3,calls:0,startedAt:now,receipts:[],observation:'fixture',identityConfirmed:true};
  const exec={name:W+'go',arguments:{place:'workplace'},agent:{session:{id:'bg'}},callId:'blocked-route'};
  assert.match(engine.guard(exec,true,false),/真实到达/);
  assert.equal(engine.l.journal.length,0);assert.deepEqual(engine.l.days,{});assert.equal(engine.l.round.calls,0);
  engine.l.round=null;
  engine.ownerTurn('你出门打工去',{sessionId:'private',turnToken:1});
  assert.equal(engine.guard({...exec,agent:{session:{id:'private'}},callId:'owner-route'},false,true),undefined);
  assert.equal(engine.l.journal.at(-1).id,'owner-route');
});
