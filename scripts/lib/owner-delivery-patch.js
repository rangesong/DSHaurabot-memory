import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';

const sha = source => createHash('sha256').update(source).digest('hex');
const marker = 'thinkstar-owner-delivery-receipts-v1';
export const OWNER_DELIVERY_PATCH = Object.freeze({marker, version:'1.3.0-beta.1', helper_sha256:'db7383a4124206ea12385b7896b60a2452ef3f947fd7507a3f10a76f84026b88', files:Object.freeze({
  'src/chat/hub.js': Object.freeze({before:'ea73bb734dde25f1421cc17396567c2327776d7477257e8a6c281b1b5e73573e', after:'f57d60362ec8b2a4072ad6123665bdc17b28522d4a6c763e21f12b422d6d4db7'}),
  'src/onebot/outbox.js': Object.freeze({before:'109513346a1f8aa324da3412e094656c65f717fe596e1d069c88c02d0b8beae4', after:'25632d0563ae522be4925cd5aec864b2d116fad3285cfc46f27962cd5e37ab99'}),
  'src/host.js': Object.freeze({before:'2527d749c2febbb088e04d289af0db277e4995a42d7c9713adecd846494e4fbe', after:'1f5f18d00ba4443d7da0bbca9a7a0100f1a77342f96c105822935db38c7ecd13'}),
  'src/modules/qq-tools/index.js': Object.freeze({before:'de118ceb7095720245a7c8d9ee7f258b699f6c03847d8bd3d41783dab6c3491a', after:'ec7ade00fc1e3a258cca77afc0fada94d14b89a3414d5c1106f9b8cdec50f5ab'}),
})});
const helper = () => readFileSync(new URL('../../adapters/aurabot/native/owner-delivery.js', import.meta.url),'utf8');
function once(source, before, after) {if(source.split(before).length!==2)throw Error('Owner delivery anchor is not unique: '+before.slice(0,90));return source.replace(before,after);}

