/** Pure owning-engine projection. It never changes the stored summary, source or action permissions. */
export function projectReminderWire(body,protocol,ctx,policy,hash,summaryHeader){
 const applications=[],unchanged=()=>({body,applications:[]});
 try{
 if(!['openai','anthropic'].includes(protocol)||!ctx?.sessionId||ctx.session?.id!==ctx.sessionId||policy?.schema!==1||policy.kind!=='source-bound-reminder-projection'||!Array.isArray(policy.entries)||policy.entries.length>128||typeof hash!=='function'||typeof summaryHeader!=='string')return unchanged();
 const state=ctx.session.state;if(!Array.isArray(state?.blocks)||!state.messageRefs?.byRef||!state.messageRefs?.byRaw)return unchanged();
 let payload;try{payload=JSON.parse(typeof body==='string'?body:Buffer.isBuffer(body)?body.toString('utf8'):'');}catch{return unchanged();}
 if(!payload||typeof payload!=='object')return unchanged();
 const fields=[];
 const add=(parent,key)=>{if(typeof parent?.[key]==='string')fields.push({parent,key});};
 if(protocol==='openai'||ctx.phase==='summary')for(const message of payload.messages??[]){if(!['system','developer',...(ctx.phase==='summary'?['user']:[])].includes(message?.role))continue;if(typeof message.content==='string')add(message,'content');else for(const block of message.content??[])if(block?.type==='text')add(block,'text');}
 else if(typeof payload.system==='string')add(payload,'system');else for(const block of payload.system??[])if(block?.type==='text')add(block,'text');
 const base=id=>typeof id==='string'?id.split('#')[0]:'';
 for(const rule of policy.entries){
  const unsigned=rule&&{...rule};if(unsigned)delete unsigned.entrySha256;if(!unsigned||rule.entrySha256!==hash(JSON.stringify(unsigned)))continue;
  if(rule?.sessionId!==ctx.sessionId||!['expired','completed','cancelled'].includes(rule.status)||typeof rule.instanceId!=='string'||typeof rule.origin?.ref!=='string'||typeof rule.origin.wireSha256!=='string'||typeof rule.block?.id!=='string'||typeof rule.block.summarySha256!=='string'||typeof rule.goalLine!=='string'||!rule.goalLine.trim()||rule.goalLine.length>1000)continue;
  if(rule.status==='expired'&&(!Number.isSafeInteger(rule.validUntil)||rule.validUntil>Date.now()))continue;
  const raw=state.messageRefs.byRef[rule.origin.ref];if(typeof raw!=='string'||state.messageRefs.byRaw[raw]!==rule.origin.ref)continue;
  const root=state.blocks.find(block=>block.blockId===rule.block.id);if(!root||typeof root.summary!=='string'||hash(root.summary)!==rule.block.summarySha256)continue;
  // Archive reads only fill gaps; the current owning-session message wins a conflict.
  const messages=ctx.session.pluginSnapshot??ctx.session.lastMessages??[],originals=[...new Map([...(ctx.sourceMessages??[]),...(Array.isArray(messages)?messages:[])].filter(message=>message&&typeof message.id==='string').map(message=>[message.id,message])).values()];
  if(!originals.length)continue;
  const origin=originals.filter(message=>base(message.id)===base(raw)&&message.role==='user'&&typeof message.text==='string');
  if(origin.length!==1||hash(origin[0].text)!==rule.origin.wireSha256)continue;
  const reference=rule.reviewedSummaryReference;
  const reviewedRoot=rule.status==='expired'&&typeof rule.origin.sourceId==='string'&&/^[a-f0-9]{64}$/.test(rule.origin.eventSha256??'')&&reference?.kind==='reviewed-summary-reference'&&typeof reference.quote==='string'&&reference.quote.length>0&&Number.isSafeInteger(reference.start)&&reference.start>=0&&reference.eventSha256===rule.origin.eventSha256&&reference.quoteSha256===hash(reference.quote)&&origin[0].text.endsWith('：'+reference.quote)&&root.summary.slice(reference.start,reference.start+reference.quote.length)===reference.quote&&root.summary.indexOf(reference.quote)===reference.start&&root.summary.indexOf(reference.quote,reference.start+reference.quote.length)<0;
  if(rule.status!=='expired'){
   const closeRaw=rule.closure?.ref&&state.messageRefs.byRef[rule.closure.ref];
   const close=originals.filter(message=>message.role==='user'&&typeof message.text==='string'&&(closeRaw?base(message.id)===base(closeRaw):message.text===rule.closure?.wireText)&&hash(message.text)===rule.closure?.wireSha256);
   if(close.length!==1||!rule.closure?.sourceId||!rule.closure.eventSha256)continue;
  }
  const descends=(block,seen=new Set())=>{if(block.blockId===root.blockId)return true;if(seen.size>=32||seen.has(block.blockId))return false;seen.add(block.blockId);return(block.directBlockIds??[]).some(id=>{const parent=state.blocks.find(item=>item.blockId===id);return parent&&descends(parent,seen);});};
  for(const block of state.blocks){
   if(!block.active||typeof block.summary!=='string'||!descends(block))continue;
   if(!(block.effectiveMessageIds??[]).some(id=>base(id)===base(raw))&&!(block.blockId===root.blockId&&reviewedRoot))continue;
   // A later fold may combine the old request with a fresh owner's request.
   // Without a line-to-source attribution, retain that combined objective.
   if(block.blockId!==root.blockId){
    const priorIds=new Set((root.effectiveMessageIds??[]).map(base)),coveredIds=new Set((block.effectiveMessageIds??[]).map(base));
    if(originals.some(message=>message.role==='user'&&coveredIds.has(base(message.id))&&!priorIds.has(base(message.id))))continue;
   }
   const lines=block.summary.split('\n'),indices=lines.flatMap((line,i)=>line===rule.goalLine?[i]:[]);if(indices.length!==1)continue;
   let objective=false;for(let i=0;i<indices[0];i++){if(/^(?:#{1,6}\s*)?(?:Open objectives|当前待办|未完成事项|当前目标)[:：]?\s*$/i.test(lines[i].trim()))objective=true;else if(/^#{1,6}\s+|^[A-Za-z][A-Za-z /-]+:$/.test(lines[i].trim()))objective=false;}
   if(!objective)continue;
   const topic=block.topic?`${summaryHeader} — ${block.topic}`:summaryHeader,rendered=ctx.phase==='summary'?block.summary:block.summary.trim()?topic+'\n'+block.summary.trim():topic;
   const matches=fields.flatMap(field=>{const text=field.parent[field.key],at=text.indexOf(rendered);return at>=0&&text.indexOf(rendered,at+rendered.length)<0?[{field,at}]:[];});if(matches.length!==1)continue;
   const label={expired:'已过期（未证明完成）',completed:'已完成',cancelled:'已取消'}[rule.status];
   const replacement=lines.filter((_line,i)=>i!==indices[0]).join('\n').trim()+'\n历史提醒实例：'+label+'，该原请求不再作为当前待办或新授权。';
   const {field,at}=matches[0],text=field.parent[field.key];field.parent[field.key]=text.slice(0,at)+(ctx.phase==='summary'?'':topic+'\n')+replacement+text.slice(at+rendered.length);
   applications.push({instanceId:rule.instanceId,blockId:block.blockId,status:rule.status,summarySha256:hash(block.summary)});
  }
 }
 if(!applications.length)return unchanged();
 const serialized=JSON.stringify(payload);return {body:Buffer.isBuffer(body)?Buffer.from(serialized):serialized,applications};
 }catch{return unchanged();}
}
