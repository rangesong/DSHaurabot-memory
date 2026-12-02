import {intentRequest} from '../../../../core/v5-temporal.js';

const day=at=>new Date(at+8*3600000).toISOString().slice(0,10);

/** Close only a unique core-verified request instance from a real incoming owner message. */
export function createReminderLifecycle(api,{runtime,active=()=>true,persona,onChange=()=>{}}){
 let last=null;
 function observe({msg,receipt}={}){
  const held=reason=>({closed:[],held:reason});
  if(!active()||!receipt||msg?.kind!=='private'||msg.raw?.simulated||!api.isOwner?.(msg.userId)||msg.chatId!=='private:'+String(msg.userId)||!msg.messageId)return held('not-real-owner-source');
  const source=runtime.store.getSource(receipt.source_id),scope=source&&runtime.requireScope(source.scope);
  const at=Number(msg.raw?.time)*1000;
  if(!source||source.role!=='user'||source.provenance?.kind!=='host_message'||source.text!==msg.text||String(source.provenance.host_message_id)!==String(msg.messageId)||source.speaker_id!==String(msg.userId)||source.chat_id!==msg.chatId||scope.persona_id!==persona()||!Number.isFinite(at)||source.occurred_at!==Math.round(at))return held('source-binding-mismatch');
  if(intentRequest(source.text))return held('new-request-is-a-new-instance');
  if(typeof runtime.intentClosureCandidates!=='function')return held('core-closure-api-unavailable');
  const prior=runtime.store.sql('SELECT json FROM dialogue_turns WHERE scope=? ORDER BY created DESC LIMIT 12').all(source.scope).map(row=>JSON.parse(row.json)).find(row=>row.reply_source_id&&row.reply_at<=source.occurred_at&&source.occurred_at-row.reply_at<=15*60000&&runtime.dialogue.validTurn(row));
  const options={scope:source.scope,source_id:source.id,reply_source_id:prior?.reply_source_id??null};
  const candidates=['cancelled','completed','skipped'].flatMap(status=>runtime.intentClosureCandidates({...options,status,...(status==='skipped'?{occurrence_day:day(source.occurred_at+(/明天/.test(source.text)?86400000:0))}:{})}));
  if(candidates.length!==1)return held(candidates.length?'ambiguous-request-instances':'no-verified-closure');
  const item=runtime.closeIntentFromSource(candidates[0]);
  last={id:item.id,scope:item.scope,status:candidates[0].status,source_id:source.id,at:source.occurred_at};
  if(!item.replayed)onChange(last);
  return {closed:[last],replayed:item.replayed===true};
 }
 return {observe,status:()=>({sourceBound:true,last:last&&{id:last.id,status:last.status,at:last.at}})};
}
