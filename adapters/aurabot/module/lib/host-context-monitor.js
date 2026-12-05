import { randomUUID } from 'node:crypto';
import { digest } from '../../../../core/v5-store.js';
import { OwnerLatencyObservation } from './owner-latency-observation.js';

const number=value=>Number.isFinite(value)&&value>=0?value:null;
const sameRoute=(a,b)=>!!a?.provider&&a.provider===b?.provider&&a.model===b?.model;
const textBlocks=message=>(message?.content??[]).filter(block=>block.type==='text'&&typeof block.text==='string').map(block=>block.text);
const snapshotText=text=>text.replace(/<\/system-reminder\s*>/gi,tag=>`<\\${tag.slice(1)}`);
const packetFingerprint=row=>digest([row.context??[],row.dialogue_strategy??null,row.host_context_ids??[]]);
const inputUsage=usage=>{
  const fresh=number(usage?.inputTokens),cached=number(usage?.cacheReadTokens??0),written=number(usage?.cacheWriteTokens??0);
  return fresh!==null&&cached!==null&&written!==null?fresh+cached+written:null;
};
const contextMessage=event=>event.type==='assistant/message'||event.type==='tool/result'?event.data?.message:['user/message','system/message','developer/message'].includes(event.type)?event.data?.message??event.data:null;

