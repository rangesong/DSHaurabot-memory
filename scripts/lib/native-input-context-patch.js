import fs from 'node:fs';
import {createHash} from 'node:crypto';

const sha=value=>createHash('sha256').update(value).digest('hex');
export const OWNER_RUNTIME_CONTEXT_PATCH=Object.freeze({
 marker:'thinkstar-owner-input-context-v1',version:'1.3.0-beta.1',
 file:'src/chat/hub.js',dependency:'src/chat/input-context.js',
 before_sha256:'f57d60362ec8b2a4072ad6123665bdc17b28522d4a6c763e21f12b422d6d4db7',
 after_sha256:'f3bf6f89b974a28d28756d8ac1021356cfa260520687554135ed0d12617597de',helper_sha256:'55e4fb102bf5c25efc417a347494ab8e0b2b00e248911c52dc3ebd47be997ea1',
});
function once(source,before,after){if(source.split(before).length!==2)throw Error('Owner input-context anchor is not unique');return source.replace(before,after);}
export function ownerRuntimeContextSource(source){
 let s=once(source,"import { randomUUID } from 'node:crypto'","import { randomUUID } from 'node:crypto'\nimport { createOwnerInputContextChannel } from './input-context.js'");
 s=once(s,'  let disposed = false',`  let disposed = false
  // thinkstar-owner-input-context-v1: evidence belongs to actual claimed input IDs.
  const inputContexts = createOwnerInputContextChannel({
    identity: () => JSON.stringify([ownerAuthorizationRevision(getConfig()), String(getConfig().persona?.current || '')]),
    current: record => !disposed && ownerDeliveryTarget(record.chatId) && isCurrentSession(record.chatId, record.sessionId),
  })`);
 s=once(s,"    const st = turnState.get(key) || { lastTurn: -1, text: '', senders: new Set() }\n    turnState.set(key, st)","    inputContexts.observe(session, event)\n    const st = turnState.get(key) || { lastTurn: -1, text: '', senders: new Set() }\n    turnState.set(key, st)");
 s=once(s,"    const prevText = st.lastText || st.prevText || ''",`    const prevText = st.lastText || st.prevText || ''
    const inputId = randomUUID()
    const inputContext = inputContexts.prepare({ agent, chat, owner: String(getConfig().ownerQQ || ''),
      speakers: [senderId, ...(opts.extraSenders || [])].filter(Boolean).map(String), inputId })`);
 s=once(s,'        const next = await hooks.prompt(content, { chat, sessionId, senderId, prevText, ...opts, recentMessages })',
  '        const next = await hooks.prompt(content, { chat, sessionId, senderId, prevText, ...opts, recentMessages, inputContext: inputContext?.capability })');
 s=once(s,"        if (next === null) {\n          log.info(`${chat.chatId}：扩展模块决定这次不交给她`)","        if (next === null) {\n          inputContext?.cancel()\n          log.info(`${chat.chatId}：扩展模块决定这次不交给她`)");
 s=once(s,"        log.warn('扩展模块改提示词出错：', error.message)","        inputContext?.cancel()\n        log.warn('扩展模块改提示词出错：', error.message)");
 s=once(s,'    if (recalledConversation) content = [...content, { type:', '    inputContext?.seal()\n    if (recalledConversation) content = [...content, { type:');
 s=once(s,"    for (const block of admitted.filter((c) => c.type === 'text')) {", "    for (const block of [...admitted.filter((c) => c.type === 'text'), ...(inputContext?.sourceTexts() || []).map(text => ({ text }))]) {");
 s=once(s,"    const message = { id: randomUUID(), role: 'user', content: admitted, source: { kind: SOURCE_KIND, speaker: { role: speakerRole, chat: chat.kind } } }", "    const message = { id: inputId, role: 'user', content: admitted, source: { kind: SOURCE_KIND, speaker: { role: speakerRole, chat: chat.kind } } }\n    inputContext?.commit(message)");
 s=once(s,'      await withPromptCapture(sources, () => agent.steer(message))','      try { await withPromptCapture(sources, () => agent.steer(message)) }\n      catch (error) { inputContext?.cancel(); throw error }');
 s=once(s,'      await withPromptCapture(sources, () => agent.followup(message))','      try { await withPromptCapture(sources, () => agent.followup(message)) }\n      catch (error) { inputContext?.cancel(); throw error }');
 s=once(s,'    disposed = true\n    // 三审 #177', '    disposed = true\n    inputContexts.dispose()\n    // 三审 #177');
 return s;
}
export function patchOwnerRuntimeContext(source,{version,file=OWNER_RUNTIME_CONTEXT_PATCH.file}={}){
 if(version!==OWNER_RUNTIME_CONTEXT_PATCH.version)throw Error('Unsupported owner input-context host version');
 if(file===OWNER_RUNTIME_CONTEXT_PATCH.dependency){
  const next=fs.readFileSync(new URL('../../adapters/aurabot/native/input-context.js',import.meta.url),'utf8');
  if(sha(next)!==OWNER_RUNTIME_CONTEXT_PATCH.helper_sha256)throw Error('Owner input-context helper hash mismatch');
  if(source!==null&&source!==next)throw Error('Unrecognized owner input-context helper');
  return {source:next,receipt:{file,input_sha256:source===null?null:sha(source),after_sha256:sha(next),unchanged:source===next}};
 }
 if(file!==OWNER_RUNTIME_CONTEXT_PATCH.file||typeof source!=='string')throw Error('Unsupported owner input-context file');
 const before=sha(source);
 if(before===OWNER_RUNTIME_CONTEXT_PATCH.after_sha256)return{source,receipt:{file,input_sha256:before,after_sha256:before,unchanged:true}};
 if(before!==OWNER_RUNTIME_CONTEXT_PATCH.before_sha256)throw Error('Unrecognized owner input-context source hash');
 const next=ownerRuntimeContextSource(source),after=sha(next);
 if(after!==OWNER_RUNTIME_CONTEXT_PATCH.after_sha256)throw Error('Owner input-context result hash mismatch: '+after);
 return{source:next,receipt:{file,input_sha256:before,after_sha256:after,unchanged:false}};
}
export function ownerRuntimeContextTransforms(){return[OWNER_RUNTIME_CONTEXT_PATCH.file,OWNER_RUNTIME_CONTEXT_PATCH.dependency].map(file=>({area:'host',path:file,transform:(source,options)=>patchOwnerRuntimeContext(source,{...options,file}).source}));}