const hubHelpers=String.raw`  // thinkstar-owner-delivery-receipts-v1: planned output is never delivery evidence.
  const ownerDeliveryTarget = chatId => chatId === 'private:' + getConfig().ownerQQ
  const ownerConfirmed = result => reallySent(result) && ownerReceiptId(result.message_id) !== null
  const ownerDeliveryBinding = () => ({ version: 1, owner: String(getConfig().ownerQQ || ''), persona: String(getConfig().persona?.current || ''), own: outputScope.getStore()?.ownerOwn === true })
  function canSendQueuedOwnerDelivery(item) {
    const binding = item?.ownerDelivery, cfg = getConfig()
    return !disposed && binding?.version === 1 && binding.owner === String(cfg.ownerQQ || '') && binding.persona === String(cfg.persona?.current || '') && item.chatId === 'private:' + binding.owner
  }
  const ownerReceiptFile = () => dataDir('owner-delivery-receipts.json')
  let ownerReceiptSeen = null
  function ownerSeenState() {
    if (ownerReceiptSeen === null) {
      const saved = readJson(ownerReceiptFile(), () => ({ schema: 1, ids: [] }))
      if (saved?.schema !== 1 || !Array.isArray(saved.ids) || saved.ids.some(id => typeof id !== 'string')) throw new Error('Owner receipt journal is invalid')
      ownerReceiptSeen = new Set(saved.ids)
    }
    return ownerReceiptSeen
  }
  function ownerReceiptLogged(id, at) {
    const date = new Date(at), day = date.getFullYear() + '-' + String(date.getMonth() + 1).padStart(2, '0') + '-' + String(date.getDate()).padStart(2, '0')
    const file = dataDir('chatlog', day + '.jsonl')
    if (!existsSync(file)) return false
    return readFileSync(file, 'utf8').split('\n').filter(Boolean).some(line => JSON.parse(line).ownerDeliveryId === id)
  }
  function commitOwnerSeen(id) {
    const ids = [...ownerSeenState(), id].slice(-1000)
    writeJson(ownerReceiptFile(), { schema: 1, ids })
    ownerReceiptSeen = new Set(ids)
  }
  function observeQueuedOwnerDelivery(item, result) {
    const binding = item?.ownerDelivery, cfg = getConfig(), receipt = item?.ownerDelivered
    if (!binding || binding.version !== 1 || binding.owner !== String(cfg.ownerQQ || '') || binding.persona !== String(cfg.persona?.current || '') || item.chatId !== 'private:' + binding.owner || !ownerConfirmed(result) || String(receipt?.message_id) !== String(result.message_id) || !(receipt?.at > 0)) return false
    const id = 'outbox:' + item.id + ':' + result.message_id
    if (ownerSeenState().has(id)) return true
    const content = ownerReceiptContent(item.params?.message)
    if (!ownerReceiptLogged(id, receipt.at)) {
      if (!content.line || logChat(item.chatId, 'bot', content.line, '', { at: receipt.at, originId: id, ownerDeliveryId: id }) !== true) return false
    }
    commitOwnerSeen(id)
    lastChatAt = Math.max(lastChatAt, receipt.at)
    lastPrivateAt.set(binding.owner, Math.max(lastPrivateAt.get(binding.owner) || 0, receipt.at))
    if (!lastBotToOwner || lastBotToOwner.at <= receipt.at) lastBotToOwner = { at: receipt.at, text: content.text }
    if (!binding.own && content.text) saidElsewhere.set(item.chatId, [...(saidElsewhere.get(item.chatId) || []), { at: receipt.at, text: content.text.slice(0, 300) }].slice(-5))
    // Delayed delivery is archived once, but never replays an old emotion judgment.
    return true
  }
  function finishOwnerDelivery(chatId, opts, failures, interacted, missedAt) {
    const scope = outputScope.getStore(), summary = summarizeOwnerReceipts(scope?.ownerDelivered, { queued: scope?.ownerQueued || [], unknown: scope?.ownerUnknown || 0, failed: failures.length, blocked: scope?.blocked === true })
    if (summary.confirmed) {
      if (summary.line) logChat(chatId, 'bot', summary.line, '', { interaction: [...interacted], originId: 'qq-receipts:' + summary.message_ids.join(',') })
      if (!opts.own && summary.sent) saidElsewhere.set(chatId, [...(saidElsewhere.get(chatId) || []), { at: Date.now(), text: summary.sent.slice(0, 300) }].slice(-5))
      lastChatAt = Date.now()
      lastPrivateAt.set(String(getConfig().ownerQQ), lastChatAt)
      lastBotToOwner = { at: lastChatAt, text: summary.sent }
      if (!scope?.blocked && summary.deliveryStatus === 'sent' && summary.sent && typeof opts.onDelivered === 'function') {
        try { opts.onDelivered() } catch (error) { log.warn('发送回执处理出错：', error.message) }
      }
      onActivity?.({ kind: 'out', chatId, reply: summary.sent, userText: opts.userText || '', deliveryConfirmed: true, messageIds: summary.message_ids })
    }
    return { ...summary, missedAt, failed: failures.length, errors: failures, ...(scope?.blocked ? { blocked: true } : {}) }
  }

`;

