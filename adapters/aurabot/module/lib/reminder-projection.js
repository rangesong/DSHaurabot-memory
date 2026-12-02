import {readFileSync,writeFileSync,renameSync,existsSync,unlinkSync} from 'node:fs';
import {createHash,randomUUID} from 'node:crypto';
import {V5Runtime} from '../../../../core/v5-runtime.js';
import {scopeId} from '../../../../core/v5-store.js';
import {temporalScope,originSource,terminalIntent,intentRequest} from '../../../../core/v5-temporal.js';
import {relevantQueryTerms} from '../../../../core/v5-retrieval.js';

const sha=value=>createHash('sha256').update(typeof value==='string'?value:JSON.stringify(value)).digest('hex');
const fail=message=>{throw Error(message);};
const META='host-reminder-projection/v1',BINDINGS='host-reminder-native-bindings/v1';
const bareSession=id=>String(id??'').replace(/^session-/, '');
const biliSession=id=>/^[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12}$/i.test(bareSession(id))?'session-'+bareSession(id):String(id??'');
const contextKinds=new Set(['runtime-context','time-context','system-context','memory-context']);
const nativeMessage=event=>event?.type==='user/message'?event.data:null;
// Remove grammatical reminder/trigger phrases before deriving literal object anchors.
// Fragments such as “醒我” must never bind an unrelated reminder.
const words=text=>relevantQueryTerms(String(text).normalize('NFKC').replace(/我跟你说|(?:今天|明天|后天)(?:早上|上午|中午|下午|晚上)?|今晚|明晚|以后|今后|每天|每晚|每日|每周|提醒(?:主人|我|你|他|她)?|回房间|回去|拿回去|拿回来|带回去|带回来|之后|之前|的时候|一下|记得|主人|(?:我要|我会|你要|请你)|不用|不必|不要|已经|完成|[我你他她把将拿带先再都的了]/g,' ')).filter(term=>term.length>=2);
function objectiveLines(summary){
 let inside=false;const result=[];
 for(const line of summary.split('\n')){
  if(/^(?:#{1,6}\s*)?(?:Open objectives|当前待办|未完成事项|当前目标)[:：]?\s*$/i.test(line.trim())){inside=true;continue;}
  if(/^#{1,6}\s+|^[A-Za-z][A-Za-z /-]+:$/.test(line.trim()))inside=false;
  if(inside&&/^\s*[-*]\s/.test(line)&&/提醒/.test(line))result.push(line);
 }
 return result;
}
function ownerEvent(event,owner){
 const message=nativeMessage(event),source=message?.source;
 if(message?.role!=='user'||source?.kind!=='aurabot'||source.speaker?.role!=='owner'||source.speaker?.chat!=='private'||!message.id||!Number.isSafeInteger(event.seq)||!Number.isFinite(event.time))fail('需要真实主人私聊原始事件');
 const blocks=(message.content??[]).filter(block=>block.type==='text'&&/^【私聊】\[/.test(block.text??''));if(blocks.length!==1)fail('主人原始正文不唯一');
 const escaped=owner.replace(/[.*+?^${}()|[\]\\]/g,'\\$&'),match=new RegExp('^【私聊】\\[(?:[01]\\d|2[0-3]):[0-5]\\d\\] [^\\r\\n]+?\\('+escaped+'\\)：').exec(blocks[0].text);if(!match)fail('原始消息的主人身份不匹配');
 return {text:blocks[0].text.slice(match[0].length),wireText:blocks[0].text,eventSeq:event.seq,messageId:message.id,occurredAt:event.time,eventSha256:sha(event)};
}
/** This controller owns only source bindings and a private renderer policy, never Bili's database. */
export function createReminderProjection(api,{runtime,active,persona,onError=()=>{},fetcher=fetch}={}){
 let stopped=false,last=null,busy=null,lastFingerprint='',lastRefreshAt=0,pendingRefs=false,templates=[];const offs=[],ingress=new Map(),pendingNative=new Map();
 const file=api.dataDir('reminder-projection.json'),owner=()=>String(api.config().ownerQQ??''),scope=()=>scopeId({persona_id:persona(),scope:'private:'+owner()});
 const service=name=>{try{return api.dsh?.get?.(name);}catch{return null;}};
 const ownSession=sid=>{const routes=[...new Set([sid,bareSession(sid),biliSession(sid)])].map(id=>api.core?.hub?.chatOfSession?.(id)).filter(Boolean);return !!routes.length&&routes.every(route=>route==='private:'+owner());};
 const bindings=()=>runtime.store.meta(BINDINGS,{});
 const currentIntents=()=>runtime.store.getScope(scope())?runtime.store.all(scope()).filter(item=>item.kind==='intent'&&item.layer!=='forgotten'):[];
 function liveRequests(intents=currentIntents()){
  const current=source=>{if(!source)return false;const temporal=temporalScope(source.text,source.occurred_at);return temporal.scope!=='once'||!Number.isSafeInteger(temporal.valid_until)||temporal.valid_until>runtime.clock();};
  const known=new Set(intents.map(item=>originSource(runtime,item)?.id)),live=intents.filter(item=>!terminalIntent(item.attributes.status)).map(item=>originSource(runtime,item)).filter(current);
  // The message hook records a source before its background intent job runs.
  // Protect that fresh request immediately rather than treating it as absent.
  if(runtime.store.getScope(scope()))for(const id of runtime.store.state(scope()).source_refs.slice(-96)){
   if(known.has(id))continue;const source=runtime.store.getSource(id);
   if(source?.role!=='user'||!['host_message','native_owner_event'].includes(source.provenance?.kind)||!intentRequest(source.text))continue;
   if(current(source))live.push(source);
  }
  return live;
 }
 const hasAlternative=(source,anchors,requests)=>requests.some(other=>other.id!==source.id&&words(other.text).some(term=>anchors.includes(term)));
 const revision=()=>sha(currentIntents().map(item=>[item.id,item.revision]));
 const loopbackOrigin=raw=>{let url;try{url=new URL(raw);}catch{fail('需要有效的本机压缩引擎origin');}if(url.protocol!=='http:'||!['127.0.0.1','localhost','[::1]'].includes(url.hostname)||url.username||url.password||url.pathname!=='/'||url.search||url.hash)fail('需要有效的本机压缩引擎origin');return url.origin;};
 async function origin(timeoutMs=5000){
  const port=Number(service('webServer')?.port);
  if(Number.isSafeInteger(port)&&port>0&&port<65536){
   const hostOrigin='http://127.0.0.1:'+port,response=await fetcher(hostOrigin+'/bili/origin',{signal:AbortSignal.timeout(timeoutMs)});
   if(response.status!==404){if(!response.ok)fail('原生压缩引擎来源暂不可用：'+response.status);const current=await response.json();if(current.relay===true&&current.origin==null)return hostOrigin;return loopbackOrigin(current.origin);}
  }
  return loopbackOrigin(api.config().ext?.['history-vault']?.contextCompressionOrigin);
 }
 const get=async(path,engineOrigin,timeoutMs=5000)=>{const response=await fetcher((engineOrigin??await origin(timeoutMs))+path,{signal:AbortSignal.timeout(timeoutMs)});if(!response.ok)fail('压缩引擎只读接口不可用：'+response.status);return response.json();};
 const messagePath=(sessionId,ref)=>'/__bili/sessions/'+encodeURIComponent(sessionId)+'/message?ref='+encodeURIComponent(ref);
 async function findWireRef(detail,wireText,sessionId,explicitRef=null,engineOrigin,timeoutMs=5000){
  const candidates=explicitRef?[explicitRef]:[...new Set((detail.blockDetails??[]).flatMap(block=>block.directMessages??[]).filter(message=>message.role==='user'&&typeof message.preview==='string'&&message.preview.length>0&&wireText.startsWith(message.preview.replace(/…$/,''))).map(message=>message.ref))];
  if(candidates.length>16)return null;let found=null;
  for(const ref of candidates){if(!/^m\d{1,12}$/.test(ref))continue;const wire=await get(messagePath(sessionId,ref),engineOrigin,timeoutMs);if(wire.ok&&!wire.truncated&&wire.role==='user'&&wire.text===wireText){if(found)return null;found=ref;}}
  return found;
 }
 async function readEvent(sessionId,seq){
  if(!ownSession(sessionId)||!Number.isSafeInteger(seq)||seq<0)fail('不是当前主人的正式会话或事件序号');
  const agents=service('agents');for(const id of [sessionId,bareSession(sessionId)]){const session=agents?.get?.(id)?.session;if(session&&typeof session.eventAt==='function'&&seq<session.seq){const event=session.eventAt(seq);if(event?.seq===seq)return {...ownerEvent(event,owner()),nativeSessionId:session.id};}}
  const query=service('sessionQuery');if(typeof query?.readEvent!=='function')fail('宿主正式事件读取服务不可用');
  const result=await query.readEvent({sessionId,seq,after:0}),event=result.events?.find(item=>item.seq===seq);if(!event)fail('原始事件不可用');return {...ownerEvent(event,owner()),nativeSessionId:sessionId};
 }
 function existing(request,status){
  const matches=currentIntents().map(intent=>({intent,source:originSource(runtime,intent)})).filter(({source})=>source?.role==='user'&&source.text===request.text&&Math.abs(source.occurred_at-request.occurredAt)<180000);
  const known=bindings(),strong=matches.filter(({source})=>{const binding=known[source.id];return binding?.sessionId===biliSession(request.nativeSessionId)&&binding.eventSeq===request.eventSeq&&binding.messageId===request.messageId&&binding.eventSha256===request.eventSha256;});
  if(strong.length===1)return {...strong[0],binding:'verified-native-event'};
  if(matches.length>1)fail('同一原话存在多个事项实例，保留待核');if(!matches.length)return null;
  const candidate=matches[0],temporal=temporalScope(candidate.source.text,candidate.source.occurred_at);
  // Explicit maintenance may reuse a unique, elapsed once-window. This is not
  // an automatic identity join and never supplies closure evidence for a live request.
  if(status==='expired'&&candidate.source.occurred_at<=request.occurredAt&&temporal.scope==='once'&&Number.isSafeInteger(temporal.valid_until)&&temporal.valid_until<=runtime.clock())return {...candidate,binding:'legacy-expired-text-and-window-review'};
  fail('原请求缺少正式事件绑定，不能借用另一条现行或较新来源');
 }
 function nativeSource(request,sessionId){return {source_id:'native_owner_event:'+sessionId+':'+request.eventSeq,command_id:'native_owner_event:'+sessionId+':'+request.eventSeq,text:request.text,role:'user',occurred_at:request.occurredAt,provenance:{system:'aurabot',kind:'native_owner_event',speaker_id:owner(),host_message_id:request.messageId,owner_verified:true,native_session_id:request.nativeSessionId??sessionId,native_event_seq:request.eventSeq,native_message_id:request.messageId,source_event_sha256:request.eventSha256}};}
 function published(){
  if(stopped||!active())return {schema:1,kind:'source-bound-reminder-projection',entries:[]};
  const known=bindings(),entries=[],requests=templates.length?liveRequests():[];
  for(const template of templates){
   if(template.personaId!==persona()||template.ownerId!==owner())continue;
   const item=runtime.store.getMemory(template.instanceId),source=item&&originSource(runtime,item);if(!item||item.scope!==scope()||source?.persona_id!==persona()||source.chat_id!=='private:'+owner()||source.id!==template.originSourceId)continue;
   let status=item.attributes.status,proof=null;
   if(status==='expired'){const temporal=temporalScope(source.text,source.occurred_at);if(temporal.scope!=='once'||!Number.isSafeInteger(temporal.valid_until)||temporal.valid_until>runtime.clock())continue;}
   else{proof=runtime.verifiedIntentClosure?.({scope:item.scope,id:item.id});if(!proof||!['cancelled','completed'].includes(proof.status))continue;status=proof.status;}
   const request=known[source.id];if(!request||request.sessionId!==template.sessionId)continue;
   const close=proof&&known[proof.source_id];if(proof&&(!close||close.sessionId!==template.sessionId))continue;
   const anchors=words(source.text);if(hasAlternative(source,anchors,requests))continue;
   const reviewed=template.reviewedSummaryReference;if(reviewed&&(status!=='expired'||reviewed.quote!==source.text||reviewed.eventSha256!==request.eventSha256))continue;
   const entry={sessionId:template.sessionId,instanceId:item.id,ownerId:owner(),personaId:persona(),status,validUntil:status==='expired'?item.attributes.temporal.valid_until:null,origin:{ref:template.requestRef,wireSha256:sha(request.wireText),sourceId:source.id,eventSha256:request.eventSha256},...(close?{closure:{sourceId:proof.source_id,wireText:close.wireText,wireSha256:sha(close.wireText),eventSha256:close.eventSha256,key:proof.key,...(template.closureRef?{ref:template.closureRef}:{})}}:{}),block:template.block,goalLine:template.goalLine,...(reviewed?{reviewedSummaryReference:reviewed}:{})};entry.entrySha256=sha(JSON.stringify(entry));entries.push(entry);
  }
  return {schema:1,kind:'source-bound-reminder-projection',entries};
 }
 function publish(){
  const policy=published(),serialized=JSON.stringify(policy,null,2)+'\n';if(existsSync(file)&&readFileSync(file,'utf8')===serialized)return policy;
  const temporary=file+'.'+randomUUID()+'.tmp';try{writeFileSync(temporary,serialized,{flag:'wx',mode:0o600});renameSync(temporary,file);}finally{if(existsSync(temporary))unlinkSync(temporary);}
  last={at:runtime.clock(),entries:policy.entries.length,policySha256:sha(serialized)};return policy;
 }
 async function preview(args={}){
  if(!runtime.store.getScope(scope()))fail('当前主人事项范围尚未就绪');
  const identity=JSON.stringify([owner(),persona()]),stateRevision=revision(),sessionId=biliSession(args.sessionId);
  const request=await readEvent(args.sessionId,args.requestSeq),temporal=temporalScope(request.text,request.occurredAt),status=args.status??'expired',found=existing(request,status);
  if(!['expired','completed','cancelled'].includes(status))fail('不支持的事项结论');
  if(args.mode!=null&&args.mode!=='reviewed-summary-reference')fail('不支持的摘要维护模式');if(args.mode==='reviewed-summary-reference'&&status!=='expired')fail('人工旧摘要引用仅用于已过期的单次窗口');
  let closure=null;if(status==='expired'){if(temporal.scope!=='once'||!Number.isSafeInteger(temporal.valid_until)||temporal.valid_until>runtime.clock())fail('没有可验证的原单次时限，不能过期长期或未知事项');}
  else closure=await readEvent(args.sessionId,args.closureSeq);
  const ref=String(args.requestRef??'');if(!/^m\d+$/.test(ref))fail('需要明确的压缩引擎原请求ref');
  // Explicit panel maintenance may read a large archived detail document.
  // Background refresh keeps the default five-second budget below.
  const maintenanceMs=30000,engineOrigin=await origin(maintenanceMs),[wire,detail]=await Promise.all([get('/__bili/sessions/'+encodeURIComponent(sessionId)+'/message?ref='+ref,engineOrigin,maintenanceMs),get('/__bili/sessions/'+encodeURIComponent(sessionId)+'/detail',engineOrigin,maintenanceMs)]);
  if(detail.id&&detail.id!==sessionId)fail('压缩引擎会话身份不一致');
  if(!wire.ok||wire.role!=='user'||wire.truncated||wire.text!==request.wireText)fail('引擎ref与受验原始主人消息不一致');
  const closureRef=closure?await findWireRef(detail,closure.wireText,sessionId,args.closureRef,engineOrigin,maintenanceMs):null;if(args.closureRef&&!closureRef)fail('引擎关闭ref与受验后续主人消息不一致');
  const block=detail.blockDetails?.find(item=>item.blockId===args.blockId&&item.active);if(!block||typeof block.summary!=='string'||!block.summary.includes(request.text))fail('摘要缺少同一原请求的逐字依据');
  const objectives=objectiveLines(block.summary),anchors=words(request.text),matches=objectives.filter(line=>anchors.every(term=>line.includes(term)));
  const goalLine=args.goalLine??(matches.length===1?matches[0]:null);if(!anchors.length||!goalLine||!matches.includes(goalLine)||block.summary.split('\n').filter(line=>line===goalLine).length!==1)fail('当前目标不能唯一绑定原请求');
  let reviewedSummaryReference=null;if(args.mode==='reviewed-summary-reference'){const start=block.summary.indexOf(request.text);if(start<0||block.summary.indexOf(request.text,start+request.text.length)>=0)fail('人工旧摘要引用需要唯一完整原话span');reviewedSummaryReference={kind:'reviewed-summary-reference',quote:request.text,start,quoteSha256:sha(request.text),eventSha256:request.eventSha256};}
  if(liveRequests().some(source=>source.id!==found?.source.id&&!(source.text===request.text&&Math.abs(source.occurred_at-request.occurredAt)<180000)&&words(source.text).some(term=>anchors.includes(term))))fail('同一对象还有现行事项，不能从旧摘要推断目标归属');
  if(identity!==JSON.stringify([owner(),persona()])||stateRevision!==revision())fail('身份或事项状态在读取期间已变化');
  const plan={sessionId,engineOrigin,personaId:persona(),ownerId:owner(),requestSeq:args.requestSeq,requestRef:ref,status,request,closure,closureRef,reviewedSummaryReference,existingSourceId:found?.source.id??null,existingInstanceId:found?.intent.id??null,existingBinding:found?.binding??null,block:{id:block.blockId,summarySha256:sha(block.summary)},goalLine,scope:scope(),stateRevision,validUntil:temporal.valid_until};
  if(closure){
   const temporary=new V5Runtime({file:':memory:',clock:()=>runtime.clock()});try{const s=temporary.addScope({persona_id:persona(),scope:'private:'+owner()}).id;temporary.ingest({scope:s,...nativeSource(request,args.sessionId),process:true});const result=temporary.ingest({scope:s,...nativeSource(closure,args.sessionId),process:true});const candidates=temporary.intentClosureCandidates({scope:s,source_id:result.source_id,status});if(candidates.length!==1)fail('后续原话不能独立证明该日期的实例已完成或取消');}finally{temporary.close();}
  }
  return {ok:true,previewOnly:true,expectedRevision:sha(plan),plan};
 }
 async function apply(args={}){
  if(!active()||stopped)fail('模块未处于可维护状态');const checked=await preview(args);if(args.expectedRevision!==checked.expectedRevision)fail('预览已变化，请重新核对');
  const plan=checked.plan;let item,source,closureSourceId=null;
  if(plan.existingInstanceId){item=runtime.memory(plan.existingInstanceId,plan.scope);source=runtime.store.getSource(plan.existingSourceId);}
  else{const result=runtime.ingest({scope:plan.scope,...nativeSource(plan.request,plan.sessionId),process:true});source=runtime.store.getSource(result.source_id);item=runtime.store.getMemory('intent:raw:'+source.id);}
  if(!item||!source)fail('未取得可验证的事项实例');
  if(plan.status==='expired'){runtime.migrateTemporalIntents({scope:plan.scope,include_patterns:false});item=runtime.memory(item.id);if(item.attributes.status!=='expired')fail('原事项没有按原时限过期');}
  else{const receipt=runtime.ingest({scope:plan.scope,...nativeSource(plan.closure,plan.sessionId),process:true});closureSourceId=receipt.source_id;const candidates=runtime.intentClosureCandidates({scope:plan.scope,source_id:receipt.source_id,status:plan.status}).filter(candidate=>candidate.id===item.id);if(candidates.length!==1)fail('真实事项当前无法唯一收口');runtime.closeIntentFromSource(candidates[0]);}
  const map=bindings();map[source.id]={...plan.request,sessionId:plan.sessionId,scope:plan.scope};if(plan.closure)map[closureSourceId]={...plan.closure,sessionId:plan.sessionId,scope:plan.scope};runtime.store.setMeta(BINDINGS,map);
  const template={sessionId:plan.sessionId,personaId:persona(),ownerId:owner(),instanceId:item.id,originSourceId:source.id,requestRef:plan.requestRef,...(plan.closureRef?{closureRef:plan.closureRef}:{}),...(plan.reviewedSummaryReference?{reviewedSummaryReference:plan.reviewedSummaryReference}:{}),block:plan.block,goalLine:plan.goalLine};
  templates=templates.filter(item=>!(item.instanceId===template.instanceId&&item.block.id===template.block.id));templates.push(template);templates=templates.slice(-128);runtime.store.setMeta(META,templates);
  const policy=publish();return {ok:true,applied:true,instanceId:item.id,status:runtime.memory(item.id).attributes.status,entries:policy.entries.length,policySha256:sha(JSON.stringify(policy,null,2)+'\n'),originalEventsModified:false,storedSummaryModified:false};
 }
 function recordIngress({msg,receipt}={}){
  if(stopped||!active()||msg?.kind!=='private'||msg.raw?.simulated||String(msg.userId)!==owner()||msg.chatId!=='private:'+owner()||!msg.messageId)return;
  const source=runtime.store.getSource(receipt?.source_id);if(source?.scope!==scope()||source.role!=='user'||source.provenance?.kind!=='host_message'||source.text!==msg.text||String(source.provenance.host_message_id)!==String(msg.messageId)||source.occurred_at!==Math.round(Number(msg.raw?.time)*1000))return;
  ingress.set(source.id,{sourceId:source.id,at:runtime.clock()});while(ingress.size>64)ingress.delete(ingress.keys().next().value);
 }
 function bindPrompt(content,info){
  const sid=biliSession(info?.sessionId);pendingNative.delete(sid);
  if(stopped||!active()||!ownSession(info?.sessionId)||info?.chat?.kind!=='private'||info.chat.chatId!=='private:'+owner()||!Array.isArray(content))return;
  const agents=service('agents'),session=agents?.get?.(info.sessionId)?.session??agents?.get?.(bareSession(info.sessionId))?.session;
  if(!session||!Number.isSafeInteger(session.seq)||bareSession(session.id)!==bareSession(info.sessionId))return;
  const blocks=content.filter(block=>block.type==='text'&&/^【私聊】\[/.test(block.text??''));if(blocks.length!==1)return;
  const now=runtime.clock(),matches=[...ingress.values()].filter(row=>now-row.at>=0&&now-row.at<=180000).filter(row=>{const source=runtime.store.getSource(row.sourceId);return source?.scope===scope()&&blocks[0].text.endsWith('：'+source.text);});
  // Consume even ambiguous candidates: an unobserved later append must never
  // borrow a stale ingress receipt from an earlier prompt.
  for(const row of matches)ingress.delete(row.sourceId);if(matches.length!==1)return;
  pendingNative.set(sid,{...matches[0],wireText:blocks[0].text,minSeq:session.seq,notBefore:now});
 }
 function observeNative(session,event){
  if(stopped||!active()||!ownSession(session?.id)||contextKinds.has(event?.data?.source?.kind)||event?.type!=='user/message')return;
  let message;try{message=ownerEvent(event,owner());}catch{return;}
  const sid=biliSession(session.id),pending=pendingNative.get(sid);if(!pending||event.seq<pending.minSeq||event.time<pending.notBefore)return;pendingNative.delete(sid);
  if(event.time-pending.notBefore>180000||message.wireText!==pending.wireText)return;
  const s=scope(),source=runtime.store.getSource(pending.sourceId);if(source?.scope!==s||source.role!=='user'||source.text!==message.text||source.persona_id!==persona())return;
  if(!intentRequest(source.text)&&!currentIntents().some(item=>item.attributes.closure?.source_id===source.id))return;
  const map=bindings(),prior=map[source.id];if(prior&&prior.messageId!==message.messageId)return;map[source.id]={...message,nativeSessionId:session.id,sessionId:biliSession(session.id),scope:s};runtime.store.setMeta(BINDINGS,map);publish();
 }
 async function refresh(session){
  if(stopped||!active()){publish();return;}if(!ownSession(session?.id))return;
  const identity=JSON.stringify([owner(),persona()]);
  const sessionId=biliSession(session.id);runtime.migrateTemporalIntents({scope:scope(),include_patterns:false});
  const map=bindings(),eligible=currentIntents().filter(item=>terminalIntent(item.attributes.status)&&map[originSource(runtime,item)?.id]).slice(-16);
  const fingerprint=sha([owner(),persona(),sessionId,eligible.map(item=>[item.id,item.revision,map[originSource(runtime,item).id].eventSha256,map[item.attributes.closure?.source_id]?.eventSha256])]);if(fingerprint===lastFingerprint&&!(pendingRefs&&runtime.clock()-lastRefreshAt>=60000)){publish();return;}
  if(!eligible.length){publish();lastFingerprint=fingerprint;return;}
  if(busy)return busy;
  busy=(async()=>{
   const engineOrigin=await origin(),detail=await get('/__bili/sessions/'+encodeURIComponent(sessionId)+'/detail',engineOrigin);if(stopped||!active())return;if(identity!==JSON.stringify([owner(),persona()])){publish();return;}pendingRefs=false;const requests=liveRequests();
   for(const item of eligible){
    const source=originSource(runtime,item),binding=map[source.id];if(binding.sessionId!==sessionId)continue;
    const anchors=words(source.text);if(hasAlternative(source,anchors,requests))continue;
    const requestRef=await findWireRef(detail,binding.wireText,sessionId,null,engineOrigin);if(!requestRef){pendingRefs=true;continue;}
    const close=map[item.attributes.closure?.source_id],closureRef=close?await findWireRef(detail,close.wireText,sessionId,null,engineOrigin):null;if(close&&!closureRef)pendingRefs=true;
    for(const block of (detail.blockDetails??[]).filter(block=>block.active&&typeof block.summary==='string'&&block.summary.includes(source.text))){const goals=objectiveLines(block.summary).filter(line=>anchors.length&&anchors.every(term=>line.includes(term)));if(goals.length!==1)continue;const blockHash=sha(block.summary),prior=templates.find(row=>row.instanceId===item.id&&row.originSourceId===source.id&&row.requestRef===requestRef&&row.goalLine===goals[0]&&row.block.id===block.blockId&&row.block.summarySha256===blockHash),reviewed=prior?.reviewedSummaryReference;const template={sessionId,personaId:persona(),ownerId:owner(),instanceId:item.id,originSourceId:source.id,requestRef,...(closureRef?{closureRef}:{}),...(reviewed?{reviewedSummaryReference:reviewed}:{}),block:{id:block.blockId,summarySha256:blockHash},goalLine:goals[0]};templates=templates.filter(row=>!(row.instanceId===item.id&&row.block.id===block.blockId));templates.push(template);}
   }
   if(stopped||!active())return;if(identity!==JSON.stringify([owner(),persona()])){publish();return;}templates=templates.slice(-128);runtime.store.setMeta(META,templates);publish();lastFingerprint=fingerprint;lastRefreshAt=runtime.clock();
  })().finally(()=>{busy=null;});return busy;
 }
 const stored=runtime.store.meta(META,[]);templates=Array.isArray(stored)?stored.filter(row=>row&&typeof row.block?.id==='string').slice(-128):[];
 if(typeof api.dsh?.on==='function'){
  offs.push(api.dsh.on('session/event',(session,event)=>{try{observeNative(session,event);}catch(error){onError(error);}}));
  offs.push(api.dsh.on('agent/request',async({agent},next)=>{try{await refresh(agent?.session);}catch(error){onError(error);}return next();},{global:true}));
 }
 return {preview,apply,refresh,publish,recordIngress,bindPrompt,observeNative,status:()=>({sourceBound:true,entries:published().entries.length,last}),async dispose(){stopped=true;ingress.clear();pendingNative.clear();offs.reverse().forEach(off=>off?.());await busy?.catch(()=>{});publish();}};
}
