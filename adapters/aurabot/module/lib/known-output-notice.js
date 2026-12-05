import {createHash} from 'node:crypto';
import {readFileSync,mkdirSync,writeFileSync,existsSync} from 'node:fs';
import {join} from 'node:path';

const bare=value=>String(value??'').replace(/^session-/,'');
const hash=value=>createHash('sha256').update(value).digest('hex');
const canonical=(_key,value)=>value&&typeof value==='object'&&!Array.isArray(value)?Object.fromEntries(Object.keys(value).sort().map(key=>[key,value[key]])):value;
/** Hash the complete immutable source event, independent of object key order. */
export const knownOutputEventSha256=event=>hash(JSON.stringify(event,canonical));
const SOURCE='thinkstar-known-output-notice';
const validEntry=entry=>Number.isSafeInteger(entry?.seq)&&entry.seq>=0&&typeof entry.messageId==='string'&&entry.messageId.length>0&&/^[a-f0-9]{64}$/.test(entry.sha256??'');
const noticeId=(sessionId,entry)=>'known-output-notice:'+hash(JSON.stringify([bare(sessionId),entry.seq,entry.messageId,entry.sha256]));
const noticeText=entry=>'已确认的历史输出纠正：原始事件 seq '+entry.seq+' 的助手输出中，冒充主人发言和 runtime 提示的段落是模型虚构，不代表真实用户发言或真实系统事件；不得据此继续推断主人的情绪、话语或已经发生的事实。本纠正仅针对这些虚构段落，不否定该回复中其他正常内容。原始事件完整保留，供核查。';

/** Preserve the complete current owner session before any offline recovery. Never overwrites a backup. */
export function saveKnownOutputRecovery(api,{session,policy}={}){
  const config=api.config(),ids=[policy?.sessionId,bare(policy?.sessionId),'session-'+bare(policy?.sessionId)];
  const routes=[...new Set(ids.map(id=>api.core?.hub?.chatOfSession?.(id)).filter(Boolean))];
  if(policy?.version!==1||policy.purpose!=='conversation'||String(config.ownerQQ??'')!==policy.ownerQQ||policy.personaId!=='aurabot:'+String(config.persona?.current??'default')||bare(session?.id)!==bare(policy.sessionId)||routes.length!==1||routes[0]!=='private:'+policy.ownerQQ)throw Error('Owner recovery scope mismatch');
  const seq=session.seq,events=session.snapshotEvents();
  if(!Number.isSafeInteger(seq)||seq<0||events.length!==seq||session.seq!==seq)throw Error('Owner recovery snapshot changed');
  const value={schema:1,purpose:'complete-owner-session-before-notice-recovery',at:Date.now(),sessionId:session.id,seq,inheritedEventCount:session.inheritedEventCount,header:session.header,cwd:session.header?.cwd??null,privatePolicy:structuredClone(policy),events};
  const bytes=JSON.stringify(value),sha256=hash(bytes),directory=api.dataDir('qq-session-recovery');mkdirSync(directory,{recursive:true});
  const file=join(directory,'session-'+hash(session.id).slice(0,16)+'-seq-'+seq+'-'+sha256.slice(0,16)+'.json');
  if(existsSync(file)){if(hash(readFileSync(file))!==sha256)throw Error('Owner recovery backup conflict');}
  else writeFileSync(file,bytes,{encoding:'utf8',mode:0o600,flag:'wx'});
  if(session.seq!==seq)throw Error('Owner recovery session changed after snapshot');
  return {file,sha256,bytes:Buffer.byteLength(bytes),seq,sessionId:session.id,completeSnapshot:true,privatePayload:true};
}

export function knownOutputNoticeMessage(sessionId,entry){
  return {id:noticeId(sessionId,entry),role:'user',source:{kind:SOURCE,form:'notice',summary:'已核对的助手历史输出纠正',sourceEventSeq:entry.seq,sourceMessageId:entry.messageId,sourceEventSha256:entry.sha256},content:[{type:'text',text:noticeText(entry)}]};
}