function hub(source) {
  let s=once(source,"import { recordUsage, moduleLabel, moduleOfTool } from '../core/usage.js'","import { recordUsage, moduleLabel, moduleOfTool } from '../core/usage.js'\nimport { ownerReceiptId, ownerReceiptContent, summarizeOwnerReceipts } from './owner-delivery.js'");
  s=once(s,"  const outputScope = new AsyncLocalStorage() // 投递期间固定快照，下一轮渲染不能改掉它\n","  const outputScope = new AsyncLocalStorage() // 投递期间固定快照，下一轮渲染不能改掉它\n"+hubHelpers);
  s=once(s,"{ via, at, interaction, originId, proactive } = {})","{ via, at, interaction, originId, proactive, ownerDeliveryId } = {})");
  s=once(s,"...(via ? { via } : {}), ...(proactive ? { proactive } : {}),","...(via ? { via } : {}), ...(proactive ? { proactive } : {}), ...(ownerDeliveryId ? { ownerDeliveryId } : {}),");
  s=once(s,"      bump('sent')\n      if (outputScope.getStore()?.chatId === chatId) {\n        outputScope.getStore().sent++\n        if (reallySent(r)) outputScope.getStore().receipts.push(String(r.message_id))\n      }",`      if (!ownerDeliveryTarget(chatId) || ownerConfirmed(r)) bump('sent')
      if (outputScope.getStore()?.chatId === chatId) {
        if (!ownerDeliveryTarget(chatId) || ownerConfirmed(r)) outputScope.getStore().sent++
        if (reallySent(r)) outputScope.getStore().receipts.push(String(r.message_id))
        if (ownerDeliveryTarget(chatId)) {
          if (ownerConfirmed(r)) outputScope.getStore().ownerDelivered.push({ messageId: String(r.message_id), ...ownerReceiptContent(message, { spoken: opts.ownerSpoken, spokenFile: opts.ownerSpokenFile }) })
          else outputScope.getStore().ownerUnknown++
        }
      }`);
  s=once(s,"      if (opts.proactive) noteProactive(chatId, message, opts)","      if (opts.proactive && (!ownerDeliveryTarget(chatId) || ownerConfirmed(r))) noteProactive(chatId, message, opts)");
  s=once(s,"outbox.add({ action, params, chatId, note, kind: queueKind, ttlMs: queueTtlMs })","outbox.add({ action, params, chatId, note, kind: queueKind, ttlMs: queueTtlMs, ...(ownerDeliveryTarget(chatId) && deliveryScope ? { ownerDelivery: ownerDeliveryBinding() } : {}) })");
  s=once(s,"        if (q.ok) {\n          log.warn(`发到 ${chatId} 时网关还没就绪，已排队补发：${note || error.message}`)","        if (q.ok) {\n          if (ownerDeliveryTarget(chatId) && deliveryScope) deliveryScope.ownerQueued.push(q.id)\n          log.warn(`发到 ${chatId} 时网关还没就绪，已排队补发：${note || error.message}`)");
  s=once(s,"      const detail = sensitive ? '敏感命令回执发送失败' : error.message","      if (ownerDeliveryTarget(chatId) && deliveryScope && !isDefiniteFailure(error)) deliveryScope.ownerUnknown++\n      const detail = sensitive ? '敏感命令回执发送失败' : error.message");
  s=once(s,"    let b64, engine, extras\n","    let b64, engine, extras, ownerSpoken\n");
  s=once(s,"      const voice = await tts.speak(split.spoken)","      ownerSpoken = split.spoken\n      const voice = await tts.speak(split.spoken)");
  s=once(s,"{ throwOnError: true, timeoutMs: FILE_TIMEOUT_MS })","{ throwOnError: true, timeoutMs: FILE_TIMEOUT_MS, ownerSpoken, ownerSpokenFile: 'base64://' + b64 })");
  s=once(s,"return outputScope.run({ chatId, sources, sent: 0, receipts: [], blocked: false,","return outputScope.run({ chatId, sources, sent: 0, receipts: [], ownerDelivered: [], ownerQueued: [], ownerUnknown: 0, ownerOwn: opts.own === true, blocked: false,");
  s=once(s,"    if (outputScope.getStore().blocked && !outputScope.getStore().sent) return silenceTurn(chatId)\n    if (opts.simulate) return items","    if (opts.simulate) return items\n    if (ownerDeliveryTarget(chatId)) return finishOwnerDelivery(chatId, opts, failures, interacted, missedAt)\n    if (outputScope.getStore().blocked && !outputScope.getStore().sent) return silenceTurn(chatId)");
  s=once(s,"    dispose,\n    // 给模块用的出站清洗","    get ownerDeliveryPatchVersion() { return 'thinkstar-owner-delivery-receipts-v1' },\n    canSendQueuedOwnerDelivery,\n    observeQueuedOwnerDelivery,\n    dispose,\n    // 给模块用的出站清洗");
  return s;
}

