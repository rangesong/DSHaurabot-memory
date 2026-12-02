import {digest} from './v5-store.js';

const DAY=86400000,OFFSET=8*3600000;
export const terminalIntent=status=>['completed','cancelled','expired','not_actionable'].includes(status);
const validTime=value=>Number.isSafeInteger(value)&&value>=0&&value<8640000000000000-OFFSET;
const startDay=value=>Math.floor((value+OFFSET)/DAY)*DAY-OFFSET;
const dayOf=value=>new Date(value+OFFSET).toISOString().slice(0,10);
const error=(message,code='INVALID_INPUT')=>{throw Object.assign(new Error(message),{code});};
const uniq=values=>[...new Set(values)];
const number=value=>{if(/^\d+$/.test(value))return Number(value);const units={一:1,二:2,两:2,三:3,四:4,五:5,六:6,七:7,八:8,九:9};if(units[value])return units[value];const tens=/^([一二三四五六七八九])?十([一二三四五六七八九])?$/.exec(value);return tens?(tens[1]?units[tens[1]]:1)*10+(units[tens[2]]??0):undefined;};
const quoted=text=>/^(?:[>“「『"]|他说|她说|你说|有人说|他跟我说|她跟我说|引用|例如|比如|假如)/.test(text.trim());
const question=text=>/[？?]|(?:吗|么)[。.!！\s]*$|^[^，。；;\n]{0,15}(?:是什么|是否|要不要|是不是|能不能|可不可以|怎么|如何)|(?:想知道|想问|请问|问一下).{0,20}(?:是否|是不是|能不能|怎么|如何)/.test(text);
const negatedControl=text=>/(?:不要|别|不能|不用|没有|不必)(?:取消|停止|跳过)|不取消|未取消|(?:我)?没(?:说|让).{0,20}(?:不用|取消|提醒)|不是.{0,15}(?:不用|取消)|别忘|不要忘|别漏|不要漏/.test(text);
export const cancellationText=text=>!quoted(text)&&!question(text)&&!negatedControl(text)&&/(?:取消|停止|跳过.{0,12}(?:提醒|安排)|不再.{0,12}提醒|(?:不用|不必|不要|别|不需要).{0,12}提醒|提醒.{0,12}(?:不用|不需要))/.test(text);
export const intentRequest=text=>!quoted(text)&&!question(text)&&!cancellationText(text)&&!/(?:代号|暗号|密码).{0,20}(?:记住|约定)|(?:记住|约定).{0,20}(?:代号|暗号|密码)/.test(text)&&/提醒|待办|承诺|答应|约定|明天.{0,15}(?:要|会|做)|计划[:：]|下周.{0,12}(?:要|会)/.test(text);

/** Relative dates are always anchored to the original source, never the read/repair time. */
export function temporalScope(text,occurredAt){
 const recurring=[...text.matchAll(/每天|每晚|每日|每周|每月|长期|今后|以后/g)].some(m=>!/(?:不是|并非|不用|不要|不能|不必|别|不想|不需要|没有).{0,3}$/.test(text.slice(0,m.index).split(/[，。；;\n]/).at(-1))&&!/^(?:(?:每天|每晚|每日|每周|每月|长期|今后|以后)[\s，,]*)*(?:都)?(?:不用|不要|不必|不能|不需要|不再)/.test(text.slice(m.index+m[0].length).trimStart()))&&!question(text)&&!cancellationText(text)&&!/临时|本次|这次|接下来/.test(text);
 const unit='(半个?小时|[一二两三四五六七八九十\\d]+(?:个)?小时|[一二两三四五六七八九十\\d]+分钟|[一二两三四五六七八九十\\d]+天)';
 const duration=new RegExp('(?:接下来|未来)\\s*'+unit+'(?:以内|之内|内)?|(?:在)?'+unit+'(?:以内|之内|内)').exec(text);
 const relative=/今天|今晚|明天|明晚|后天|这次|本次|临时|接下来/.test(text);
 const scope=recurring?'standing':duration||relative?'once':'unknown';
 const value={version:1,scope,anchor_at:validTime(occurredAt)?occurredAt:null,due_at:null,valid_until:null,timezone:'Asia/Shanghai',modality:/可以|可选|愿意|要不要/.test(text)?'optional':/必须|务必|一定要|都要/.test(text)?'required':'unspecified'};
 if(!validTime(occurredAt)||scope==='standing')return value;
 if(duration){const raw=duration[1]??duration[2],amount=raw.startsWith('半')?.5:number(raw.replace(/(?:个)?小时|分钟|天/g,'')),ms=amount*(raw.includes('小时')?3600000:raw.includes('天')?DAY:60000);if(Number.isFinite(ms)&&ms>0&&validTime(occurredAt+ms)){value.valid_until=occurredAt+ms;return value;}return value;}
 const absolute=/\b(20\d{2}-\d{2}-\d{2})(?:[ T](\d{1,2}):(\d{2}))?\b/.exec(text);
 const offset=/后天/.test(text)?2:/明天|明晚/.test(text)?1:0;
 const base=absolute?Date.parse(absolute[1]+'T00:00:00+08:00'):startDay(occurredAt)+offset*DAY;
 const clock=absolute?.[2]?[null,absolute[2],absolute[3]]:/(?:早上|上午|中午|下午|晚上|今晚|明晚)?\s*(\d{1,2}|[一二三四五六七八九十]{1,3})(?:[:：](\d{2})|点(?:(\d{1,2})|半)?)/.exec(text);
 if(clock){let hour=number(clock[1]),minute=clock[2]!==undefined?Number(clock[2]):clock[3]!==undefined?Number(clock[3]):clock[0].endsWith('半')?30:0;if(/下午|晚上|今晚|明晚/.test(text)&&hour<12)hour+=12;if(/中午/.test(text)&&hour<11)hour+=12;if(hour>=0&&hour<24&&minute>=0&&minute<60&&validTime(base))value.due_at=base+hour*3600000+minute*60000;}
 if(absolute||/今天|今晚|明天|明晚|后天/.test(text)){value.scope='once';if(validTime(base))value.valid_until=base+DAY;}
 return value;
}
export function standingPattern(text){return !quoted(text)&&!question(text)&&!cancellationText(text)&&!/(?:撤回|不再.{0,20}(?:喜欢|需要)|偏好.{0,12}取消)/.test(text)&&temporalScope(text,0).scope!=='once'&&/(?:以后|今后|每天|每晚|每日|当.{1,30}时|在.{1,30}时|我(?:更|不)?喜欢|不要再|不想.{0,10}追问)/.test(text);}
export function originSource(runtime,memory){
 const explicit=memory.attributes?.origin_source_id;
 if(explicit&&memory.source_refs.includes(explicit))return runtime.store.getSource(explicit);
 const deterministic=memory.id.startsWith('intent:raw:')?memory.id.slice('intent:raw:'.length):null;
 if(deterministic&&memory.source_refs.includes(deterministic))return runtime.store.getSource(deterministic);
 return memory.source_refs.map(id=>runtime.store.getSource(id)).find(s=>s?.role==='user'&&s.scope===memory.scope)??null;
}
const resolutionKey=(scope,source)=>'intent-resolution:'+digest([scope,source]);
const sourceHash=source=>digest([source.id,source.scope,source.persona_id,source.chat_id,source.speaker_id,source.role,source.text,source.occurred_at,source.sequence,source.provenance?.kind,source.provenance?.host_message_id,source.provenance?.native_session_id,source.provenance?.native_event_seq,source.provenance?.native_message_id,source.provenance?.source_event_sha256,source.provenance?.owner_verified]);
export function sourceResolution(runtime,scope,source){return runtime.store.meta(resolutionKey(scope,source),null);}
function preserveKnownDue(temporal,previous){return temporal.due_at===null&&validTime(previous)&&previous>0?{...temporal,due_at:previous,due_basis:'previous-known-time'}:temporal;}
export function intentAttributes(runtime,parent,input,old){
 const refs=input.source_refs??parent.source_refs,source=refs.map(id=>runtime.store.getSource(id)).find(s=>s?.role==='user'&&s.scope===parent.scope);
 const temporal=preserveKnownDue(source?temporalScope(source.text,source.occurred_at):temporalScope(input.body??'',null),old?.attributes.due_at);
 const attributes={...input.attributes,origin_source_id:source?.id??null,temporal,due_at:temporal.due_at};
 const canonical=source&&runtime.store.getMemory('intent:raw:'+source.id);
 const closed=source&&(sourceResolution(runtime,parent.scope,source.id)??(canonical&&terminalIntent(canonical.attributes.status)?{status:canonical.attributes.status,source_id:canonical.attributes.outcome_source_refs?.[0],target_source_id:source.id,verification:'stored_terminal_intent'}:null));
 if(old&&terminalIntent(old.attributes.status))return {...attributes,...old.attributes};
 if(closed&&terminalIntent(closed.status))return {...attributes,status:closed.status,closure:closed,outcome_source_refs:closed.source_id?[closed.source_id]:[]};
 if(source&&!intentRequest(source.text))attributes.status='not_actionable';
 else if(temporal.scope==='once'&&temporal.valid_until!==null&&runtime.clock()>=temporal.valid_until)attributes.status='expired';
 return attributes;
}
function ownerSource(runtime,scope,id){
 const context=runtime.requireScope(scope),source=runtime.store.getSource(id),owner=/^private:(.+)$/.exec(context.native_scope)?.[1];
 const p=source?.provenance,native=p?.kind==='native_owner_event'&&p.owner_verified===true&&typeof p.native_session_id==='string'&&/^[a-zA-Z0-9_-]{8,128}$/.test(p.native_session_id)&&Number.isSafeInteger(p.native_event_seq)&&p.native_event_seq>=0&&typeof p.native_message_id==='string'&&p.native_message_id.trim().length>0&&/^[a-f0-9]{64}$/i.test(p.source_event_sha256??'');
 if(!owner||!source||source.scope!==scope||source.persona_id!==context.persona_id||source.chat_id!==context.native_scope||source.role!=='user'||source.speaker_id!==owner||(!['host_message','local_panel'].includes(p?.kind)&&!native)||quoted(source.text)||!validTime(source.occurred_at))error('需要同人格、同主人私聊的直接原始来源');
 return source;
}
function objectTerms(text){const plain=text.replace(/每天|每晚|每日|以后|今后|今天|今晚|明天|这次|本次|取消|停止|撤回|偏好|提醒|不用|不要|不需要|不必|这个|那个|任务|事情|已经|完成|跳过|先|请|一下|我|你|了|的|再|都|不/g,'');return new Set((plain.match(/[\p{Script=Han}]{2,}|[a-z\d_-]{3,}/gu)??[]).flatMap(w=>[w,...Array.from({length:Math.max(0,w.length-1)},(_,i)=>w.slice(i,i+2))]));}
function currentFirst(runtime,rows,at,closedTarget=null){
 const current=rows.filter(m=>{const original=originSource(runtime,m),temporal=m.attributes.temporal??temporalScope(original?.text??'',original?.occurred_at);return (!terminalIntent(m.attributes.status)||original?.id===closedTarget)&&!(temporal.scope==='once'&&temporal.valid_until!==null&&at>=temporal.valid_until);});
 return current.length?current:rows;
}
function explicitDay(text,anchor,{past=false}={}){
 const absolute=/\b20\d{2}-\d{2}-\d{2}\b/.exec(text);if(absolute){const parsed=Date.parse(absolute[0]+'T00:00:00+08:00');return validTime(parsed)&&dayOf(parsed)===absolute[0]?absolute[0]:null;}
 const offset=past?/前天/.test(text)?-2:/昨天|昨晚/.test(text)?-1:/今天|今日|今晚/.test(text)?0:null:/后天/.test(text)?2:/明天|明晚/.test(text)?1:/今天|今日|今晚/.test(text)?0:null;
 return offset===null?null:dayOf(startDay(anchor)+offset*DAY);
}
function completionDayFits(runtime,m,reported){if(!reported)return true;const original=originSource(runtime,m),temporal=m.attributes.temporal??temporalScope(original?.text??'',original?.occurred_at);if(temporal.scope!=='once'||!original)return true;const business=explicitDay(original.text,original.occurred_at);return business?business===reported:reported>=dayOf(original.occurred_at);}
function refersTo(runtime,scope,target,source,quote,kind='intent',includeClosedTarget=false,reportedDay=null){
 const reply=source.provenance?.reply_to??source.provenance?.reply_to_message_id;
 if(reply&&String(reply)===String(target.provenance?.host_message_id))return true;
 const words=objectTerms(quote),matches=m=>{const original=originSource(runtime,m);return original&&[...objectTerms(original.text)].some(t=>words.has(t));};
 if(!matches({id:'',scope,source_refs:[target.id],attributes:{origin_source_id:target.id}}))return false;
 const rows=runtime.store.all(scope).filter(m=>m.kind===kind&&(kind==='pattern'?m.validity==='current':!['completed','cancelled','not_actionable'].includes(m.attributes.status)||includeClosedTarget&&originSource(runtime,m)?.id===target.id)&&matches(m)&&(originSource(runtime,m)?.occurred_at??Infinity)<=source.occurred_at&&completionDayFits(runtime,m,reportedDay));
 return (kind==='intent'?currentFirst(runtime,rows,source.occurred_at,includeClosedTarget?target.id:null):rows).every(m=>originSource(runtime,m)?.id===target.id);
}
export function patternResolution(runtime,scope,source){return runtime.store.meta('pattern-resolution:'+digest([scope,source]),null);}
export function withdrawPatternFromSource(runtime,{scope,id,expected_revision,target_source_id,source_id,quote}={}){
 const m=runtime.memory(id,scope),target=ownerSource(runtime,scope,target_source_id),source=ownerSource(runtime,scope,source_id);
 if(m.kind!=='pattern'||!m.attributes.explicit_statement||originSource(runtime,m)?.id!==target.id||source.sequence<=target.sequence||source.occurred_at<=target.occurred_at)error('撤回必须绑定原偏好及较新的直接主人来源');
 if(typeof quote!=='string'||!source.text.includes(quote)||question(source.text)||quoted(source.text)||!/(?:撤回|取消).{0,30}偏好|不再.{0,20}喜欢/.test(quote)||/(?:不要|别|不能|没有)(?:撤回|取消)/.test(source.text))error('原话没有明确撤回此偏好');
 const key=digest({id,target_source_id,source_id,quote});if(m.attributes.closure?.key===key)return {...m,replayed:true};
 if(m.revision!==expected_revision)error('对象已变化，请重新打开详情','REVISION_CONFLICT');
 if(m.validity!=='current'||!refersTo(runtime,scope,target,source,quote,'pattern'))error('原话未唯一指明当前偏好');
 const closure={key,status:'withdrawn',target_source_id,source_id,quote,at:runtime.clock()};m.validity='withdrawn';m.attributes.closure=closure;m.source_refs=uniq([...m.source_refs,source.id]);m.source_roots=uniq([...m.source_roots,source.support_root]);m.revision++;m.updated_at=runtime.clock();
 runtime.store.tx(()=>{runtime.store.putMemory(m);runtime.store.setMeta('pattern-resolution:'+digest([scope,target.id]),closure);runtime.invalidateDependents(m.id,m.revision-1);});runtime.rebuildCatalogs(scope);return m;
}
function contextualTarget(runtime,scope,target,source,reply_source_id,includeClosedTarget=false,reportedDay=null){
 const reply=runtime.store.getSource(reply_source_id);if(!reply||reply.role!=='assistant'||!validTime(reply.occurred_at)||reply.scope!==scope||reply.persona_id!==source.persona_id||reply.chat_id!==source.chat_id||reply.sequence>=source.sequence||reply.occurred_at<target.occurred_at||source.occurred_at-reply.occurred_at<0||source.occurred_at-reply.occurred_at>15*60000)return false;
 const rows=runtime.store.sql('SELECT json FROM dialogue_turns WHERE scope=? ORDER BY created DESC LIMIT 64').all(scope).map(row=>JSON.parse(row.json));
 if(!rows.some(row=>row.reply_source_id===reply.id&&row.reply===reply.text&&['verified_host_turn','request_correlated'].includes(row.association)&&row.status==='reply_observed'&&runtime.dialogue.validTurn(row)))return false;
 const middle=runtime.store.sql('SELECT id FROM sources WHERE scope=? AND sequence>? AND sequence<?').all(scope,reply.sequence,source.sequence).map(row=>runtime.store.getSource(row.id));
 if(middle.some(s=>s?.role==='user'&&s.speaker_id===source.speaker_id))return false;
 const words=objectTerms(reply.text),matches=m=>{const original=originSource(runtime,m);return original&&original.occurred_at<=reply.occurred_at&&[...objectTerms(original.text)].some(t=>words.has(t));};
 const candidates=currentFirst(runtime,runtime.store.all(scope).filter(m=>m.kind==='intent'&&(!['completed','cancelled','not_actionable'].includes(m.attributes.status)||includeClosedTarget&&originSource(runtime,m)?.id===target.id)&&matches(m)&&completionDayFits(runtime,m,reportedDay)),source.occurred_at,includeClosedTarget?target.id:null);
 return candidates.length>0&&candidates.every(m=>originSource(runtime,m)?.id===target.id&&(m.attributes.temporal??temporalScope(target.text,target.occurred_at)).scope==='once');
}
export function closeIntentFromSource(runtime,{scope,id,expected_revision,target_source_id,source_id,quote,status='cancelled',occurrence_day=null,reply_source_id=null}={},{validateOnly=false,verifyStored=false}={}){
 const m=runtime.memory(id,scope);if(m.kind!=='intent'||!['cancelled','completed','skipped'].includes(status))error('事项或收口状态不正确');
 const source=ownerSource(runtime,scope,source_id),target=ownerSource(runtime,scope,target_source_id),origin=originSource(runtime,m);
 if(!origin||origin.id!==target.id||source.id===target.id||source.occurred_at<=target.occurred_at||source.sequence<=target.sequence)error('取消／完成来源必须较新且绑定原事项来源');
 if(typeof quote!=='string'||quote.trim().length<3||!source.text.includes(quote)||quoted(source.text)||question(source.text)||negatedControl(source.text)||/(?:如果|假如|要是)/.test(source.text))error('必须逐字引用直接主人原话，不能省略否定或条件');
 const temporal=m.attributes.temporal??temporalScope(target.text,target.occurred_at);
 const key=digest({id,target_source_id,source_id,quote,status,occurrence_day,reply_source_id});
 if(!verifyStored&&(m.attributes.closure?.key===key||Object.values(m.attributes.skipped_occurrences??{}).some(x=>x.key===key)))return {...m,replayed:true};
 if(m.revision!==expected_revision)error('对象已变化，请重新打开详情','REVISION_CONFLICT');
 if(!verifyStored&&terminalIntent(m.attributes.status)&&m.attributes.status!=='expired')error('原事项已经收口，新请求必须使用新实例');
 const reportedDay=status==='completed'?explicitDay(quote,source.occurred_at,{past:true}):null;
 const contextual=temporal.scope==='once'&&reply_source_id&&contextualTarget(runtime,scope,target,source,reply_source_id,verifyStored,reportedDay);
 if(!refersTo(runtime,scope,target,source,quote,'intent',verifyStored,reportedDay)&&!contextual)error('原话未唯一指明该事项实例');
 if(status==='completed'&&(/(?:没|未|没有|并非|不是).{0,12}(?:拿|带|完成|做完|办好)/.test(source.text)||!/(?:已经|已|完成了|办好了|拿回去了|带回去了|拿完了|带完了|做完了)/.test(quote)&&!(contextual&&/(?:带了|拿了|办好了|做完了)/.test(quote))))error('完成必须有直接完成报告');
 if(status==='completed'&&temporal.scope==='once'){const reported=explicitDay(quote,source.occurred_at,{past:true}),business=explicitDay(target.text,target.occurred_at);if(reported&&(business?reported!==business:reported<dayOf(target.occurred_at)))error('完成原话的日期不属于该事项实例');}
 if(status==='cancelled'&&!cancellationText(quote)&&!(contextual&&/(?:忘掉|别再记|不要记|别记着)/.test(quote)))error('原话没有明确取消该事项');
 if(temporal.scope==='standing'&&status==='cancelled'&&(!/(?:以后|今后|不再|不要再|别再|不用再|不必再|每天|每晚|每日|每周|长期)/.test(quote)||/(?:今天|今晚|明天|这次|本次|暂时).{0,10}(?:不要再|不用再|别再|不再|取消|停止|跳过)/.test(quote)))error('本次／今天跳过不能停止长期安排');
 if(temporal.scope==='standing'&&status==='completed')error('完成本次不能关闭长期安排');
 const closure={key,status,source_id,quote,target_source_id,target_source_hash:sourceHash(target),source_hash:sourceHash(source),at:runtime.clock(),occurred_at:source.occurred_at,...(contextual?{reply_source_id,reply_source_hash:sourceHash(runtime.store.getSource(reply_source_id))}:reply_source_id?{unused_reply_source_id:reply_source_id}:{} )};
 if(status==='skipped'){
  const expected=dayOf(startDay(source.occurred_at)+(/明天/.test(quote)?DAY:0));
  if(temporal.scope!=='standing'||!/(?:今天|明天|这次|本次|跳过)/.test(quote)||occurrence_day!==expected)error('跳过必须绑定长期安排的明确本次日期');
 }
 if(validateOnly)return {scope,id,expected_revision:m.revision,target_source_id,source_id,quote,status,occurrence_day,reply_source_id};
 if(status==='skipped'){
  m.attributes.skipped_occurrences={...m.attributes.skipped_occurrences,[occurrence_day]:closure};
 }else{m.attributes.status=status;m.attributes.closure=closure;}
 m.attributes.origin_source_id=target.id;m.attributes.temporal=temporal;m.attributes.outcome_source_refs=uniq([...(m.attributes.outcome_source_refs??[]),source.id]);m.source_refs=uniq([...m.source_refs,source.id]);m.source_roots=uniq([...m.source_roots,source.support_root]);m.revision++;m.updated_at=runtime.clock();
 runtime.store.tx(()=>{runtime.store.putMemory(m);if(status!=='skipped'){runtime.store.setMeta(resolutionKey(scope,target.id),closure);const state=runtime.store.state(scope);state.open_loop_ids=state.open_loop_ids.filter(x=>x!==id);state.revision++;runtime.store.saveState(state);}});
 runtime.rebuildCatalogs(scope);return m;
}
/** Read-only preflight uses exactly the commit validator and never guesses a target. */
export function intentClosureCandidates(runtime,{scope,source_id,status='cancelled',reply_source_id=null,occurrence_day=null}={}){
 const source=ownerSource(runtime,scope,source_id),result=[];
 for(const row of runtime.store.sql("SELECT json FROM memories WHERE scope=? AND kind='intent' AND validity='current'").all(scope)){
  const m=runtime.store.decodeMemory(row.json);if(terminalIntent(m.attributes.status)&&m.attributes.status!=='expired')continue;const target=originSource(runtime,m);if(!target)continue;
  try{const candidate=closeIntentFromSource(runtime,{scope,id:m.id,expected_revision:m.revision,target_source_id:target.id,source_id,quote:source.text,status,occurrence_day,reply_source_id},{validateOnly:true});if(!candidate.replayed)result.push(candidate);}catch(e){if(!['INVALID_INPUT','REVISION_CONFLICT'].includes(e.code))throw e;}
 }
 return result;
}
export function verifiedIntentClosure(runtime,{scope,id}={}){
 try{
  const m=runtime.memory(id,scope),proof=m.attributes.closure;if(m.kind!=='intent'||!['cancelled','completed'].includes(m.attributes.status)||proof?.status!==m.attributes.status||!proof.key)return null;
  const target=ownerSource(runtime,scope,proof.target_source_id),source=ownerSource(runtime,scope,proof.source_id),reply=proof.reply_source_id&&runtime.store.getSource(proof.reply_source_id);
  if(proof.target_source_hash!==sourceHash(target)||proof.source_hash!==sourceHash(source)||proof.reply_source_id&&(!reply||proof.reply_source_hash!==sourceHash(reply))||sourceResolution(runtime,scope,target.id)?.key!==proof.key)return null;
  const requestedReply=proof.reply_source_id??proof.unused_reply_source_id??null;
  const args={scope,id,expected_revision:m.revision,target_source_id:target.id,source_id:source.id,quote:proof.quote,status:proof.status,occurrence_day:null,reply_source_id:requestedReply};
  if(digest({id,target_source_id:target.id,source_id:source.id,quote:proof.quote,status:proof.status,occurrence_day:null,reply_source_id:requestedReply})!==proof.key)return null;
  closeIntentFromSource(runtime,args,{validateOnly:true,verifyStored:true});
  return {intent_id:id,scope,target_source_id:target.id,source_id:source.id,quote:proof.quote,status:proof.status,occurred_at:source.occurred_at,originText:target.text,originOccurredAt:target.occurred_at,key:proof.key,...(reply?{reply_source_id:reply.id}:{} )};
 }catch(e){if(!['INVALID_INPUT','REVISION_CONFLICT','NOT_FOUND'].includes(e.code))throw e;return null;}
}
/** Repair metadata, never invent completion; only explicit one-off windows expire. */
export function migrateTemporalIntents(runtime,{scope='all',include_patterns=true}={}){
 runtime.requireScope(scope,true);let changed=0;const affected=new Set();
 const rows=runtime.store.sql("SELECT json FROM memories WHERE "+(include_patterns?"kind IN ('intent','pattern')":"kind='intent'")+(scope==='all'?'':' AND scope=?')).all(...(scope==='all'?[]:[scope]));
 runtime.store.tx(()=>{for(const row of rows){const m=runtime.store.decodeMemory(row.json);if(m.layer==='forgotten'||m.validity!=='current')continue;const source=originSource(runtime,m);if(!source||source.role!=='user'||source.scope!==m.scope||!validTime(source.occurred_at))continue;
  const before=JSON.stringify(m.attributes),validity=m.validity,temporal=preserveKnownDue(temporalScope(source.text,source.occurred_at),m.kind==='intent'?m.attributes.due_at:null);
  if(m.kind==='pattern'){if(m.attributes.explicit_statement&&temporal.scope==='once'){m.attributes.temporal=temporal;m.validity='historical';m.attributes.temporal_repair='one_off_not_preference';}}
  else{m.attributes={...m.attributes,origin_source_id:source.id,temporal,due_at:temporal.due_at};if(!terminalIntent(m.attributes.status)){const resolution=sourceResolution(runtime,m.scope,source.id);if(resolution){m.attributes.status=resolution.status;m.attributes.closure=resolution;}else if(!intentRequest(source.text))m.attributes.status='not_actionable';else if(temporal.scope==='once'&&temporal.valid_until!==null&&runtime.clock()>=temporal.valid_until)m.attributes.status='expired';}}
  if(before===JSON.stringify(m.attributes)&&validity===m.validity)continue;m.revision++;m.updated_at=runtime.clock();runtime.store.putMemory(m);changed++;affected.add(m.scope);
 }for(const id of affected){const state=runtime.store.state(id),old=state.open_loop_ids;state.open_loop_ids=old.filter(id=>{const m=runtime.store.getMemory(id);return m&&!terminalIntent(m.attributes.status);});if(state.open_loop_ids.length!==old.length){state.revision++;runtime.store.saveState(state);}}});
 for(const id of affected)runtime.rebuildCatalogs(id);return {changed,scopes:[...affected]};
}
export function temporalContext(runtime,m,text){
 if(text===null)return text;const status=m.kind==='intent'&&terminalIntent(m.attributes.status)?m.attributes.status:null;
 const resolved=m.source_refs.map(id=>sourceResolution(runtime,m.scope,id)??(()=>{const original=runtime.store.getMemory('intent:raw:'+id);return original&&terminalIntent(original.attributes.status)?{status:original.attributes.status}:null;})()).filter(Boolean);
 const today=validTime(runtime.clock())?dayOf(runtime.clock()):null;
 const skipped=today&&[...(m.kind==='intent'?[m]:[]),...m.source_refs.map(id=>runtime.store.getMemory('intent:raw:'+id)).filter(Boolean)].some(intent=>{
  const proof=intent.attributes.skipped_occurrences?.[today];if(!proof||proof.status!=='skipped'||terminalIntent(intent.attributes.status))return false;
  try{const target=ownerSource(runtime,intent.scope,proof.target_source_id),source=ownerSource(runtime,intent.scope,proof.source_id);if(sourceHash(target)!==proof.target_source_hash||sourceHash(source)!==proof.source_hash)return false;const args={scope:intent.scope,id:intent.id,expected_revision:intent.revision,target_source_id:target.id,source_id:source.id,quote:proof.quote,status:'skipped',occurrence_day:today,reply_source_id:null};if(digest({id:intent.id,target_source_id:target.id,source_id:source.id,quote:proof.quote,status:'skipped',occurrence_day:today,reply_source_id:null})!==proof.key)return false;closeIntentFromSource(runtime,args,{validateOnly:true,verifyStored:true});return true;}catch{return false;}
 });
 if(!status&&!resolved.length&&!skipped)return text;
 const labels={cancelled:'已取消',completed:'已完成',expired:'已过期（未证明完成）',not_actionable:'历史问答／非行动事项'};
 const note=skipped?'本事项仅'+today+'跳过提醒，长期安排保留；其他日期恢复。\n':'';
 return note+((status||resolved.length)?'事项历史状态：'+uniq([...(status?[labels[status]??status]:[]),...resolved.map(x=>labels[x.status]??x.status)]).join('；')+'。以下保留当时原话，已收口部分不能作为当前待办或新授权。\n':'')+text;
}
