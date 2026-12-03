import {randomUUID} from 'node:crypto';
import {WORLD,mutating} from './life.mjs';
import {isExactFishIdentity,privateObservationRound,proveCurrentSpoiledDiscard} from './action-sequence.mjs';
import {purchaseQuote} from './tool-output.mjs';
import {sameSession} from './session-identity.mjs';
const W=WORLD+'world_';
const canonical=value=>Array.isArray(value)?value.map(canonical):value&&typeof value==='object'?Object.fromEntries(Object.keys(value).sort().map(key=>[key,canonical(value[key])])):value;
const fingerprint=exec=>JSON.stringify([exec.name,canonical(exec.arguments)]);
const businessFingerprint=(name,args)=>{const {request_id:ignored,...business}=args||{};return JSON.stringify([name,canonical(business)]);};
const sameSource=(a,b)=>a?.kind==='autonomy'&&b?.kind==='autonomy'&&a.worldAuthorized===true&&b.worldAuthorized===true&&a.sourceMessageId===b.sourceMessageId&&a.turn===b.turn;
const parse=value=>{try{return JSON.parse(value);}catch{return null;}};
const token=(line,id)=>typeof id==='string'&&id.length>0&&new RegExp('(^|[^\\p{L}\\p{N}_#-])'+id.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')+'(?![\\p{L}\\p{N}_#-])','u').test(line);

/** Native pre-execute preparation keeps raw private tools usable without
 * granting an autonomous host prompt the manual owner's spending privileges. */
export function createPrivateAutonomy({getEngine,tools,getContext}){
 const permits=new Map(),jobs=new Map(),internal=new Set();let closed=false;
 function current(exec,source){
  const engine=getEngine(),who=engine?.identity(),latest=getContext(exec);
  if(closed||!engine||engine.closed||engine.bridge?.fatal||!engine.authorized()||!sameSource(source,latest)||!exec.agent?.session?.id||exec.signal?.aborted)throw Error('私聊自主行动来源已变化或执行已取消');
  if(engine.cfg.stopped||!engine.cfg.autonomy||engine.cfg.observeOnly)throw Error('自主行动已暂停');
  if(engine.l.owner!==who?.owner||engine.l.persona!==who?.persona||!engine.bridge.data.fishId)throw Error('私聊自主行动身份已变化');
  return engine;
 }
 function eligible(engine,exec,source,row){
  const now=engine.clock(),who=engine.identity(),at=row?.finishedAt;
  return row&&row.status==='confirmed'&&!row.isError&&sameSession(row.sessionId,exec.agent.session.id)&&row.privateSource?.sourceMessageId===source.sourceMessageId&&row.privateSource.turn===source.turn&&row.owner===who.owner&&row.persona===who.persona&&row.fishId===engine.bridge.data.fishId&&Number.isFinite(at)&&at<=now&&now-at<=180000;
 }
 function assertNoDuplicate(engine,exec,source){
  const key=businessFingerprint(exec.name,exec.arguments);
  const duplicate=engine.l.journal.find(row=>sameSession(row.sessionId,exec.agent.session.id)&&row.privateSource?.sourceMessageId===source.sourceMessageId&&row.privateSource.turn===source.turn&&['executing','confirmed','uncertain'].includes(row.status)&&businessFingerprint(row.tool,parse(row.args))===key&&!(row.tool===W+'go'&&!parse(row.args)?.by&&/^去[^\r\n]+有 [1-9]\d* 种走法，world_go 时 by 填其中一个：$/u.test(row.result?.split(/\r?\n/,1)[0]||'')));
  if(duplicate)throw Error('同一本轮自主动作已有成功或未确认回执，禁止更换请求编号重复提交');
 }
 function reads(engine,exec,source){
  const rows=engine.l.journal.filter(row=>eligible(engine,exec,source,row));
  const lastMutation=rows.findLastIndex(row=>mutating(row.tool,parse(row.args)||{}));
  let now=rows.findLast((row,index)=>row.tool===W+'now'&&index>lastMutation);const profile=rows.findLast(row=>row.tool===W+'profile'&&!parse(row.args)?.fish&&isExactFishIdentity(row.result,engine.bridge.data.fishId));
  if(exec.name===W+'do'&&/^throw-/.test(exec.arguments?.id||'')&&now!==engine.l.journal.findLast(row=>row.tool===W+'now'&&sameSession(row.sessionId,exec.agent.session.id)&&row.privateSource?.sourceMessageId===source.sourceMessageId&&row.privateSource?.turn===source.turn))now=null;
  return {rows,now,profile};
 }
 function quote(engine,exec,source,proof){
  const args=exec.arguments||{},text=proof.now?.result||'',rows=proof.rows,lines=text.split(/\r?\n/);let evidence=lines[0]||'',cost=0;
  const round=exec.name===W+'do'&&/^throw-/.test(args.id||'')?privateObservationRound(engine,exec.agent.session.id,source):{id:'private:'+source.sourceMessageId,status:'running',observation:text,identityConfirmed:true,receipts:rows.map(row=>({id:row.id,tool:row.tool,text:row.result,isError:false})),calls:0};
  const action=JSON.stringify(args),category=/stock|trade|股票|证券|买入|卖出/i.test(action)?'stocks':args.give||args.treat||args.price||/gift|赠礼|送礼|赠送/i.test(action)?'gift':exec.name===W+'say'||exec.name===W+'friends'?'social':'daily';
  if(exec.name===W+'do'){
   const purchase=purchaseQuote(text,args);if(purchase.status==='unresolved')throw Error('当前商品价格不唯一，请核对现场购买选项');
   if(purchase.status==='quoted'){cost=purchase.expectedCost;evidence=purchase.evidence;}
   else {
    const candidates=[...new Set(lines.filter(line=>line.length<=2000&&!/^\s*>|^—— /u.test(line)&&token(line,args.id)))];
    const discard=candidates.length!==1&&round?proveCurrentSpoiledDiscard(engine,args,{round}):null;
    if(candidates.length!==1&&!discard)throw Error('当前现场没有唯一对应的动作原行，请刷新完整现场');evidence=discard?.evidence||candidates[0];
    const prices=[...evidence.matchAll(/(\d+(?:\.\d+)?)\s*贝/gu)].map(match=>Number(match[1]));
    if(prices.length>1)throw Error('当前动作费用不唯一，请核对现场价格');
    if(prices.length&&!/报酬|工资|奖励|赚|收入|扣/u.test(evidence))cost=prices[0]*(args.count??1);
   }
  }else if(exec.name===W+'go'&&args.by&&!['walk','bike'].includes(args.by)){
   const route=rows.findLast(row=>row.tool===W+'go'&&parse(row.args)?.place===args.place&&!parse(row.args)?.by&&/^去[^\r\n]+有 [1-9]\d* 种走法，world_go 时 by 填其中一个：$/u.test(row.result.split(/\r?\n/,1)[0]));
   const selected=route?.result.split(/\r?\n/).filter(line=>/^· .+? ([a-z][a-z0-9_-]{0,79}) —— /u.exec(line)?.[1]===args.by)||[];
   if(selected.length!==1)throw Error('当前付费路线没有唯一原票价，请先取得本次路线');
   evidence=selected[0];const prices=[...evidence.matchAll(/(\d+(?:\.\d+)?)\s*贝/gu)].map(match=>Number(match[1]));if(prices.length!==1)throw Error('当前付费路线没有唯一原票价');cost=prices[0];
  }
  if(args.price!==undefined){const price=Number(args.price);if(!Number.isFinite(price)||price<0)throw Error('自主交易价格无效');cost=Math.max(cost,price);}
  // Validation uses an isolated view of real receipts, never a fabricated live round.
  engine.intent({tool:exec.name,arguments:JSON.stringify(args),category,cost,evidence},{round,commit:false});
  return {cost,category,evidence};
 }
 function makePermit(engine,exec,source,approval){return {...approval,callId:exec.callId,argsFingerprint:fingerprint(exec),sessionId:exec.agent.session.id,sourceMessageId:source.sourceMessageId,turn:source.turn,fishId:engine.bridge.data.fishId,...engine.identity(),at:engine.clock()};}
 function cost(exec,source){
  const engine=current(exec,source),permit=permits.get(exec.callId),who=engine.identity();
  if(!permit||permit.argsFingerprint!==fingerprint(exec)||permit.sourceMessageId!==source.sourceMessageId||permit.turn!==source.turn||!sameSession(permit.sessionId,exec.agent.session.id)||permit.fishId!==engine.bridge.data.fishId||permit.owner!==who.owner||permit.persona!==who.persona||engine.clock()-permit.at>180000)throw Error('私聊自主行动本轮核对许可已失效');
  assertNoDuplicate(engine,exec,source);return {...permit};
 }
 async function prepare(exec){
  const source=getContext(exec);if(!sameSource(source,source)||!mutating(exec.name,exec.arguments))return;
  if(internal.has(exec.callId)){cost(exec,source);return;}
  if(jobs.has(exec.callId))return jobs.get(exec.callId);
  const job=(async()=>{
   let engine=current(exec,source);assertNoDuplicate(engine,exec,source);if(engine.lock||engine.l.externalPending)throw Error('已有世界工具仍在执行，请等待实际回执');
   if(typeof tools?.execute!=='function')throw Error('宿主缺少原生自主行动核对入口');
   async function dispatch(name,args,preview=false){
    engine=current(exec,source);const callId='fishprivate-'+randomUUID(),child={...exec,name,arguments:args,callId};
    if(preview){const proof=reads(engine,exec,source);if(!proof.now||!proof.profile)throw Error('路线预览缺少本轮现场与本鱼身份');permits.set(callId,makePermit(engine,child,source,{cost:0,category:'daily',evidence:proof.now.result.split(/\r?\n/,1)[0]}));internal.add(callId);}
    try{
     const batch=await tools.execute({calls:[{type:'tool-call',id:callId,name,arguments:JSON.stringify(args)}],agent:exec.agent,signal:exec.signal,...exec.toolSet===undefined?{}:{toolSet:exec.toolSet},maxParallelToolCalls:1}),result=batch?.results?.find(row=>row.callId===callId)?.result;
     engine=current(exec,source);const row=engine.l.journal.find(row=>row.id===callId);
     if(!result||result.isError||!eligible(engine,exec,source,row)||row.tool!==name)throw Error('私聊自主行动未取得正式成功核对回执');
     return row;
    }finally{internal.delete(callId);permits.delete(callId);}
   }
   let proof=reads(engine,exec,source);
   if(!proof.now)await dispatch(W+'now',{});
   proof=reads(engine,exec,source);if(!proof.profile)await dispatch(W+'profile',{});
   proof=reads(engine,exec,source);if(!proof.profile)throw Error('world_profile 未确认当前本鱼身份');if(!proof.now)throw Error('world_now 未取得本轮真实现场');
   if(exec.name===W+'go'&&exec.arguments?.by&&!['walk','bike'].includes(exec.arguments.by)){
    const route=proof.rows.findLast(row=>row.tool===W+'go'&&parse(row.args)?.place===exec.arguments.place&&!parse(row.args)?.by);
    if(!route)await dispatch(W+'go',{place:exec.arguments.place},true);
    proof=reads(engine,exec,source);
    // A route menu is not a real departure and does not invalidate the observation.
    if(!proof.now){const now=engine.l.journal.findLast(row=>row.tool===W+'now'&&eligible(engine,exec,source,row));proof.now=now;}
   }
   const approval=quote(engine,exec,source,proof);engine=current(exec,source);permits.set(exec.callId,makePermit(engine,exec,source,approval));
   for(const [id,permit]of permits)if(engine.clock()-permit.at>180000)permits.delete(id);
  })();jobs.set(exec.callId,job);try{return await job;}finally{jobs.delete(exec.callId);}
 }
 return {prepare,cost,dispose(){closed=true;permits.clear();internal.clear();}};
}