function outbox(source) {
  let s=once(source,"import { dataDir, ensureDir } from '../core/store.js'","import { dataDir, ensureDir } from '../core/store.js'\nimport { ownerReceiptId } from '../chat/owner-delivery.js'");
  s=once(s,"{ file = dataDir('outbox', 'queue.json'), log, now = Date.now,","{ file = dataDir('outbox', 'queue.json'), log, onOwnerDelivered, canSendOwner, now = Date.now,");
  s=once(s,"  let loaded = false\n","  let loaded = false\n  const ownerDispatching = new Set()\n  const ownerItem = item => item?.ownerDelivery?.version === 1 && typeof item.ownerDelivery.owner === 'string' && typeof item.ownerDelivery.persona === 'string' && item.chatId === 'private:' + item.ownerDelivery.owner\n  const ownerBindingCurrent = item => { try { return canSendOwner?.(item) === true } catch { return false } }\n");
  s=once(s,"      renameSync(tmp, file)\n    } catch (error)","      renameSync(tmp, file)\n      return true\n    } catch (error)");
  s=once(s,"      log?.warn?.('发送队列落盘失败：', error.message)\n","      log?.warn?.('发送队列落盘失败：', error.message)\n      return false\n");
  s=once(s,"items = items.filter((x) => Number(x.expiresAt) > at)","items = items.filter((x) => (ownerItem(x) && (x.ownerDelivered || x.ownerDispatchAt || x.ownerHold || !ownerBindingCurrent(x))) || Number(x.expiresAt) > at)");
  s=once(s,"function add ({ action, params, chatId = '', note = '', kind = 'reply', ttlMs } = {})","function add ({ action, params, chatId = '', note = '', kind = 'reply', ttlMs, ownerDelivery } = {})");
  s=once(s,"      attempts: 0,\n      nextAt: at,","      attempts: 0,\n      nextAt: at,\n      ...(ownerDelivery?.version === 1 && String(chatId) === 'private:' + ownerDelivery.owner && typeof ownerDelivery.persona === 'string' ? { ownerDelivery: { version: 1, owner: String(ownerDelivery.owner), persona: ownerDelivery.persona, own: ownerDelivery.own === true } } : {}),");
  s=once(s,"      items.shift()",`      const disposable = items.findIndex(x => !(ownerItem(x) && (x.ownerDelivered || x.ownerHold || !ownerBindingCurrent(x) || ownerDispatching.has(x.id))))
      if (disposable < 0) return { ok: false, message: '已送达消息的回执尚未归档，暂不接受新补发' }
      items.splice(disposable, 1)`);
  s=once(s,"    items.push(item)\n    save()\n    return { ok: true, id: item.id, expiresAt: item.expiresAt }",`    items.push(item)
    const saved = save()
    if (ownerItem(item) && !saved) {
      items = items.filter(x => x.id !== item.id)
      return { ok: false, message: '主人补发队列未能落盘' }
    }
    return { ok: true, id: item.id, expiresAt: item.expiresAt }`);
  s=once(s,"    let dropped = 0","    let dropped = 0\n    let held = 0");
  s=once(s,"    for (const item of list()) {\n      const at = now()",`    for (const item of list()) {
      const at = now()
      if (ownerItem(item) && ownerDispatching.has(item.id)) continue
      if (ownerItem(item)) {
        const raw = items.find(x => x.id === item.id)
        if (!raw) continue
        if (!ownerBindingCurrent(item)) {
          if (!raw.ownerHold) { raw.ownerHold = { reason: 'owner-binding-unavailable', at }; save() }
          held++
          continue
        }
        if (raw.ownerHold) { delete raw.ownerHold; if (!save()) continue }
      }
      if (ownerItem(item) && item.ownerDelivered) {
        try {
          if (save() && await onOwnerDelivered?.(item, { message_id: item.ownerDelivered.message_id }) === true) remove(item.id)
        } catch (error) { log?.warn?.('主人补发回执等待归档：', error.message) }
        continue
      }
      if (ownerItem(item) && item.ownerDispatchAt) {
        remove(item.id); dropped++
        log?.warn?.('主人补发上次结果未知，不自动重发：' + item.id)
        continue
      }`);
  s=once(s,"      try {\n        await call(item.action, item.params, { retries: 0, timeoutMs: 30_000 })\n        remove(item.id)",`      if (ownerItem(item)) {
        const raw = items.find(x => x.id === item.id)
        if (!raw) continue
        raw.ownerDispatchAt = at
        if (!save()) { delete raw.ownerDispatchAt; continue }
        ownerDispatching.add(item.id)
      }
      try {
        const result = await call(item.action, item.params, { retries: 0, timeoutMs: 30_000 })
        if (ownerItem(item)) {
          const raw = items.find(x => x.id === item.id)
          if (ownerReceiptId(result?.message_id) === null) {
            remove(item.id); dropped++
            log?.warn?.('主人补发没有真实消息回执，不自动重发：' + item.id)
          } else if (raw) {
            raw.ownerDelivered = { message_id: String(result.message_id), at: now() }
            delete raw.ownerDispatchAt
            sent++
            try {
              if (save() && await onOwnerDelivered?.({ ...raw }, result) === true) remove(item.id)
            } catch (error) { log?.warn?.('主人补发已送达，回执等待归档：', error.message) }
          }
          continue
        }
        remove(item.id)`);
  s=once(s,"        item.attempts = Number(item.attempts || 0) + 1","        if (ownerItem(item)) { const raw = items.find(x => x.id === item.id); if (raw) delete raw.ownerDispatchAt }\n        item.attempts = Number(item.attempts || 0) + 1");
  s=once(s,"        break\n      }\n    }\n    return { sent, dropped, left: list().length }","        break\n      } finally { ownerDispatching.delete(item.id) }\n    }\n    return { sent, dropped, left: list().length, ...(held ? { held } : {}) }");
  return '// thinkstar-owner-delivery-receipts-v1\n'+s;
}

