// thinkstar-qzone-publication-v1. Native-only local publication accounting.
import {readFileSync,mkdirSync,openSync,writeFileSync,fsyncSync,closeSync,renameSync} from 'node:fs';
import {dirname} from 'node:path';
import {createHash,randomUUID} from 'node:crypto';

const hash=value=>createHash('sha256').update(value).digest('hex');
const canonicalSid=value=>String(value||'').replace(/^session-/,'');
const empty=()=>({plan:{day:'',times:[],done:[]},history:[]});
const object=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
const copy=value=>JSON.parse(JSON.stringify(value));

// This uses only the current open SDK step, never a full journal snapshot.
// Unsupported/no-log/PTC executions get a separate invocation intent instead
// of being mislabeled as a proven durable model tool call.
export function qzoneToolPublicationKey({sessionId,exec,turnBoundaryOf}={}){
  try{
    const session=exec?.agent?.session,sid=canonicalSid(sessionId);
    if(!sid||canonicalSid(session?.id)!==sid||exec.parent!=null||exec.name!=='qq_send_qzone'||typeof exec.callId!=='string'||!exec.callId||typeof session.eventAt!=='function'||!Number.isSafeInteger(session.seq)||typeof turnBoundaryOf!=='function')return null;
    const boundary=turnBoundaryOf(session),turnSeq=boundary?.openTurnStartSeq,stepSeq=boundary?.lastStepStartSeq;
    if(!Number.isSafeInteger(turnSeq)||!Number.isSafeInteger(stepSeq)||stepSeq<=turnSeq||boundary?.lastStepBoundary?.kind!=='start'||boundary.lastStepBoundary.seq!==stepSeq)return null;
    const turn=session.eventAt(turnSeq),step=session.eventAt(stepSeq);
    if(turn?.type!=='turn/start'||step?.type!=='step/start'||!Number.isSafeInteger(turn.data?.turn)||step.data?.turn!==turn.data.turn||!Number.isSafeInteger(step.data?.step))return null;
    const settled=new Set(),calls=[];
    for(let seq=session.seq-1;seq>stepSeq;seq--){
      const row=session.eventAt(seq);if(!row||row.data?.turn!==turn.data.turn||row.data?.step!==step.data.step)continue;
      if(row.type==='tool/result'){
        if(!Array.isArray(row.sourceEventSeqs)||!row.sourceEventSeqs.length)return null;
        for(const source of row.sourceEventSeqs)settled.add(source);
      }
      if(row.type==='tool/call'&&row.data.callId===exec.callId&&row.data.name===exec.name)calls.push(row.seq);
    }
    const live=calls.filter(seq=>!settled.has(seq));
    return live.length===1?'tool:'+sid+':'+live[0]:null;
  }catch{return null;}
}

// A complete local replacement is synced before a physical publication starts.
// A failed write/rename leaves the canonical original and diagnostic temp intact.
export function writeQzoneState(file,state){
  mkdirSync(dirname(file),{recursive:true});
  const temp=file+'.tmp-'+process.pid+'-'+randomUUID();let fd;
  try{fd=openSync(temp,'wx');writeFileSync(fd,JSON.stringify(state,null,2)+'\n','utf8');fsyncSync(fd);closeSync(fd);fd=undefined;renameSync(temp,file);}
  finally{if(fd!==undefined)closeSync(fd);}
}