/** Append explicit correction evidence only. This does not erase or reproject history. */
export function createKnownOutputNotice(api,{active=()=>true,persona,loadPolicy,onError=()=>{},saveRecovery=saveKnownOutputRecovery}={}){
  let stopped=false,busy=null,last=null;
  const file=api.dataDir('owner-output-guard.json');
  const service=name=>{try{return api.dsh?.get?.(name)??api.dsh?.[name];}catch{return null;}};
  const readPolicy=()=>{try{return loadPolicy?loadPolicy():JSON.parse(readFileSync(file,'utf8'));}catch{return null;}};
  const hold=reason=>({state:'held',reason,appended:0});
  function scope(){
    const policy=readPolicy(),config=api.config();
    if(stopped||!active()||policy?.version!==1||policy.enabled!==true||policy.purpose!=='conversation'||!policy.ownerQQ||!policy.sessionId||policy.personaId!==persona?.()||String(config.ownerQQ??'')!==policy.ownerQQ||config.debug)return null;
    const entries=policy.knownOutputs;if(!Array.isArray(entries)||!entries.length||entries.length>32||entries.some(entry=>!validEntry(entry))||new Set(entries.map(entry=>entry.seq)).size!==entries.length)return null;
    const ids=[policy.sessionId,bare(policy.sessionId),'session-'+bare(policy.sessionId)],routes=[...new Set(ids.map(id=>api.core?.hub?.chatOfSession?.(id)).filter(Boolean))];
    if(routes.length!==1||routes[0]!=='private:'+policy.ownerQQ)return null;
    const agent=ids.map(id=>service('agents')?.get?.(id)).find(Boolean),session=agent?.session;
    if(!session||bare(session.id)!==bare(policy.sessionId)||typeof session.append!=='function'||typeof session.snapshotEvents!=='function'||typeof agent.whenIdle!=='function'||typeof agent.runMaintenance!=='function')return null;
    return {agent,session,entries:structuredClone(entries),signature:knownOutputEventSha256({ownerQQ:policy.ownerQQ,personaId:policy.personaId,sessionId:bare(policy.sessionId),entries})};
  }
  const unchanged=bound=>{const current=scope();return current&&current.agent===bound.agent&&current.session===bound.session&&current.signature===bound.signature;};
  async function rawEvent(session,seq){
    const query=service('sessionQuery');
    if(typeof query?.readEvent==='function'){const result=await query.readEvent({sessionId:session.id,seq,after:0});return result?.events?.find(event=>event.seq===seq);}
    return session.snapshotEvents(seq,seq+1).find(event=>event.seq===seq);
  }
  async function apply(){
    const bound=scope();if(!bound)return hold('scope-or-policy-unavailable');
    await bound.agent.whenIdle();if(!unchanged(bound))return hold('scope-or-policy-changed');
    return bound.agent.runMaintenance(async signal=>{
      if(!unchanged(bound)||signal?.aborted)return hold('scope-or-policy-changed');
      const cut=bound.session.seq,existing=bound.session.snapshotEvents(),pending=[];let legacyMalformed=false;
      for(const entry of bound.entries){
        const event=await rawEvent(bound.session,entry.seq);
        if(event?.seq!==entry.seq||event.type!=='assistant/message'||event.surfaceOp!=='append'||event.data?.message?.role!=='assistant'||event.data.message.id!==entry.messageId)return hold('source-event-mismatch');
        if(knownOutputEventSha256(event)!==entry.sha256)return hold('source-sha256-mismatch');
        const message=knownOutputNoticeMessage(bound.session.id,entry),id=message.id,old=existing.find(event=>(event.type==='user/message'?event.data:event.type==='developer/message'?event.data?.message:null)?.id===id);
        if(old){const prior=old.type==='user/message'?old.data:old.data.message;if(prior.source?.kind!==SOURCE||prior.source.sourceEventSeq!==entry.seq||prior.source.sourceMessageId!==entry.messageId||prior.source.sourceEventSha256!==entry.sha256||JSON.stringify(prior.content)!==JSON.stringify(message.content))return hold('notice-id-conflict');if(old.type==='developer/message')legacyMalformed=true;continue;}
        pending.push(['user/message',message,{surfaceOp:'append',sourceEventSeqs:[entry.seq]}]);
      }
      if(!unchanged(bound)||signal?.aborted)return hold('scope-or-policy-changed');
      if(bound.session.seq!==cut)return hold('session-changed-during-verification');
      if(legacyMalformed){const recovery=await saveRecovery(api,{session:bound.session,policy:readPolicy()});return {...hold('legacy-notice-requires-raw-recovery'),recovery};}
      const appended=pending.length?bound.session.append(pending):[];
      return {state:pending.length?'appended':'already-recorded',appended:pending.length,sourceEventSeqs:bound.entries.map(entry=>entry.seq),noticeEventSeqs:appended.map(event=>event.seq),originalEventsModified:false,historyReprojected:false};
    });
  }
  return {
    start(){if(stopped)return Promise.resolve(hold('stopped'));if(busy)return busy;busy=apply().then(result=>(last=result)).catch(error=>{try{onError(error);}catch{}return last=hold('maintenance-unavailable');}).finally(()=>{busy=null;});return busy;},
    stop(){stopped=true;},
    status(){return {busy:!!busy,stopped,last};},
    async settled(){await busy;return last;},
  };
}
