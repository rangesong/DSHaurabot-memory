import test from 'node:test';
import assert from 'node:assert/strict';
import {knownWorldRejection} from '../extensions/aurabot/fish-world/tool-output.mjs';
import {unknownWorldMutationGuard} from '../extensions/aurabot/fish-world/owner-tasks.mjs';

const W='mcp__fish-world__world_',sessionId='synthetic-rejection-session';
const cases=[
 {name:'say',args:{fish:'合成店主',text:'合成问候'},result:'要写编号：名字#编号，或者只写 #编号。没有叫「合成店主」的鱼',footer:'—— 现在 12:08 · 在合成超市 · 在做：在合成超市打零工（13:04 下班；处理了 1 件活，没顾上 0 件）',field:'fish',different:'另一个合成店主'},
 {name:'go',args:{place:'synthetic-market'},result:'没有 id 叫「synthetic-market」的地点。你是不是想找：合成菜市场 synthetic-new-market、合成夜市 synthetic-night-market',footer:'—— 现在 17:24 · 在家',field:'place',different:'synthetic-other-market'},
 {name:'do',args:{id:'buy-1234-dish-5678',count:2},result:'这里没有 #1234 的摊。摊在 world_now 的「摆摊」里',footer:'—— 现在 22:15 · 在合成市集 · 在做：在市集里慢慢逛一圈',field:'id',different:'buy-11234-dish-5678'},
 {name:'do',args:{id:'eat-dish'},result:'没有能吃的「dish」。现在能吃的：合成白米饭（好吃） eat-dish-18622、eat-dish-18623',footer:'—— 现在 20:32 · 在家 · 在做：听广播',field:'id',different:'eat-other-dish'},
 {name:'do',args:{id:'cook-synthetic'},result:'没有 cook-synthetic 这道菜。会做的菜在家 world_now 的「做饭」里，id 是 cook- 加菜的 id',footer:'—— 现在 22:50 · 在家 · 同时：做合成白米饭（22:51 做好）',field:'id',different:'cook-synthetic-other'},
];
const rowFor=(entry,patch={})=>({id:'synthetic-rejected-call',sessionId,tool:W+entry.name,args:JSON.stringify(entry.args),status:'failed',isError:true,result:'Error: [E_UNKNOWN] '+entry.result+'\n'+entry.footer,...patch});

for(const entry of cases)test('the exact '+entry.name+' target rejection proves no execution: '+entry.field+'='+entry.args[entry.field],()=>{
 const row=rowFor(entry),before=structuredClone(row);
 assert.equal(knownWorldRejection(row),true);
 assert.equal(knownWorldRejection({...row,args:structuredClone(entry.args)}),true);
 assert.equal(knownWorldRejection({...row,result:row.result.split('\n')[0]}),true);
 assert.deepEqual(row,before,'classification preserves the original journal');
});

test('only one complete official status footer may follow the target rejection',()=>{
 for(const entry of cases){
  const first='Error: [E_UNKNOWN] '+entry.result;
  assert.equal(knownWorldRejection(rowFor(entry,{result:first+'\r\n'+entry.footer})),true);
  for(const footer of [
   '—— 现在 25:08 · 在家',
   '—— 现在 12:60 · 在家',
   '现在 12:08 · 在家',
   '> '+entry.footer,
   entry.footer+'\n'+entry.footer,
   '—— 现在 12:08 · 在家 · 描述：合成内容',
   '—— 现在 12:08 · 在家 · 你买了 1 份合成菜，花了 2 贝。',
   '—— 现在 12:08 · 在家 · 在做：听广播；你买了 1 份合成菜，花了 2 贝。',
  ])assert.equal(knownWorldRejection(rowFor(entry,{result:first+'\n'+footer})),false,footer);
 }
});

test('each rejection must match its own exact supplied target and world tool',()=>{
 for(const entry of cases){
  for(const value of [entry.different,'',null,[entry.args[entry.field]],{},123,true])assert.equal(knownWorldRejection(rowFor(entry,{args:JSON.stringify({...entry.args,[entry.field]:value})})),false,JSON.stringify({entry,value}));
  assert.equal(knownWorldRejection(rowFor(entry,{args:'{}'})),false);
  for(const args of [undefined,null,'not-json','[]','null'])assert.equal(knownWorldRejection(rowFor(entry,{args})),false);
  for(const name of ['now','profile','history','find','guide','update','friends',...['go','do','say'].filter(name=>name!==entry.name)])assert.equal(knownWorldRejection(rowFor(entry,{tool:W+name})),false);
 }
});

test('uncertain, executing and successful calls do not become known failures',()=>{
 for(const entry of cases){
  for(const status of ['uncertain','executing','confirmed'])assert.equal(knownWorldRejection(rowFor(entry,{status})),false);
  assert.equal(knownWorldRejection(rowFor(entry,{isError:false})),false);
 }
});

test('transport failures, quoted errors and mixed executable results retain their unknown seal',()=>{
 for(const entry of cases){
  const row=rowFor(entry);
  for(const result of ['> '+row.result,'资料如下：\n'+row.result,row.result+'\n好的，你买了 1 份合成菜，花了 2 贝。',row.result+'；然后动作成功',...['timeout','timed out','aborted','not connected','ECONNRESET','超时'].map(reason=>row.result+'\n'+reason)])assert.equal(knownWorldRejection({...row,result}),false,result);
 }
});

test('target hints must retain the concrete verified rejection protocol',()=>{
 for(const entry of cases){
  assert.equal(knownWorldRejection(rowFor(entry,{result:'Error: [E_UNKNOWN] '+entry.result.split('。')[0]+'。'})),false);
 }
 for(const result of [
  '没有 id 叫「synthetic-market」的地点。你是不是想找：',
  '没有 id 叫「synthetic-market」的地点。你是不是想找：随便去一个地方',
  '没有能吃的「dish」。现在能吃的：',
  '没有能吃的「dish」。现在能吃的：菜单尚未查到',
 ])assert.equal(knownWorldRejection(rowFor(result.startsWith('没有 id')?cases[1]:cases[3],{result:'Error: [E_UNKNOWN] '+result})),false);
});

test('known target rejections release only their old false replay lock without changing evidence',()=>{
 for(const entry of cases){
  const row=rowFor(entry),life={owner:'synthetic-owner',persona:'synthetic-persona',journal:[row],ownerTasks:[]},exec={name:row.tool,arguments:structuredClone(entry.args),agent:{session:{id:sessionId}}},before=structuredClone(life);
  assert.equal(unknownWorldMutationGuard(life,exec),undefined);
  assert.deepEqual(life,before);
  life.journal.push({...row,id:'synthetic-real-unknown',status:'uncertain',result:'Request timed out'});
  assert.match(unknownWorldMutationGuard(life,exec),/未确认/);
 }
});