function host(source) {return once(source,"  const outbox = createOutbox({ log: logger.child('outbox') })","  // thinkstar-owner-delivery-receipts-v1: only a real delayed confirmation reaches the owner journal.\n  const outbox = createOutbox({ log: logger.child('outbox'), canSendOwner: item => hub?.canSendQueuedOwnerDelivery?.(item) === true, onOwnerDelivered: (item, result) => hub?.observeQueuedOwnerDelivery?.(item, result) === true })");}
function tools(source) {return once(source,"          if (!r) return { ok: false, message: '没发出去：这条被拦下了，或者内容是空的' }",`          if (!r) return { ok: false, message: '没发出去：这条被拦下了，或者内容是空的' }
          // thinkstar-owner-delivery-receipts-v1: owner delivery status is based on real receipt IDs.
          if (kind === 'private' && String(id) === String(cfg.ownerQQ) && r.deliveryStatus) {
            const status = r.deliveryStatus
            if (status === 'sent') return { ok: true, delivery: status, message_ids: r.message_ids, message: '已确认送达' }
            if (status === 'partial') return { ok: false, delivery: status, message_ids: r.message_ids, queued: r.queued, message: '仅部分内容确认送达；其余待确认或失败，不能声称整条发完' }
            if (status === 'pending') return { ok: false, delivery: status, queued: r.queued, message: '已排队，尚未确认送达；不要重复发送或声称已发出' }
            if (status === 'unknown') return { ok: false, delivery: status, message: '发送结果未知；不要自动重发或声称已送达' }
            return { ok: false, delivery: status, message: '没有确认送达；不要声称已发出' }
          }`);}

const transforms = {'src/chat/hub.js':hub,'src/onebot/outbox.js':outbox,'src/host.js':host,'src/modules/qq-tools/index.js':tools};
export function patchOwnerDelivery(source,{version,file}={}) {
  if(version!==OWNER_DELIVERY_PATCH.version)throw Error('Unsupported owner delivery host version');
  if(file==='src/chat/owner-delivery.js') {const next=helper();if(sha(next)!==OWNER_DELIVERY_PATCH.helper_sha256)throw Error('Owner delivery helper hash differs');if(source!==null&&source!==next)throw Error('Unrecognized owner delivery helper');return {source:next,receipt:{file,marker,input_sha256:source===null?null:sha(source),after_sha256:sha(next),unchanged:source===next}};}
  const spec=OWNER_DELIVERY_PATCH.files[file];if(!spec||typeof source!=='string')throw Error('Unsupported owner delivery file');
  const before=sha(source);if(spec.after&&before===spec.after)return{source,receipt:{file,marker,input_sha256:before,after_sha256:before,unchanged:true}};
  if(before!==spec.before)throw Error('Unrecognized owner delivery source hash: '+file);
  const next=transforms[file](source),after=sha(next);
  if(after!==spec.after)throw Error('Owner delivery result hash differs: '+file+' '+after);
  return {source:next,receipt:{file,marker,input_sha256:before,after_sha256:after,unchanged:false}};
}
export function ownerDeliveryTransforms(){return ['src/chat/owner-delivery.js',...Object.keys(OWNER_DELIVERY_PATCH.files)].map(file=>({area:'host',path:file,transform:(source,options)=>patchOwnerDelivery(source,{...options,file}).source}));}