export function createQzonePublications({file,getConfig,onDiary,log={warn(){}},clock=Date.now,persist=writeQzoneState}={}){
  const flights=new Map(),projections=new Map();let closed=false;
  const scope=()=>{const cfg=getConfig();return JSON.stringify([String(cfg.ownerQQ||''),String(cfg.persona?.current||'')]);};
  const read=()=>{
    let value;
    try{let text=readFileSync(file(),'utf8');if(text.charCodeAt(0)===0xfeff)text=text.slice(1);value=JSON.parse(text);}
    catch(error){if(error.code==='ENOENT')return empty();throw Error('日记状态无法读取，保留原文件；本次未自动重发。',{cause:error});}
    if(!object(value)||!object(value.plan)||!Array.isArray(value.plan.times)||!Array.isArray(value.plan.done)||!Array.isArray(value.history)||(value.publications!==undefined&&!object(value.publications)))throw Error('日记状态格式不完整，保留原文件；本次未自动重发。');
    return value;
  };
  const mutate=fn=>{
    const state=read(),before=JSON.stringify(state),result=fn(state);
    if(result&&typeof result.then==='function')throw Error('日记状态提交必须同步完成');
    if(JSON.stringify(state)!==before)persist(file(),state);
    return result;
  };
  const idFor=(key,identity=scope())=>hash(JSON.stringify(['qzone-publication-v1',identity,key]));
  const current=(key,identity=scope())=>read().publications?.[idFor(key,identity)]||null;
  const resultOf=row=>{
    if(!row)return null;
    if(row.result)return {...copy(row.result),publicationKey:row.id,text:row.text};
    return {ok:false,deliveryStatus:'unknown',publicationKey:row.id,text:row.text,message:'这条说说的发布仍在进行或结果未知，保留原意图，不自动重发。'};
  };
  const updateHistory=(state,row)=>{
    const r=row.result||{},entry={publicationKey:row.id,at:row.finishedAt||row.at,text:row.text,ok:r.ok===true,tid:r.tid||'',dryRun:!!r.dryRun,visibility:r.visibility||row.visibility||'',target_uins:r.target_uins||[],error:r.ok?'':r.message||'',deliveryStatus:row.status,media:(r.imageIndexes||[]).map(i=>row.media?.[i]).filter(Boolean),imageCount:r.imageCount||0,warnings:row.warnings||[]};
    const old=state.history.find(item=>item.publicationKey===row.id);
    if(old)Object.assign(old,entry);else state.history.unshift(entry);
    // Repair accounting without deleting legacy history. Retention/cleanup is
    // a separate operation; unresolved actions and their receipts stay local.
  };
  async function project(id){
    if(projections.has(id))return projections.get(id);
    const work=(async()=>{
      const row=read().publications?.[id];
      if(!row||row.status!=='confirmed'||row.memory?.state==='done'||row.memory?.state==='skipped'||row.scope!==scope())return;
      let outcome;
      try{outcome=await onDiary?.(row.text,{publicationKey:row.id,saidAt:row.finishedAt});}
      catch(error){outcome={ok:false,message:String(error.message||error)};}
      const state=outcome?.debug||outcome?.publicationSkipped?'skipped':outcome?.ok&&(outcome.id||outcome.updated)?'done':outcome?.ok===false&&/已设置不再记住|没有权限|这个来源的记忆已满/.test(outcome.message||'')?'skipped':'pending';
      mutate(s=>{const live=s.publications?.[id];if(live?.status==='confirmed')live.memory={state,...(state==='done'?{id:outcome.id||outcome.updated}:{}),...(state!=='done'?{reason:String(outcome?.message||'记忆模块尚未完成本地投影')}:{}),at:clock()};});
    })().catch(error=>{log.warn('说说已记发布回执，记忆投影待本地重试：',error.message);}).finally(()=>projections.delete(id));
    projections.set(id,work);return work;
  }
  async function publish(text,{images=[],visibility,media=[],warnings=[],publicationKey,publicationScope,retry=false}={},send){
    const key=typeof publicationKey==='string'&&publicationKey?publicationKey:'invocation:'+randomUUID(),identity=publicationScope??scope(),id=idFor(key,identity);
    if(identity!==scope())return {ok:false,deliveryStatus:'failed',message:'日记生成人格已变化，本次未发布。'};
    if(flights.has(id))return flights.get(id);
    const prior=current(key,identity);
    if(prior&&!(retry&&prior.status==='failed')){if(prior.status==='confirmed')await project(id);return resultOf(prior);}
    if(closed)return {ok:false,deliveryStatus:'not-sent',message:'日记模块已停止，本次未发布。'};
    let physicalMayHaveRun=false;
    const work=(async()=>{
      const run=randomUUID();let attempt=0,submitted=false,lastResult;
      mutate(s=>{
        s.publications??={};const previous=s.publications[id];
        if(previous&&!(retry&&previous.status==='failed'))throw Error('这条说说已有进行中的发布意图，未自动重发。');
        s.publications[id]={...(previous||{}),id,key,scope:identity,run,at:previous?.at||clock(),status:'preparing',text:String(text),images:copy(images),visibility:visibility||'',media:copy(media),warnings:copy(warnings),attempts:previous?.attempts||[]};
        delete s.publications[id].result;
      });
      const once=async selected=>{
        attempt++;submitted=false;const attemptId=run+':'+attempt;
        mutate(s=>{const row=s.publications[id];if(row.run!==run)throw Error('日记发布意图已变化');row.attempts.push({id:attemptId,at:clock(),status:'preparing'});});
        const beforeSubmit=()=>{
          if(closed||scope()!==identity)throw Error('日记模块或人格已变化，本次未发布。');
          mutate(s=>{const row=s.publications[id],entry=row?.attempts.find(x=>x.id===attemptId);if(row?.run!==run||!entry)throw Error('日记发布意图已变化');row.status='sending';entry.status='sending';entry.submittedAt=clock();});
          submitted=true;physicalMayHaveRun=true;
        };
        let r;
        try{r=await send({images:selected,beforeSubmit});}
        catch(error){r={ok:false,message:String(error.message||error),deliveryStatus:submitted?'unknown':'not-sent'};}
        const tid=typeof r?.tid==='string'||typeof r?.tid==='number'&&Number.isFinite(r.tid)?String(r.tid).trim():'';
        const usableTid=tid&&tid!=='0'&&tid.length<=256&&!/[\s\u0000-\u001f]|\[object /u.test(tid);
        const status=r?.dryRun&&r?.ok?'dry-run':r?.ok&&usableTid?'confirmed':!submitted?'failed':r?.deliveryStatus==='failed'?'failed':'unknown';
        lastResult={...r,ok:status==='confirmed'||status==='dry-run',tid:status==='confirmed'?tid:'',deliveryStatus:status,...(status==='unknown'?{message:'发布结果未知，保留原意图，不自动重发。'}:{}),text:String(text),publicationKey:id};
        mutate(s=>{const row=s.publications[id];if(row?.run!==run)throw Error('日记发布意图已变化');const entry=row.attempts.find(x=>x.id===attemptId);Object.assign(entry,{status,finishedAt:clock(),result:copy(lastResult)});row.status=status;row.result=copy(lastResult);row.finishedAt=clock();if(status==='confirmed')row.memory={state:'pending'};updateHistory(s,row);});
        return status;
      };
      const first=await once(images);
      // Only the send adapter can attest a definite pre-acceptance media error.
      // Timeout/unknown results never reach this fallback.
      if(first==='failed'&&images.length&&lastResult.mediaRejected===true)await once([]);
      if(lastResult.deliveryStatus==='confirmed')await project(id);
      return lastResult;
    })().catch(error=>{
      // Intent/result persistence errors never become permission to send again.
      log.warn('说说本地记账未完成，保留原意图：',error.message);
      return {ok:false,deliveryStatus:physicalMayHaveRun?'unknown':'failed',publicationKey:id,message:'本地发布记账未完成，请核对这条记录；未自动重发。'};
    }).finally(()=>flights.delete(id));
    flights.set(id,work);return work;
  }
  return {
    read,mutate,publish,scope,newKey:kind=>String(kind||'manual')+':'+randomUUID(),
    result:key=>resultOf(current(key)),
    async repairProjections(){for(const row of Object.values(read().publications||{}))if(row.status==='confirmed'&&!['done','skipped'].includes(row.memory?.state))await project(row.id);},
    dispose(){closed=true;},
  };
}