/** Optional, read-only DSH services. Never rewrite a frozen request or intercept sending. */
export class HostContextMonitor {
  constructor(api,{active,load,save,valid,onCompletion=()=>{},clock=Date.now}){
    Object.assign(this,{api,active,load,save,valid,onCompletion,clock});
    this.pending=new Map();this.isolatedSessions=new Map();this.windowEvidence=new Map();this.connected=false;this.closed=false;
    this.summary={requests:0,completed:0,failed:0,last:null};
    this.latency=new OwnerLatencyObservation(api,{clock});
  }
  service(name){try{return this.api.dsh?.get?.(name)??this.api.dsh?.[name];}catch{return null;}}
  sessionCandidates(id){if(typeof id!=='string'||!id)return [];return [id,id.startsWith('session-')?id.slice(8):'session-'+id];}
  agent(id){try{for(const candidate of this.sessionCandidates(id)){const agent=this.service('agents')?.get?.(candidate);if(agent)return agent;}return null;}catch{return null;}}
  session(id){try{for(const candidate of this.sessionCandidates(id)){const session=this.isolatedSessions.get(candidate)?.session??this.service('agents')?.get?.(candidate)?.session??this.service('sessions')?.get?.(candidate);if(session)return session;}return null;}catch{return null;}}
  bindIsolated(session,cap){
    if(!/^thinkstar-panel-evaluation:[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(session?.id??'')||this.agent(session.id))throw Error('隔离验证不能绑定真实宿主会话');
    if(!this.isolatedSessions.has(session.id)&&this.isolatedSessions.size>=4)throw Error('隔离请求数量过多');this.isolatedSessions.set(session.id,{session,cap});
  }
  isIsolated(id){return typeof id==='string'&&this.isolatedSessions.has(id);}
  isolatedCap(id){return this.isolatedSessions.get(this.session(id)?.id??id)?.cap;}
  releaseIsolated(id){this.isolatedSessions.delete(id);this.pending.delete(id);}
  start(){
    this.latency.start();
    try{
      if(typeof this.api.dsh?.on==='function'){
        this.off=this.api.dsh.on('llm/stream',(request,next)=>this.observe(request,next));
        this.connected=typeof this.off==='function';
      }
    }catch{this.connected=false;}
  }
  stop(){this.closed=true;this.latency.stop();try{this.off?.();}finally{this.pending.clear();this.isolatedSessions.clear();this.windowEvidence.clear();this.connected=false;}}
  status(){return {request_observer:this.connected,session_meter:typeof this.service('tokenMeter')?.measure==='function',...this.summary,latency_observation:this.latency.status()};}
  compressedInputEvidence(sessionId,session,selection){
    try{
      const config=this.api.config?.(),owner=String(config?.ownerQQ??''),governance=config?.ext?.['history-vault'];
      if(!owner||config?.enabled===false||config?.modules?.['history-vault']?.enabled===false||governance?.enabled===false||governance?.contextDedupEnabled===false||governance?.contextEngine!=='existing')return null;
      const origin=new URL(governance.contextCompressionOrigin);
      if(origin.protocol!=='http:'||!['127.0.0.1','localhost','[::1]'].includes(origin.hostname)||origin.username||origin.password||origin.pathname!=='/'||origin.search||origin.hash)return null;
      const chat=this.sessionCandidates(sessionId).map(id=>this.api.core?.hub?.chatOfSession?.(id)).find(Boolean);
      if(chat!=='private:'+owner||this.api.use?.('history-vault')?.preparationPolicyStatus?.()?.connected!==true||typeof session?.snapshotEvents!=='function')return null;
      const endSeq=session.seq;if(!Number.isSafeInteger(endSeq)||endSeq<0)return null;
      const id=session.id??sessionId,key=JSON.stringify([endSeq,selection.provider,selection.model]),cached=this.windowEvidence.get(id);
      let evidence=cached?.key===key?cached.evidence:null;
      if(cached?.key!==key){
        // Existing, immutable session events already contain provider usage. No probe or request is made.
        const events=session.snapshotEvents(Math.max(0,endSeq-256),endSeq),completed=new Set(events.filter(event=>event.type==='turn/end'&&event.data?.reason?.kind==='completed').map(event=>event.data.turn));
        for(let index=events.length-1;index>=0;index--){
          const event=events[index],data=event.data;
          if(event.type!=='assistant/message'||data?.interrupted||!completed.has(data?.turn)||!sameRoute(data.message?.source,selection))continue;
          const prompt=inputUsage(data.usage);if(prompt===null||!Number.isFinite(event.time))continue;
          let growth=0,newEvents=0;
          for(const [offset,later]of events.slice(index).entries()){const message=contextMessage(later);if(message){growth+=Math.ceil(JSON.stringify(message).length/2)+16;if(offset>0)newEvents++;}}
          evidence={provider:selection.provider,model:selection.model,input_tokens:prompt,context_growth_estimate:growth,new_context_events:newEvents,at:event.time,seq:event.seq,source:'completed_session_provider_usage'};break;
        }
        this.windowEvidence.set(id,{key,evidence});while(this.windowEvidence.size>16)this.windowEvidence.delete(this.windowEvidence.keys().next().value);
      }
      if(!evidence)return null;
      const age=this.clock()-evidence.at;
      // A long idle does not invalidate unchanged context; active evidence is bounded to six hours.
      const ageAllowed=age>=0&&(age<=6*3600000||evidence.new_context_events===0);
      return ageAllowed?evidence:null;
    }catch{return null;}
  }
  budget({sessionId,content=[],stableCost=0,cap}){
    const fallback={mode:'module_cap_fallback',cap,available:Math.max(0,cap-stableCost),complete_final_window_known:false};
    try{
      const session=this.session(sessionId),meter=this.service('tokenMeter');
      const context=session?.requestContext?.(),header=session?.requestHeader?.();
      const selection=this.agent(sessionId)?.model?.current?.()??header?.config;
      // Do not borrow the preceding model's capacity when a route has just changed.
      if(!sameRoute(context,selection)||!sameRoute(header?.config,selection)||!(context.contextWindow>0)||typeof meter?.measure!=='function')return fallback;
      const measured=meter.measure(session),occupied=number(measured.totalTokens);
      if(occupied===null)return fallback;
      const incoming=Math.ceil(JSON.stringify(content).length/2)+32;
      const outputReserve=number(header.config.maxTokens)??Math.max(2048,cap);
      // Later Aurabot additions and the refreshed system prompt are not yet admitted.
      const safetyReserve=Math.max(2048,Math.ceil(context.contextWindow*.05));
      const remaining=Math.max(0,Math.floor(context.contextWindow-occupied-incoming-outputReserve-safetyReserve-stableCost));
      const sizing={...fallback,mode:'host_meter_estimate',available:Math.min(fallback.available,remaining),context_window:context.contextWindow,occupied_estimate:occupied,incoming_estimate:incoming,output_reserve:outputReserve,safety_reserve:safetyReserve,meter_baseline:measured.baseline?.kind??'estimated'};
      if(occupied>=context.contextWindow&&measured.baseline?.kind==='estimated'){
        const evidence=this.compressedInputEvidence(sessionId,session,selection);
        if(evidence){
          const effective=evidence.input_tokens+evidence.context_growth_estimate;
          const bounded=Math.max(0,Math.floor(context.contextWindow-effective-incoming-outputReserve-safetyReserve-stableCost));
          if(bounded>0)return {...sizing,mode:'verified_compression_supplement',available:Math.min(fallback.available,3072,bounded),effective_input_estimate:effective,compression_evidence:evidence,complete_final_window_known:false};
        }
      }
      return sizing;
    }catch{return fallback;}
  }
  prepare(row,{sessionId,chatId,text,inputContext=null,referenceVersions=[]}){
    if(!this.connected||!sessionId||!text||this.closed)return;
    sessionId=this.session(sessionId)?.id??sessionId;
    const now=this.clock();
    for(const [id,rows]of this.pending){for(const [key,value]of rows)if(now-value.at>30*60000)rows.delete(key);if(!rows.size)this.pending.delete(id);}
    if(!this.pending.has(sessionId))this.pending.set(sessionId,new Map());
    const binding=inputContext?.protocol==='aurabot-input-context/v1'&&typeof inputContext.inputId==='string'&&inputContext.inputId&&inputContext.packetId===row.id&&inputContext.sectionName===`aurabot-input-context:${inputContext.inputId}:${row.id}`&&inputContext.textHash===digest(text)?inputContext:null;
    // An invalid requested native binding must never silently become body matching.
    if(inputContext&&!binding)return;
    this.latency.prepared({sessionId,inputContext:binding,text});
    const rows=this.pending.get(sessionId);rows.set(row.id,{id:row.id,scope:row.scope,chatId,text,at:now,fingerprint:packetFingerprint(row),referenceVersions:referenceVersions.map(ref=>({...ref})),...(binding?{messageId:binding.inputId,inputContext:{...binding}}:{})});
    while(rows.size>8)rows.delete(rows.keys().next().value);
    while(this.pending.size>32)this.pending.delete(this.pending.keys().next().value);
  }
  live(prepared){
    if(this.closed||!this.active()||this.clock()-prepared.at>30*60000)return null;
    const row=this.load(prepared.id);
    return row?.scope===prepared.scope&&packetFingerprint(row)===prepared.fingerprint&&(row.context?.length||row.dialogue_strategy?.text)&&this.valid(row,prepared.chatId,prepared)?row:null;
  }
  measureRequest(request){
    try{
      const session=this.session(request.sessionId),context=session?.requestContext?.(),meter=this.service('tokenMeter');
      if(!sameRoute(context,request)||typeof meter?.measure!=='function')return null;
      const measured=meter.measure(session),tokens=number(measured.totalTokens);
      if(tokens===null)return null;
      const reserved=number(request.maxTokens);
      return {context_window:context.contextWindow??null,input_estimate:tokens,output_reserve:reserved,remaining_estimate:context.contextWindow>0&&reserved!==null?Math.max(0,context.contextWindow-tokens-reserved):null,precision:'host_meter_estimate',stage:'dsh_llm_boundary'};
    }catch{return null;}
  }
  observe(request,next){
    if(this.closed||!this.active())return next();
    let latency=null;try{latency=this.latency.begin(request);}catch{}
    const dispatch=()=>this.latency.dispatch(latency,next);
    let attempts=[];
    try{
      const rows=this.pending.get(request?.sessionId);
      if(rows?.size){
        // Historical injected packets also occur in later requests. Only the current user message is binding evidence.
        const latest=(request.messages??[]).filter(message=>message?.source?.kind==='aurabot'&&message.role!=='assistant').at(-1);
        const blocks=latest?textBlocks(latest):[];
        const snapshot=(request.messages??[]).filter(message=>message?.role==='user'&&message.source?.kind==='runtime-context').at(-1);
        const included=prepared=>{
          if(!prepared.inputContext)return blocks.some(text=>text.includes(prepared.text));
          if(prepared.messageId!==latest?.id||snapshot?.source?.form!=='snapshot'||!Array.isArray(snapshot.source.sections))return false;
          const sections=snapshot.source.sections.filter(section=>section.name===prepared.inputContext.sectionName);
          return sections.length===1&&sections[0].text===prepared.text&&digest(sections[0].text)===prepared.inputContext.textHash&&textBlocks(snapshot).some(text=>text.includes(snapshotText(prepared.text)));
        };
        const measurement=this.measureRequest(request);
        const matching=typeof latest?.id==='string'&&latest.id?[...rows.values()].filter(prepared=>(!prepared.messageId||prepared.messageId===latest.id)&&included(prepared)):[];
        const previouslyBound=matching.filter(prepared=>prepared.messageId===latest.id);
        const newestAt=Math.max(...matching.map(prepared=>prepared.at));
        const current=previouslyBound.length?previouslyBound:matching.filter(prepared=>prepared.at===newestAt);
        // Every packet contains its recall nonce. Ambiguous/copy-pasted packets do not bind old inputs.
        for(const prepared of current.length===1?current:[]){
          const row=this.live(prepared);if(!row||!included(prepared))continue;
          prepared.messageId=latest.id;
          const receipt={id:randomUUID(),session_id:request.sessionId,message_id:latest.id,at:this.clock(),stage:'observed_at_dsh_llm_boundary',provider:request.provider,model:request.model,included_ids:[...(row.host_context_ids??[])],window:measurement,completion:'pending',usage:null,isolated_evaluation:!!row.evaluation};
          if(prepared.inputContext)receipt.input_context={protocol:prepared.inputContext.protocol,input_id:prepared.messageId,packet_id:prepared.inputContext.packetId,section_name:prepared.inputContext.sectionName,text_hash:prepared.inputContext.textHash,snapshot_message_id:snapshot.id??null,reference_versions:prepared.referenceVersions.map(ref=>({...ref}))};
          row.request_inclusion='observed_at_dsh_llm_boundary';
          row.host_receipts=[...(row.host_receipts??[]),receipt].slice(-8);this.save(row);
          attempts.push({prepared,receipt});
        }
      }
    }catch{attempts=[];} // Observation must not break the host's request.
    if(!attempts.length)return dispatch();
    this.summary.requests++;this.summary.last={at:this.clock(),stage:'observed_at_dsh_llm_boundary',completion:'pending'};
    let stream;
    try{stream=dispatch();}catch(error){this.settle(attempts,'dispatch_threw',null,'',latency);throw error;}
    return this.wrap(stream,attempts,latency);
  }
  async *wrap(stream,attempts,latency=null){
    let completion='interrupted',usage=null;const blocks=new Map();
    try{
      for await(const chunk of await stream){
        if(chunk?.type==='block-end'&&chunk.block?.type==='text'&&typeof chunk.block.text==='string')blocks.set(chunk.index??blocks.size,chunk.block.text);
        if(chunk?.type==='usage'&&chunk.usage){
          const input=number(chunk.usage.inputTokens),output=number(chunk.usage.outputTokens);
          // DSH uses disjoint buckets: inputTokens excludes cached reads/writes.
          const cached=number(chunk.usage.cacheReadTokens??0),written=number(chunk.usage.cacheWriteTokens??0);
          const prompt=input!==null&&cached!==null&&written!==null?input+cached+written:null;
          usage={prompt_tokens:prompt,uncached_input_tokens:input,completion_tokens:output,total_tokens:prompt!==null&&output!==null?prompt+output:null,cache_read_tokens:cached,cache_write_tokens:written,known:prompt!==null&&output!==null,source:'dsh_llm_stream'};
        }
        if(chunk?.type==='finish')completion=['stop','tool-calls','max-tokens'].includes(chunk.reason?.kind)?'completed':chunk.reason?.kind??'unknown';
        yield chunk;
      }
    }catch(error){completion='stream_threw';throw error;}
    finally{this.settle(attempts,completion,usage,[...blocks.entries()].sort((a,b)=>a[0]-b[0]).map(([,text])=>text).join('\n'),latency);}
  }
  settle(attempts,completion,usage,text='',latency=null){
    if(this.closed)return;
    try{
      for(const {prepared,receipt}of attempts){
        const row=this.live(prepared);if(!row)continue;
        const target=row.host_receipts?.find(value=>value.id===receipt.id);if(!target)continue;
        Object.assign(target,{completion,usage,settled_at:this.clock(),...(completion==='completed'&&text?{output_digest:digest(text)}:{})});
        // Provider usage belongs to the whole call, never just this memory package.
        row.model_usage=usage;row.model_actual_use='unknown';row.actual_use='unknown';this.save(row);
        if(completion==='completed'&&text&&!row.evaluation)this.onCompletion({row,prepared,text,completion,usage,receipt:target});
      }
      if(completion==='completed')this.summary.completed++;else this.summary.failed++;
      this.summary.last={at:this.clock(),stage:'observed_at_dsh_llm_boundary',completion,usage};
      this.latency.receiptSettled(latency,completion,attempts.length);
    }catch{} // Privacy erasure or unload can invalidate an in-flight observation.
  }
}
