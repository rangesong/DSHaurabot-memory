import {createHash,randomUUID} from 'node:crypto';
import {readFileSync,writeFileSync,appendFileSync} from 'node:fs';
import {mkdir,writeFile,rename,unlink} from 'node:fs/promises';
import {dirname} from 'node:path';
import {performance} from 'node:perf_hooks';

const CAMPAIGN='owner-latency-20261205-v1';
const WINDOW_MS=30*60*1000,SLOW_MS=60*1000,MAX_SLOW=3,MAX_EVENTS=192;
const ref=value=>typeof value==='string'&&/^[A-Za-z0-9_.:/-]{1,180}$/.test(value)?value:null;
const integer=value=>Number.isSafeInteger(value)&&value>=0?value:null;
const source=value=>['aurabot','schedule','user','runtime-context'].includes(value)?value:'other';
const chars=message=>(Array.isArray(message?.content)?message.content:[]).reduce((n,b)=>n+(b?.type==='text'&&typeof b.text==='string'?b.text.length:0),0);
const boundary={upstream_first_byte:'unknown',upstream_finish:'unknown',guard_before:'unknown',guard_after:'unknown',qq_to_input_link:'unknown'};

/** Passive metadata only. No request, cancellation, retry or content mutation capability. */
export class OwnerLatencyObservation {
  constructor(api,{clock=Date.now,monotonic=()=>performance.now()}={}){
    Object.assign(this,{api,clock,monotonic});this.off=[];this.calls=new Map();this.frames=new Map();this.claims=new Map();this.closed=false;this.state=null;this.io=null;this.dirty=false;
  }
  owner(){try{return String(this.api.config?.()?.ownerQQ??'');}catch{return '';}}
  scope(){return createHash('sha256').update(this.owner()).digest('hex');}
  ownerSession(id){
    try{
      if(!ref(id)||!this.owner()||id.startsWith('thinkstar-panel-evaluation:'))return false;
      const candidates=[id,id.startsWith('session-')?id.slice(8):'session-'+id];
      const routes=candidates.map(key=>this.api.core?.hub?.chatOfSession?.(key)).filter(Boolean);
      return routes.length>0&&routes.every(route=>route==='private:'+this.owner());
    }catch{return false;}
  }
  enabled(){
    if(this.closed||!this.state||this.state.scope_hash!==this.scope()||this.state.stop_reason)return false;
    if(this.clock()>=this.state.deadline){this.finish('window_elapsed');return false;}
    return true;
  }
  start(){
    try{
      if(!this.owner()||typeof this.api.dataDir!=='function')return;
      this.file=this.api.dataDir('owner-latency-observation.json');this.controlFile=this.api.dataDir('owner-latency-observation.window.jsonl');
      const initial={campaign:CAMPAIGN,scope_hash:this.scope(),started_at:this.clock(),deadline:this.clock()+WINDOW_MS,slow_requests:0,stop_reason:null};
      let control;
      try{control=this.readControl();}catch(error){
        if(error.code!=='ENOENT')return;
        // One tiny synchronous create fixes the campaign boundary before HMR can race
        // the asynchronous event checkpoint. This is never on the chunk path.
        try{writeFileSync(this.controlFile,JSON.stringify(initial)+'\n',{flag:'wx',mode:0o600});control=initial;}catch{return;}
      }
      if(control.campaign!==CAMPAIGN||control.scope_hash!==this.scope()||control.deadline-control.started_at!==WINDOW_MS||!Number.isFinite(control.started_at)||!Number.isSafeInteger(control.slow_requests)||control.slow_requests<0||control.slow_requests>MAX_SLOW||![null,'window_elapsed','slow_request_limit','diagnostic_io_error'].includes(control.stop_reason))return;
      let previous;
      try{previous=JSON.parse(readFileSync(this.file,'utf8'));}catch(error){if(error.code!=='ENOENT')return;}
      if(previous){
        // A reload must not rearm a finished campaign or inherit another owner.
        if(previous.campaign!==CAMPAIGN||previous.scope_hash!==this.scope()||!Number.isFinite(previous.deadline)||!Array.isArray(previous.events)||!Number.isSafeInteger(previous.slow_requests))return;
        this.state={...previous,...control,events:previous.events.slice(-MAX_EVENTS)};
      }else this.state={...control,slow_threshold_ms:SLOW_MS,max_slow_requests:MAX_SLOW,evidence_boundary:{...boundary},events:[]};
      if(!this.enabled())return;
      this.record('observer_attached');this.flush();
      this.timer=setTimeout(()=>this.finish('window_elapsed'),Math.max(1,this.state.deadline-this.clock()));this.timer.unref?.();
      const listen=(name,fn,host=false)=>{
        const on=host?this.api.on?.bind(this.api):this.api.dsh?.on?.bind(this.api.dsh);
        if(!on)return;const dispose=on(name,payload=>{try{if(this.enabled())fn(payload);}catch{}});if(typeof dispose==='function')this.off.push(dispose);
      };
      for(const kind of ['inserted','claimed','discarded'])listen('agent/inbox/'+kind,p=>{
        const sid=p?.agent?.session?.id,id=ref(p?.message?.id);if(!this.ownerSession(sid)||!id)return;
        const turn=integer(p.turn);if(kind==='claimed'&&turn!==null){this.claims.set(sid,{turn,input_id:id});if(this.claims.size>8)this.claims.delete(this.claims.keys().next().value);}
        this.record('inbox_'+kind,{session_id:sid,input_id:id,turn,source_kind:source(p.message?.source?.kind),text_chars:chars(p.message)});
      });
      listen('agent/assistant-stream',p=>this.sdkFrame(p));
      listen('message',p=>{
        if(p?.chatId!=='private:'+this.owner()||String(p?.userId)!==this.owner()||p?.raw?.simulated||p?.role==='assistant'||p?.source?.kind&&p.source.kind!=='user')return;
        const stamp=Number(p.raw?.time);this.record('qq_ingress',{qq_message_id:ref(String(p.messageId??'')),received_at:Number.isFinite(stamp)&&stamp>0?Math.round(stamp*1000):null,text_chars:typeof p.text==='string'?p.text.length:0,input_id:null,link:'unknown'});
      },true);
      listen('activity',p=>{
        if(p?.simulated||p?.chatId!=='private:'+this.owner()||p?.kind!=='out'||p?.deliveryConfirmed!==true)return;
        const ids=Array.isArray(p.messageIds)?p.messageIds.map(v=>ref(String(v))).filter(Boolean).slice(0,32):[];
        this.record('qq_delivery_confirmed',{qq_message_ids:ids,text_chars:typeof p.reply==='string'?p.reply.length:0,input_id:null,attempt_id:null,link:'unknown'});
      },true);
    }catch{this.state=null;}
  }
  readControl(){
    const body=readFileSync(this.controlFile,'utf8');if(body.length>8192)throw Error('Invalid diagnostic boundary');
    const rows=body.trim().split('\n');if(rows.length>8)throw Error('Invalid diagnostic boundary');return JSON.parse(rows.at(-1));
  }
  checkpointControl(){
    const {campaign,scope_hash,started_at,deadline,slow_requests,stop_reason}=this.state;
    try{appendFileSync(this.controlFile,JSON.stringify({campaign,scope_hash,started_at,deadline,slow_requests,stop_reason})+'\n',{mode:0o600});}
    catch{this.state.stop_reason='diagnostic_io_error';}
  }
  record(stage,metadata={}){
    if(!this.enabled())return;
    this.state.events.push({stage,at:this.clock(),...metadata});if(this.state.events.length>MAX_EVENTS)this.state.events.shift();this.dirty=true;
    if(!this.checkpoint){this.checkpoint=setTimeout(()=>{this.checkpoint=null;this.flush();},1000);this.checkpoint.unref?.();}
  }
  sdkFrame({agent,frame}={}){
    const sid=ref(agent?.session?.id),attempt=ref(frame?.attemptId);if(!sid||!attempt)return;
    // Global SDK chunk events also include foreign agents. Only a validated start
    // can admit an attempt; never reread the host's persistent route map for an
    // unobserved chunk/end. Tracked owner frames retain the live privacy check.
    if(frame.type!=='start'&&this.frames.get(sid)?.attempt_id!==attempt)return;
    if(!this.ownerSession(sid))return;
    if(frame.type==='start'){
      const turn=integer(frame.turn),claim=this.claims.get(sid),binding={attempt_id:attempt,turn,step:integer(frame.step),input_id:claim?.turn===turn?claim.input_id:null};
      this.frames.set(sid,{...binding,first:false});if(this.frames.size>8)this.frames.delete(this.frames.keys().next().value);
      this.record('sdk_attempt_start',{session_id:sid,...binding});
    }else{
      const current=this.frames.get(sid);if(current?.attempt_id!==attempt)return;
      if(frame.type==='chunk'&&!current.first){current.first=true;this.record('sdk_first_chunk',{session_id:sid,attempt_id:attempt,chunk_type:ref(frame.chunk?.type),frame_at:integer(frame.time)});}
      if(frame.type==='end'){
        this.record('sdk_attempt_end',{session_id:sid,attempt_id:attempt,outcome:frame.outcome?.kind==='committed'?'committed':'abandoned',seq:frame.outcome?.kind==='committed'?integer(frame.outcome.seq):null,event_type:['assistant/message','assistant/attempt'].includes(frame.outcome?.eventType)?frame.outcome.eventType:null});
        this.frames.delete(sid);this.flush();
      }
    }
  }
  prepared({sessionId,inputContext,text}){
    try{if(this.enabled()&&this.ownerSession(sessionId))this.record('thinkstar_context_prepared',{session_id:sessionId,input_id:ref(inputContext?.inputId),text_chars:typeof text==='string'?text.length:0});}catch{}
  }
  begin(request){
    try{
    if(!this.enabled()||!this.ownerSession(request?.sessionId))return null;
    const latest=request.messages?.filter(m=>m?.role==='user'&&m.source?.kind!=='runtime-context').at(-1),candidate=this.frames.get(request.sessionId),frame=candidate?.input_id===latest?.id?candidate:null;
    const call={id:randomUUID(),session_id:request.sessionId,input_id:frame?ref(frame.input_id):null,attempt_id:frame?.attempt_id??null,turn:frame?.turn??null,step:frame?.step??null,started:this.monotonic(),first:false,finish:false,delta_chars:0,final_text_chars:0};
    this.calls.set(call.id,call);if(this.calls.size>16)this.calls.delete(this.calls.keys().next().value);
    this.record('middleware_enter',{call_id:call.id,session_id:call.session_id,input_id:call.input_id,attempt_id:call.attempt_id,turn:call.turn,step:call.step,latest_visible_input_id:ref(latest?.id),input_binding:frame?'sdk_claim_and_attempt':'unconfirmed',source_kind:source(latest?.source?.kind),speaker_role:['owner','guest'].includes(latest?.source?.speaker?.role)?latest.source.speaker.role:null,provider:ref(request.provider),model:ref(request.model),input_text_chars:chars(latest),boundary:'local_middleware_downstream'});return call;
    }catch{return null;}
  }
  dispatch(call,next){
    if(!call)return next();
    try{this.record('middleware_dispatch',{call_id:call.id});}catch{return next();}let stream;
    try{stream=next();}catch(error){try{this.ended(call,'dispatch_threw');}catch{}throw error;}
    return this.wrap(stream,call);
  }
  async *wrap(stream,call){
    let outcome='interrupted';
    try{
      for await(const chunk of await stream){
        try{if(this.enabled()){
          if(!call.first){call.first=true;this.record('middleware_first_chunk',{call_id:call.id,chunk_type:ref(chunk?.type)});}
          if(chunk?.type==='text-delta'&&typeof chunk.text==='string')call.delta_chars+=chunk.text.length;
          if(chunk?.type==='block-end'&&chunk.block?.type==='text'&&typeof chunk.block.text==='string')call.final_text_chars+=chunk.block.text.length;
          if(chunk?.type==='finish'){call.finish=true;outcome=ref(chunk.reason?.kind)??'unknown';this.record('middleware_finish',{call_id:call.id,reason:outcome});}
        }}catch{}
        yield chunk;
      }
    }catch(error){outcome='stream_threw';throw error;}
    finally{try{this.ended(call,outcome);}catch{}}
  }
  ended(call,outcome){
    if(!this.calls.delete(call.id)||!this.enabled())return;
    const elapsed=Math.max(0,this.monotonic()-call.started);
    this.record('middleware_end',{call_id:call.id,outcome,elapsed_ms:elapsed,delta_chars:call.delta_chars,final_text_chars:call.final_text_chars,finish_seen:call.finish});
    if(elapsed>=SLOW_MS){this.state.slow_requests++;this.checkpointControl();}
    if(this.state.slow_requests>=MAX_SLOW)this.finish('slow_request_limit');else this.flush();
  }
  receiptSettled(call,completion,count){try{if(call)this.record('thinkstar_receipt_settled',{call_id:call.id,completion:ref(completion),receipt_count:integer(count)});}catch{}}
  finish(reason){
    if(!this.state||this.state.stop_reason)return;this.state.stop_reason=reason;this.state.stopped_at=this.clock();this.checkpointControl();this.dirty=true;clearTimeout(this.timer);clearTimeout(this.checkpoint);this.checkpoint=null;this.flush();
  }
  flush(){
    if(!this.state||!this.file||!this.dirty||this.io)return this.io;
    this.io=(async()=>{
      while(this.dirty){
        this.dirty=false;const payload=JSON.stringify(this.state),temp=this.file+'.'+randomUUID()+'.tmp';
        try{await mkdir(dirname(this.file),{recursive:true});await writeFile(temp,payload,{flag:'wx',mode:0o600});await rename(temp,this.file);}
        catch{try{await unlink(temp);}catch{}this.state.stop_reason='diagnostic_io_error';this.checkpointControl();this.dirty=false;break;}
      }
    })().catch(()=>{}).finally(()=>{this.io=null;if(this.dirty)this.flush();});return this.io;
  }
  status(){return {recording:this.enabled(),campaign:CAMPAIGN,deadline:this.state?.deadline??null,slow_requests:this.state?.slow_requests??0,stop_reason:this.state?.stop_reason??null,evidence_boundary:{...boundary}};}
  stop(){this.closed=true;clearTimeout(this.timer);clearTimeout(this.checkpoint);for(const off of this.off.splice(0)){try{off();}catch{}}this.calls.clear();this.frames.clear();this.claims.clear();this.flush();}
}
