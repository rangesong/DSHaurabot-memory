import nodeTest from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import {createHash,randomUUID} from 'node:crypto';
import {pathToFileURL,fileURLToPath} from 'node:url';
import {extractRuntime} from './helpers/extract-host-runtime.js';
import {testRuntimeRoot,writeTestResult} from '../scripts/lib/test-workspace.js';
import {LifeEngine,WORLD} from '../extensions/aurabot/fish-world/life.mjs';
import {newLife} from '../extensions/aurabot/fish-world/state.mjs';
import {stableAgentIdle} from '../extensions/aurabot/fish-world/host-runtime.mjs';
const asar=process.env.DSH_ASAR??process.env.THINKSTAR_TEST_DSH_ASAR??'D:/DeepSeek Harness/resources/app.asar';
const nativeRoot=process.env.AURABOT_SOURCE??'D:/DSH/profiles/desktop/node_modules/dsh-aurabot-qq';
const hubFile=path.join(nativeRoot,'src/chat/hub.js');
const available=fs.existsSync(asar)&&fs.existsSync(hubFile);
const test=(name,fn)=>nodeTest(name,{skip:!available,timeout:8000},fn);
const indexFile=fileURLToPath(new URL('../extensions/aurabot/fish-world/index.mjs',import.meta.url));
const indexSource=fs.readFileSync(indexFile,'utf8');
function finishCallback(engine){
 const anchor="['summary','events','importance','facts','share'],",start=indexSource.indexOf(anchor)+anchor.length;
 const end=indexSource.indexOf('\n            })',start);
 assert.ok(start>=anchor.length&&end>start);
 const source=indexSource.slice(start,end)+'\n            }';
 assert.match(source,/exec\.concludeTurn\(\)/);
 return vm.runInNewContext('('+source+')',{engine},{filename:'actual-formal-fish-finish-callback.js'});
}
const sha=x=>createHash('sha256').update(x).digest('hex');
const proof={synthetic:true,formalIndexSha256:sha(fs.readFileSync(indexFile)),networkCalls:0,QQCalls:0,worldCalls:0,sourceHashes:{},cases:[]};
let loaded;
async function actualSdk(){
 if(!loaded)loaded=(async()=>{
  const scratch=fs.mkdtempSync(path.join(testRuntimeRoot(null),'finish-sdk-'));
  const runtime=extractRuntime(asar,scratch,['@deepseek-ai/dsh-agent-loop','@deepseek-ai/dsh-tools','@deepseek-ai/dsh-system-prompt','@deepseek-ai/dsh-agent','@deepseek-ai/dsh-session-projection']);
  const loopFile=path.join(runtime,'node_modules/@deepseek-ai/dsh-agent-loop/lib/index.js');
  proof.sourceHashes.actualAsarAgentLoop=sha(fs.readFileSync(loopFile));
  // Closed component integration: only add exports; class bodies are untouched.
  fs.appendFileSync(loopFile,'\nexport { ReactLoopAgent, inboxProjectionDefinition };\n');
  const load=(pkg,file='lib/index.js')=>import(pathToFileURL(path.join(runtime,'node_modules',pkg,file)).href);
  const [cordis,session,prompt,agent,projections,loop,pipeline]=await Promise.all([
   load('@deepseek-ai/cordis'),load('@deepseek-ai/dsh-session'),load('@deepseek-ai/dsh-system-prompt'),load('@deepseek-ai/dsh-agent'),load('@deepseek-ai/dsh-session-projection'),load('@deepseek-ai/dsh-agent-loop'),load('@deepseek-ai/dsh-tools','lib/pipeline.js')]);
  proof.sourceHashes.actualAsarToolPipeline=sha(fs.readFileSync(path.join(runtime,'node_modules/@deepseek-ai/dsh-tools/lib/pipeline.js')));
  const nativeToolFile=path.join(nativeRoot,'src/tools/tools.js');
  const nativeTools=await import(pathToFileURL(nativeToolFile).href);
  proof.sourceHashes.installedNativeDefineTool=sha(fs.readFileSync(nativeToolFile));
  return {...cordis,...session,...prompt,...agent,...projections,...loop,...pipeline,defineNativeTool:nativeTools.defineTool};
 })();return loaded;
}
const spin=async(fn,label)=>{for(let i=0;i<200;i++){if(fn())return;await new Promise(resolve=>setImmediate(resolve));}throw Error('Synthetic checkpoint not reached: '+label);};
function nativeRunHarness(agent,clock,trace){
 const text=fs.readFileSync(hubFile,'utf8'),start=text.indexOf('  async function runSystemTurn('),end=text.indexOf('\n  /**',start);
 assert.ok(start>=0&&end>start);const source=text.slice(start,end);proof.sourceHashes.installedNativeRunSystemTurn=sha(source);
 const timers=[],states=new Map(),starting=new Set(),systems=new Map();
 const context={Promise,Set,Map,Error,String,Boolean,randomUUID,Date:{now:()=>clock.now},
  systemChatId:()=> 'synthetic-system-chat',assertActive:()=>{},systemStarting:starting,systemTurns:systems,
  systemSessionCooldown:()=>null,backoffError:()=>Error('Unexpected cooldown'),SYSTEM_STUCK_GRACE_MS:60000,
  recoverSystemTurn:()=>{throw Error('Unexpected recovery');},freshSystemHistory:()=>{throw Error('Unexpected fresh history');},
  systemFailed:()=>trace.push('native-timeout-or-failure'),systemFailures:new Map(),
  agentFor:async()=>({agent,sessionId:agent.session.id}),applyModel:()=>{throw Error('Unexpected model override');},
  sessionKey:x=>x,turnState:states,replyWaits:new Set(),disposed:false,
  sourcesFor:()=>({}),withPromptCapture:(_sources,fn)=>fn(),cleanText:x=>x,currentTimeLine:()=> 'SYNTHETIC TIME',SOURCE_KIND:'aurabot',
  setTimeout:(fn,ms)=>{const timer={fn,at:clock.now+ms,cleared:false};timers.push(timer);return timer;},clearTimeout:timer=>{timer.cleared=true;}};
 const run=vm.runInNewContext('('+source+')',context,{filename:'actual-installed-runSystemTurn.js'});
 return {run,timers,states,fireDue(){for(const timer of timers)if(!timer.cleared&&timer.at<=clock.now){timer.cleared=true;timer.fn();}},
  observe(event){if(event.type!=='turn/end')return;const st=states.get(agent.session.id),sys=st?.system;if(!sys)return;st.system=null;
   trace.push('native-turn-end:'+event.data.reason.kind);if(event.data.reason.kind==='completed')sys.resolve('');else sys.reject(Error('Synthetic native end: '+event.data.reason.kind));}};
}
async function fixture(t,{candidate=true,calls=[{name:'fish_life_finish',id:'finish'}],extraTools={},afterFirst,postBlock=false,deferred=false,steer=false,start=0,readonlyRecovery=false}={}){
 const s=await actualSdk(),root=new s.Context();
 await root.plugin(s.SessionStore);await root.plugin(s.SystemPrompt,{includeHarnessIdentity:false,includeRuntimeContext:true});
 await root.plugin(s.SessionProjectionRegistry);await root.plugin(s.AgentRegistry);
 const trace=[],clock={now:Date.parse('2026-12-05T12:00:00+08:00')+start};
 const data={fishId:'synthetic#1',state:{stage:'alive',where:{kind:'home'},doing:null},at:{state:clock.now},life:{...newLife(clock.now),owner:'synthetic-owner',persona:'synthetic-persona'}};
 const bridge={data,identityReady:true,change(fn){const value=fn(data);trace.push('life-save');return value;}};
 let agent,native,modelCalls=0;const callsSeen=[],defs=new Map();
 const host={idle:async()=>{await agent.whenIdle();trace.push('stable-idle');return stableAgentIdle(agent);},cancel:async()=>{trace.push('fish-cancel');agent.cancel({kind:'user'});await agent.whenIdle();}};
 const engine=new LifeEngine({bridge,host,clock:()=>clock.now,identity:()=>({owner:'synthetic-owner',persona:'synthetic-persona'}),settings:()=>({})});
 const session=root.sessions.create('synthetic-finish-'+randomUUID());
 const report={summary:'SYNTHETIC TRUE READ RESULT',events:[],importance:'routine',facts:['synthetic-observation'],share:'',planChanges:[]};
 engine.l.round={id:'synthetic-round',sessionId:session.id,kind:'idle',readOnly:false,status:'running',revision:engine.l.revision,startedAt:clock.now,events:[],planIds:[],receipts:[{id:'synthetic-observation',tool:WORLD+'world_now',text:'SYNTHETIC OBSERVATION',isError:false}],calls:0,observation:'SYNTHETIC OBSERVATION',priority:1};
 if(readonlyRecovery){engine.l.round.kind='recovery';engine.l.round.readOnly=true;}
 const actualFinish=finishCallback(engine);
 const def=(name,execute)=>s.defineNativeTool({name,description:'SYNTHETIC TOOL',execute,render:(_args,value)=>[{type:'text',text:JSON.stringify(value)}]});
 defs.set('fish_life_finish',def('fish_life_finish',(args,exec)=>{
  trace.push('finish-enter');const result=candidate?actualFinish(args,exec):engine.finish(args);trace.push('finish-prepared');
  if(deferred)exec.deferContext({id:'synthetic-deferred',role:'user',source:{kind:'synthetic-context'},content:[{type:'text',text:'SYNTHETIC DEFERRED CONTEXT'}]});
  return result;
 }));
 for(const [name,fn]of Object.entries(extraTools))defs.set(name,def(name,(args,exec)=>fn({args,exec,engine,trace})));
 const tools={executable:name=>defs.get(name),checkGuards:()=>undefined,resolve:async()=>({dispose(){}})};
 root.provide('tools',tools);root.provide('agentLoop',{config:{maxParallelToolCalls:{get:()=>2}}});
 const pipeline=new s.ToolExecutionPipeline(root);tools.execute=input=>s.executeToolBatch(input,pipeline,()=>2);
 root.on('tools/result',(exec,result)=>{trace.push('tools-notify:'+exec.callId);assert.equal(session.snapshotEvents().some(e=>e.type==='tool/result'&&e.data.message.toolCallId===exec.callId),false,'notification is before Session commit');});
 if(postBlock)root.on('tools/post-execute',async(exec,_result,next)=>exec.name==='fish_life_finish'?{kind:'block',feedback:[{type:'text',text:'SYNTHETIC POST BLOCK'}]}:next());
 const stream=async function*(request){
  modelCalls++;trace.push('model:'+modelCalls);
  if(modelCalls===1){for(const [index,call]of calls.entries())yield {type:'block-end',index,block:{type:'tool-call',id:call.id,name:call.name,arguments:JSON.stringify(call.name==='fish_life_finish'?report:call.args??{})}};yield {type:'finish',reason:{kind:'stop'}};afterFirst?.();return;}
  if(deferred||steer){yield {type:'block-end',index:0,block:{type:'text',text:'SYNTHETIC FOLLOW-UP'}};yield {type:'finish',reason:{kind:'stop'}};return;}
  await new Promise((resolve,reject)=>{if(request.signal.aborted)reject(request.signal.reason);else request.signal.addEventListener('abort',()=>reject(request.signal.reason),{once:true});});
 };
 root.provide('llm',{prepareCall:async config=>({config,stream}),stream});
 const model=await root.sessionProjections.register(s.modelSelectionProjectionDefinition),inbox=await root.sessionProjections.register(s.inboxProjectionDefinition);
 agent=new s.ReactLoopAgent(root,session.id,{provider:'synthetic',model:'no-network'},session,{modelSelection:()=>model.stateOf(session),inbox:()=>inbox.stateOf(session)},0,new AbortController().signal);
 native=nativeRunHarness(agent,clock,trace);
 root.on('session/event',(subject,event)=>{if(subject!==session)return;
  if(event.type==='tool/result')trace.push('session-result:'+event.data.message.toolCallId);
  if(event.type==='step/end')trace.push('step-end:'+event.data.step);
  if(event.type==='turn/end')trace.push('turn-end:'+event.data.reason.kind);
  native.observe(event);
 });
 root.on('agent/turn-stopping',({agent:subject})=>{if(subject===agent){trace.push('turn-stopping');if(steer&&modelCalls===1)agent.steer({id:'synthetic-steer',role:'user',source:{kind:'synthetic'},content:[{type:'text',text:'SYNTHETIC RACING STEER'}]});}});
 let runResult;const launch=()=>{
  runResult=native.run('fish-life','SYNTHETIC WORLD','SYNTHETIC INPUT',{timeoutMs:90000,key:'synthetic-window'});
  // Closed synthetic driver: successful host.run chain plus the existing later
  // tick's stop/idle/end(false) settlement, without launching real world work.
  const handled=runResult.then(async()=>{trace.push('host-resolved');if(engine.l.round?.localCompletion?.kind==='readonly-recovery-finished'){await engine.completePreparedRecovery(engine.l.round.id);return;}if(await host.idle(session.id))engine.end(true);else engine.change(l=>{l.round.status='finished';});},async error=>{
   trace.push('host-rejected');if(engine.l.round?.localCompletion?.kind==='readonly-recovery-finished'){await engine.completePreparedRecovery(engine.l.round.id);return;}if(engine.l.round){engine.change(l=>{l.round.status='stopping';l.round.stopReason='后台请求失败：'+error.message;l.backoffUntil=clock.now+300000;l.recovery=true;});await host.cancel(session.id);await agent.whenIdle();if(engine.l.round)engine.end(false,error.message);}
  });return handled;
 };
 t.after(async()=>{if(agent.status==='running')agent.cancel({kind:'user'});await agent.whenIdle();await agent.scope.dispose();await root.fiber.dispose();});
 return {s,root,engine,session,agent,native,trace,clock,report,launch,get modelCalls(){return modelCalls;},get runResult(){return runResult;},record(label){const row={label,modelCalls,trace:[...trace],end:session.snapshotEvents().findLast(e=>e.type==='turn/end')?.data.reason?.kind,ledgerRound:engine.l.journal.findLast(e=>e.type==='round')?.status,reportPrepared:!!engine.l.round?.report,remainingRoundStatus:engine.l.round?.status??null};proof.cases.push(row);return row;}};
}
test('actual SDK minimal baseline: prepared report does not conclude; native deadline then cancels and records uncertain',async t=>{
 const f=await fixture(t,{candidate:false}),done=f.launch();await spin(()=>f.modelCalls===2,'baseline unwanted second request');
 assert.ok(f.engine.l.round.report);assert.equal(f.engine.l.round.status,'running');assert.equal(f.session.snapshotEvents().some(e=>e.type==='turn/end'),false);
 f.clock.now+=90000;f.native.fireDue();await done;const row=f.record('baseline-prepared-extra-model-aborted');
 assert.equal(row.modelCalls,2);assert.equal(row.end,'aborted');assert.equal(row.ledgerRound,'uncertain');
});
test('formal callback actual SDK: prepared→formal result→step/end→turn/end→idle→completed with one request and no cancellation',async t=>{
 const f=await fixture(t);await f.launch();const row=f.record('candidate-normal-completed');
 assert.equal(row.modelCalls,1);assert.equal(row.end,'completed');assert.equal(row.ledgerRound,'completed');assert.equal(f.trace.includes('fish-cancel'),false);
 for(const [a,b]of [['finish-prepared','tools-notify:finish'],['tools-notify:finish','session-result:finish'],['session-result:finish','step-end:1'],['step-end:1','turn-stopping'],['turn-stopping','turn-end:completed'],['turn-end:completed','stable-idle']])assert.ok(f.trace.indexOf(a)<f.trace.indexOf(b),a+' before '+b);
 assert.equal(f.engine.l.round,null);assert.ok(f.native.timers.every(x=>x.cleared));
});
test('same-batch mutation after finish is still executed and committed before normal completion',async t=>{
 const f=await fixture(t,{calls:[{name:'fish_life_finish',id:'finish'},{name:'synthetic_change',id:'change'}],extraTools:{synthetic_change:({engine,trace})=>{trace.push('same-batch-change');engine.change(l=>{l.syntheticBusiness='SYNTHETIC RETAINED CHANGE';});return {ok:true};}}});
 await f.launch();f.record('candidate-same-batch-change');assert.equal(f.engine.l.syntheticBusiness,'SYNTHETIC RETAINED CHANGE');assert.ok(f.trace.indexOf('session-result:change')<f.trace.indexOf('turn-end:completed'));assert.equal(f.modelCalls,1);
});
test('an invalid finish is not a terminal success; it stays correctable in a later model step',async t=>{
 const f=await fixture(t,{candidate:true,afterFirst:()=>{}});f.engine.l.round.observation='';const done=f.launch();await spin(()=>f.modelCalls===2,'invalid finish correction request');
 assert.equal(f.engine.l.round.report,undefined);const result=f.session.snapshotEvents().find(e=>e.type==='tool/result');assert.equal(result.data.message.isError,false);assert.equal(JSON.parse(result.data.message.content[0].text).ok,false,'actual native defineTool represents business failure inside ordinary SDK result');
 f.clock.now+=90000;f.native.fireDue();await done;f.record('candidate-invalid-finish-not-concluded');
});
test('post-execute rejection drops terminal intent; prepared alone does not complete',async t=>{
 const f=await fixture(t,{postBlock:true}),done=f.launch();await spin(()=>f.modelCalls===2,'post-block correction request');assert.ok(f.engine.l.round.report);
 f.clock.now+=90000;f.native.fireDue();await done;const row=f.record('candidate-post-block-not-completed');assert.equal(row.end,'aborted');assert.equal(row.ledgerRound,'uncertain');
});
test('deferred context and racing steer may still require another step; concludeTurn does not discard inputs',async t=>{
 for(const mode of ['deferred','steer']){const f=await fixture(t,{[mode]:true});await f.launch();const row=f.record('candidate-'+mode+'-preserved');assert.equal(row.modelCalls,2);assert.equal(row.end,'completed');assert.ok(f.session.deriveMessages().some(m=>m.id==='synthetic-'+mode));}
});
test('native timeout while the concluding result is still being committed remains a real abort, not prepared-as-completed',async t=>{
 const gate=Promise.withResolvers(),f=await fixture(t);f.root.on('tools/post-execute',async(exec,_r,next)=>{if(exec.name==='fish_life_finish')await gate.promise;return next();});
 const done=f.launch();await spin(()=>f.trace.includes('finish-prepared'),'prepared but not committed');assert.equal(f.session.snapshotEvents().some(e=>e.type==='tool/result'),false);
 f.clock.now+=90000;f.native.fireDue();await spin(()=>f.trace.includes('fish-cancel'),'native expiry initiates fish cancel');gate.resolve();await done;const row=f.record('candidate-native-expiry-before-commit');assert.equal(row.end,'aborted');assert.equal(row.ledgerRound,'uncertain');
});
test('a committed finish plus step/end still does not complete a turn held at the official stopping hook',async t=>{
 const gate=Promise.withResolvers(),f=await fixture(t);f.root.on('agent/turn-stopping',async({agent})=>{if(agent===f.agent)await gate.promise;});
 const done=f.launch();await spin(()=>f.trace.includes('turn-stopping'),'official stopping checkpoint');
 assert.ok(f.trace.includes('session-result:finish'));assert.ok(f.trace.includes('step-end:1'));assert.equal(f.session.snapshotEvents().some(e=>e.type==='turn/end'),false);
 f.clock.now+=90000;f.native.fireDue();await spin(()=>f.trace.includes('fish-cancel'),'deadline during stopping');gate.resolve();await done;const row=f.record('candidate-native-expiry-after-step-commit');assert.equal(row.end,'aborted');assert.equal(row.ledgerRound,'uncertain');
});
test('independent fish deadline is measured from reserved round start, before native timeout starts',async t=>{
 const f=await fixture(t,{candidate:false});f.clock.now+=5000;const done=f.launch();await spin(()=>f.modelCalls===2,'second request before fish deadline');
 assert.equal(f.native.timers[0].at,f.engine.l.round.startedAt+95000);f.clock.now=f.engine.l.round.startedAt+90000;
 assert.ok(f.native.timers[0].at>f.clock.now);await f.engine.tickOnce();await done;const row=f.record('candidate-local-90s-before-native-90s');assert.equal(row.end,'aborted');assert.equal(row.ledgerRound,'uncertain');
});
test('prepared report is not sufficient to complete a same-batch SDK/internal execution failure',async t=>{
 const f=await fixture(t,{calls:[{name:'fish_life_finish',id:'finish'},{name:'synthetic_tail',id:'tail'}],extraTools:{synthetic_tail:()=>({ok:true})}});
 const execute=f.root.tools.execute;f.root.tools.execute=async input=>{await execute(input);throw Error('SYNTHETIC AFTER-BATCH FAILURE');};
 await f.launch();const row=f.record('candidate-batch-failure-not-completed');assert.equal(row.end,'error');assert.equal(row.ledgerRound,'uncertain');
});
test('same-batch business rejection is not SDK failure: do not interpret completed as all world purposes achieved',async t=>{
 const f=await fixture(t,{calls:[{name:'fish_life_finish',id:'finish'},{name:'synthetic_reject',id:'reject'}],extraTools:{synthetic_reject:()=>({ok:false,blocked:true,notSubmitted:true,message:'SYNTHETIC EXACT EVIDENCE MISSING'})}});
 await f.launch();const row=f.record('candidate-same-batch-business-rejection-boundary'),event=f.session.snapshotEvents().find(e=>e.type==='tool/result'&&e.data.message.toolCallId==='reject');
 assert.equal(event.data.message.isError,false);assert.equal(JSON.parse(event.data.message.content[0].text).ok,false);assert.equal(row.end,'completed');assert.equal(row.ledgerRound,'completed');assert.equal(f.engine.l.journal.filter(x=>x.type==='round').at(-1).summary,'SYNTHETIC TRUE READ RESULT');
});

test('existing readonly recovery localCompletion and cancellation semantics are unchanged',async t=>{
 const outcomes=[];
 for(const candidate of [false,true]){
  const f=await fixture(t,{candidate,readonlyRecovery:true});await f.launch();
  const row=f.record(candidate?'formal-readonly-recovery':'baseline-readonly-recovery');
  assert.equal(row.end,'aborted');assert.equal(row.ledgerRound,'completed');assert.equal(row.trace.filter(x=>x==='fish-cancel').length,1);
  outcomes.push({modelCalls:row.modelCalls,end:row.end,ledgerRound:row.ledgerRound,cancels:row.trace.filter(x=>x==='fish-cancel').length});
 }
 assert.deepEqual(outcomes[1],outcomes[0]);
});

test('report captures source hashes and synthetic proof only',()=>{writeTestResult(proof);assert.equal(proof.networkCalls,0);assert.ok(proof.cases.length>=10);});
