import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {mkdir,writeFile} from 'node:fs/promises';
import {join} from 'node:path';

const hash=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const bare=value=>String(value??'').replace(/^session-/,'');
const escape=value=>String(value).replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
const MARKER='输出完整性检查隔离了一条助手生成内容。被隔离的对话续写、时间和角色发言均未获认可，也未发送；不得据此推断主人说过什么或事情已经发生。';
const MAX_BUFFER_BYTES=16*1024*1024;

/** Ignore explicitly quoted examples, including multiline typographic quotations. */
function unquotedLines(text){
  const result=[];let fence=null,html=false,quoted=false;
  for(const line of String(text).split(/\r?\n/)){
    const trim=line.trim(),mark=/^(`{3,}|~{3,})/.exec(trim)?.[1];
    if(mark){if(!fence)fence=mark[0];else if(fence===mark[0])fence=null;continue;}
    if(fence)continue;
    if(/<(?:blockquote|pre|code)(?:\s|>)/i.test(trim))html=true;
    if(html){if(/<\/(?:blockquote|pre|code)>/i.test(trim))html=false;continue;}
    if(quoted||/^[“「『"]/.test(trim)){quoted=!/[”」』"]\s*[，。；.!?]?\s*$/.test(trim);continue;}
    if(/^\s*>|^(?: {4}|\t)/.test(line))continue;
    result.push(line);
  }
  return result.join('\n');
}

export function ownerOutputAnomaly(text,{ownerQQ,now=Date.now()}={}){
  if(!ownerQQ)return null;
  const visible=unquotedLines(text);
  const owner=new RegExp('^【私聊】\\s*\\[(?:[^\\]\\r\\n]*?\\s)?(?:[01]\\d|2[0-3]):[0-5]\\d(?::[0-5]\\d)?\\]\\s*[^\\r\\n]{0,100}?\\('+escape(ownerQQ)+'\\)[：:]','m').test(visible);
  if(!owner)return null;
  const reminder=/^\s*<system-reminder(?:\s[^>]*)?>/mi.test(visible);
  const samples=[...visible.matchAll(/^\s*Time sampled:\s*([^\r\n]+)/gmi)];
  // Native turn/step clock framing is distinct from the shorter legacy clock label.
  // Require the whole structural label and an ISO timestamp, not words such as "time" or "sample".
  const framed=[...visible.matchAll(/^\s*Time sampled while preparing turn \d+,\s*step \d+:\s*(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2}))(?:\[[A-Za-z_+/-]+\])?(?:<\/(?:antml|time)>)?\s*$/gmi)];
  const times=[...samples,...framed];
  const future=times.some(match=>{const at=Date.parse(match[1].trim());return Number.isFinite(at)&&at>now+60000;});
  const turn=framed.length>0||/^\s*(?:turn\s*\d+|<turn(?:\s|>))/mi.test(visible);
  return reminder&&(times.length||turn)||future&&turn?{reason:'fabricated_owner_and_runtime_envelope',owner_line:true,system_reminder:reminder,time_sample:times.length>0,future_time:future,turn_marker:turn}:null;
}

function assembledText(chunks){
  const blocks=new Map();
  for(const chunk of chunks){
    const index=chunk.index??0;
    if(chunk.type==='text-delta'&&!blocks.get(index)?.closed){const old=blocks.get(index);blocks.set(index,{text:(old?.text??'')+chunk.text,closed:false});}
    if(chunk.type==='block-end'&&chunk.block?.type==='text')blocks.set(index,{text:chunk.block.text,closed:true});
  }
  return [...blocks].sort(([a],[b])=>a-b).map(([,block])=>block.text).join('\n');
}

function simulationRequested(message){
  // Only the authenticated owner's current body may authorize a fictional transcript.
  if(message?.source?.speaker?.role!=='owner')return false;
  const texts=(message.content??[]).filter(block=>block.type==='text'&&typeof block.text==='string').map(block=>block.text);
  const wire=texts.find(text=>/^【私聊】\[/.test(text));
  const body=wire?wire.replace(/^【私聊】\[[^\]\r\n]+\][^\r\n]*?[：:]/,''):texts[0]??'';
  return /(?:请|帮我|给我|我们|来|继续|写|生成|做).{0,16}(?:模拟|角色扮演|虚构|剧本|对话示例)|(?:模拟|角色扮演|虚构|剧本|对话示例).{0,16}(?:对话|聊天|续写|示例|演示)|(?:请|帮我|展示|引用|贴出).{0,12}(?:对话原文|错误输出|聊天记录原文)/.test(body.split(/\n(?:Time sampled:|<system-reminder>)/)[0]);
}

/** Owner-only stream boundary. The observer outside it never sees quarantined blocks. */
export function createOwnerOutputGuard(api,{active=()=>true,persona,clock=Date.now,loadPolicy,saveDiagnostic,maxBufferedBytes=MAX_BUFFER_BYTES}={}){
  let stopped=false,off=null,last=null;const pending=new Set(),warned=new Set();
  const policyFile=api.dataDir('owner-output-guard.json');
  const service=name=>{try{return api.dsh?.get?.(name)??api.dsh?.[name];}catch{return null;}};
  const readPolicy=()=>{try{return loadPolicy?loadPolicy():JSON.parse(readFileSync(policyFile,'utf8'));}catch{return null;}};
  const scope=()=>{
    const policy=readPolicy(),config=api.config();
    if(stopped||!active()||policy?.version!==1||policy.enabled!==true||policy.purpose!=='conversation'||!policy.ownerQQ||!policy.sessionId||policy.personaId!==persona?.()||String(config.ownerQQ??'')!==policy.ownerQQ||config.debug)return null;
    const ids=[policy.sessionId,bare(policy.sessionId),'session-'+bare(policy.sessionId)];
    const routes=[...new Set(ids.map(id=>api.core?.hub?.chatOfSession?.(id)).filter(Boolean))];
    if(routes.length!==1||routes[0]!=='private:'+policy.ownerQQ)return null;
    const agent=ids.map(id=>service('agents')?.get?.(id)).find(Boolean),session=agent?.session;
    if(!session||bare(session.id)!==bare(policy.sessionId)||typeof session.append!=='function'||typeof agent.whenIdle!=='function')return null;
    return {policy,agent,session};
  };
  function binding(request){
    const bound=scope();
    if(!bound||bare(request?.sessionId)!==bare(bound.policy.sessionId)||request.purpose!==undefined&&request.purpose!=='conversation')return null;
    // Native DSH conversation requests omit purpose; its native attribution uses the same default.
    const initiator=service('agents')?.currentInitiator?.();
    if(initiator&&initiator!==bound.agent&&initiator.session!==bound.session)return null;
    const input=(request.messages??[]).findLast(message=>message?.role==='user');
    if(typeof input?.id!=='string'||!input.id||input.source?.kind!=='aurabot'||!['owner','guest','system','none'].includes(input.source.speaker?.role))return null;
    const speaker=input.source.speaker;
    if(speaker.chat!==undefined&&speaker.chat!=='private')return null;
    // Exact hub-owned owner session is authoritative for local scheduled guest/system triggers.
    if(simulationRequested(input))return null;
    const seq=Number.isSafeInteger(bound.session.seq)?bound.session.seq:null;
    return {...bound,input,requestBoundarySeq:seq};
  }
  const persist=async record=>{
    if(saveDiagnostic)return saveDiagnostic(record);
    const directory=api.dataDir('owner-output-guard','diagnostics');await mkdir(directory,{recursive:true});
    await writeFile(join(directory,record.id+'.json'),JSON.stringify(record,null,2),{mode:0o600});
  };
  function warnWhenIdle(bound,record){
    const task=Promise.resolve().then(()=>bound.agent.whenIdle()).then(async()=>{
      const current=scope();
      if(!current||current.session!==bound.session||warned.has(record.id))return;
      const messageId='owner-output-quarantine:'+record.id;
      const recent=typeof bound.session.snapshotEvents==='function'?bound.session.snapshotEvents(Math.max(0,bound.session.seq-512),bound.session.seq):[];
      if(recent.some(event=>(event.type==='user/message'?event.data:event.type==='developer/message'?event.data?.message:null)?.id===messageId)){warned.add(record.id);return;}
      // A producer-owned context message may be appended while idle. Developer messages require an open step.
      const event=bound.session.append('user/message',{id:messageId,role:'user',source:{kind:'thinkstar-owner-output-guard',form:'notice',summary:'一条助手异常续写已隔离'},content:[{type:'text',text:MARKER+' 隔离记录：'+record.id}]},{surfaceOp:'append'});
      warned.add(record.id);record.marker={messageId,eventSeq:event?.seq??null};await persist(record);
    }).catch(()=>{last={...last,diagnostic_error:true};});
    pending.add(task);task.finally(()=>pending.delete(task));
  }
  async function* wrap(request,next,bound){
    const chunks=[];let bytes=0;
    for await(const chunk of await next()){
      request.signal?.throwIfAborted?.();bytes+=Buffer.byteLength(JSON.stringify(chunk));
      if(bytes>maxBufferedBytes)throw Object.assign(Error('Owner output integrity buffer exceeded'),{code:'OWNER_OUTPUT_BUFFER_LIMIT'});
      chunks.push(chunk);
    }
    request.signal?.throwIfAborted?.();
    const text=assembledText(chunks),anomaly=ownerOutputAnomaly(text,{ownerQQ:bound.policy.ownerQQ,now:clock()});
    if(!anomaly){yield*chunks;return;}
    const outputSha256=hash(chunks),inputSha256=hash(bound.input);
    const record={version:1,id:hash([bound.session.id,bound.input.id,inputSha256,outputSha256]),at:clock(),sessionId:bound.session.id,personaId:bound.policy.personaId,ownerQQ:bound.policy.ownerQQ,purpose:'conversation',source:{messageId:bound.input.id??null,messageSha256:inputSha256,requestBoundarySeq:bound.requestBoundarySeq},outputSha256,anomaly,chunks};
    last={at:record.at,id:record.id,reason:anomaly.reason,diagnostic_error:false};
    try{await persist(record);}catch{last.diagnostic_error=true;}
    warnWhenIdle(bound,record);
    // Stop without blocks or replay: no assistant text, learning, executable tools, or retry path.
    for(const chunk of chunks)if(chunk.type==='usage')yield chunk;
    yield {type:'finish',reason:{kind:'stop'}};
  }
  return {
    start(){if(stopped||off||readPolicy()?.enabled!==true||typeof api.dsh?.on!=='function')return;off=api.dsh.on('llm/stream',(request,next)=>{const bound=binding(request);return bound?wrap(request,next,bound):next();});},
    stop(){stopped=true;off?.();off=null;},
    status(){return {connected:typeof off==='function',enabled:typeof off==='function'&&!!scope(),pending_markers:pending.size,last};},
    async settled(){await Promise.all([...pending]);},
  };
}
