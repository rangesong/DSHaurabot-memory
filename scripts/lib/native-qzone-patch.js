import fs from 'node:fs';
import {createHash} from 'node:crypto';

const sha=value=>createHash('sha256').update(value).digest('hex');
export const QZONE_PUBLICATION_PATCH={
  marker:'thinkstar-qzone-publication-v1',version:'1.3.0-beta.1',
  helper:{area:'host',path:'src/features/qzone-publication.js',sha256:'4537c7fd048cc6d47f06a6abb3f1c0f3b373e61f519a2bd8076ac4076ba952df'},
  files:[
    {area:'host',path:'src/features/qzone.js',before:'e9d959b34c649c7a0ad0dfc52f5ef8ab46f89fa6c4ba19f0a1f5154eecec366a',after:'adcd618b4baf0b801a9114e43df5e88afc9e8b8da686f54bc07f2f834b54d3e9'},
    {area:'host',path:'src/modules/diary/index.js',before:'cee5e89dff0117ffe812c00776331c601d5cd2ac0102dc8cb152ad93f6169b13',after:'9ec07e8b7b99aa405cfa9088c7e4afa21f6e129c960bb232522df39e546b133b'},
    {area:'modules',path:'memory/memory.js',before:'94d1ca8d0a1d7d39c562033f7e40d55b4db4234dc5972cd5347c19eeaaa8afc0',after:'2af4ede88c21e92b53d4ebe0a542f4df21dad7f95d8f88d4dab990c974f5bdac'},
  ],
};
const tick=String.raw`  async function tick() {
    await publications.repairProjections()
    const cfg = getConfig()
    if (!cfg.enabled || !cfg.diary.enabled || busy) return
    const today = dayKey()
    if (state().plan.day !== today) {
      publications.mutate(s => { if (s.plan.day !== today) s.plan = { day: today, times: planDiaryTimes(cfg.diary), done: [], retry: {} } })
      log.info('今天的日记时间：' + (state().plan.times.map(m => String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0')).join('、') || '（不写）'))
    }
    const s = state(), now = new Date(), nowMin = now.getHours() * 60 + now.getMinutes()
    const due = s.plan.times.find(m => m <= nowMin && !s.plan.done.includes(m))
    if (due === undefined) return
    const retry = s.plan.retry && s.plan.retry[due]
    if (retry && retry.at > Date.now()) return
    const once = cfg.diary.onceDailyAttempt === true && Number(cfg.diary.timesPerDay) === 1
    const commitPlan = fn => publications.mutate(latest => { if (latest.plan.day === today) fn(latest.plan) })
    if (once) commitPlan(plan => { if (!plan.done.includes(due)) plan.done.push(due); if (plan.retry) delete plan.retry[due] })
    log.info(retry ? '写日记没成功，再试一次（第 ' + (retry.count + 1) + ' 次）' : '到点了，写一篇空间日记')
    const r = await writeDiary({ publicationKey: 'auto:' + today + ':' + due, retry: Boolean(retry) })
    // Unknown is local to this occurrence. Do not create a second remote post.
    if (r && (r.ok || r.preview || r.deliveryStatus === 'unknown')) {
      commitPlan(plan => { if (!plan.done.includes(due)) plan.done.push(due); if (plan.retry) delete plan.retry[due] })
      return
    }
    if (once) { log.warn('空间日记本次未完成，按每日一次设置不再自动重试'); return }
    const count = (retry && retry.count || 0) + 1, delayMin = RETRY_DELAY_MIN[count - 1]
    if (!delayMin) {
      commitPlan(plan => { if (!plan.done.includes(due)) plan.done.push(due); if (plan.retry) delete plan.retry[due] })
      log.warn('写日记连续失败 ' + count + ' 次，今天这一篇先跳过'); return
    }
    commitPlan(plan => { plan.retry = { ...(plan.retry || {}), [due]: { at: Date.now() + delayMin * 60_000, count } } })
    log.warn('写日记失败，' + delayMin + ' 分钟后再试（' + (r && r.message ? r.message : '未知错误') + '）')
  }`;

// Exact, inspectable replacements also support test-only reconstruction of the
// reviewed old program after this repair has been installed. They are not a
// wildcard compatibility path: both directions require complete file hashes.
export const QZONE_PUBLICATION_EDITS={
  'host/src/features/qzone.js':[
    ["import { cleanOutboundText } from '../chat/reply.js'", "import { cleanOutboundText } from '../chat/reply.js'\nimport { isDefiniteFailure } from '../onebot/client.js'\nimport { createQzonePublications } from './qzone-publication.js'"],
    [String.raw`  const state = () => readJson(file(), () => ({ plan: { day: '', times: [], done: [] }, history: [] }))
  const save = (s) => writeJson(file(), s)
  let busy = false`,String.raw`  const publications = createQzonePublications({ file, getConfig, onDiary, log })
  const state = publications.read
  let busy = false

  async function post(content, { images = [], visibility, beforeSend, publicationKey, publicationScope, media = [], warnings = [], retry = false } = {}) {
    const text = cleanOutboundText(content, { warn: message => log.warn('空间：' + message) }).trim()
    if (!text) return { ok: false, message: '说说是空的' }
    return publications.publish(text, { images, visibility, publicationKey, publicationScope, media, warnings, retry },
      ({ images: selected, beforeSubmit }) => sendOnce(text, { images: selected, visibility, beforeSend: () => { beforeSend?.(); beforeSubmit() } }))
  }`],
    ["  async function post(content, { images = [], visibility, beforeSend } = {}) {", "  async function sendOnce(content, { images = [], visibility, beforeSend } = {}) {"],
    ["    const text = cleanOutboundText(content, { warn: (message) => log.warn(`空间：${message}`) }).trim()", "    const text = String(content).trim()"],
    ["      const tid = String(r?.tid ?? r?.id ?? r ?? '')", "      const receiptId = r?.tid ?? r?.id\n      const tid = typeof receiptId === 'string' || typeof receiptId === 'number' && Number.isFinite(receiptId) ? String(receiptId) : ''"],
    ["      return { ok: false, message: error.message }\n    }\n  }\n\n  async function remove(tid)",String.raw`      const definite = isDefiniteFailure(error)
      const mediaRejected = definite && /(?:unsupported|invalid).{0,20}(?:image|media)|(?:不支持|无法解析|格式错误).{0,12}(?:图片|图像)|(?:图片|图像).{0,12}(?:不支持|格式错误)/i.test(String(error.data?.message || ''))
      return { ok: false, message: error.message, deliveryStatus: definite ? 'failed' : 'unknown', mediaRejected }
    }
  }

  async function remove(tid)`],
    [String.raw`    const s = state()
    let changed = false
    for (const entry of s.history) {
      if (String(entry.tid) === tid) {
        entry.deletedAt = Date.now()
        changed = true
      }
    }
    if (changed) save(s)`,String.raw`    publications.mutate(s => {
      for (const entry of s.history) if (String(entry.tid) === tid) entry.deletedAt = Date.now()
    })`],
    [String.raw`        const s = state()
        const checkedAt = Date.now()
        for (const entry of s.history) {
          if (!entry.tid || !entry.ok || entry.dryRun || entry.deletedAt || entry.at > startedAt) continue
          if (ids.has(String(entry.tid))) entry.remoteCheckedAt = checkedAt
          else if (complete) { entry.deletedAt = checkedAt; entry.deletedSource = 'space-list' }
        }
        save(s)`,String.raw`        const checkedAt = Date.now()
        publications.mutate(s => {
          for (const entry of s.history) {
            if (!entry.tid || !entry.ok || entry.dryRun || entry.deletedAt || entry.at > startedAt) continue
            if (ids.has(String(entry.tid))) entry.remoteCheckedAt = checkedAt
            else if (complete) { entry.deletedAt = checkedAt; entry.deletedSource = 'space-list' }
          }
        })`],
    ["  async function writeDiary({ visibility, preview = false } = {}) {", "  async function writeDiary({ visibility, preview = false, publicationKey, retry = false } = {}) {\n    const publicationScope = publications.scope()\n    publicationKey ||= publications.newKey('diary')\n    if (!preview) { const prior = publications.result(publicationKey); if (prior && !(retry && prior.deliveryStatus === 'failed')) return prior }"],
    [String.raw`        const r = await post(draft.text, { images: draft.images, visibility, beforeSend: draft.beforeSend })
        const s = state()
        s.history.unshift({
          at: Date.now(), text: draft.text, ok: r.ok, tid: r.tid || '', dryRun: Boolean(r.dryRun),
          visibility: r.visibility || audience.visibility, target_uins: r.target_uins || [],
          error: r.ok ? '' : r.message, media: (r.imageIndexes || []).map((index) => draft.media[index]),
          imageCount: r.imageCount || 0, warnings: draft.warnings,
        })
        s.history = s.history.slice(0, 100)
        save(s)
        if (r.ok && !r.dryRun) {
          try { onDiary?.(draft.text) } catch (error) {}
        }`,String.raw`        const r = await post(draft.text, { images: draft.images, visibility, beforeSend: draft.beforeSend, publicationKey, publicationScope, media: draft.media, warnings: draft.warnings, retry })`],
    ["      let text = await hub.runSystemTurn('diary', '空间日记', prompt, ...(preview ? [{ noTools: true, key: 'preview' }] : []))", "      let text = await hub.runSystemTurn('diary', '空间日记', prompt, { noTools: true, key: preview ? 'preview' : undefined })"],
    [String.raw`      let r = await post(text, { visibility, images })
      // 配图发不出去（比如空间不认这张图）不能把整篇日记憋回去：退回只发文字，日记照发
      if (!r.ok && images.length) {
        log.warn('日记配图没发成，改成只发文字：', r.message)
        images.length = 0
        r = await post(text, { visibility })
      }
      const s = state()
      s.history.unshift({ at: Date.now(), text, ok: r.ok, tid: r.tid || '', dryRun: Boolean(r.dryRun), visibility: r.visibility || visibility || cfg.visibility, target_uins: r.target_uins || [], error: r.ok ? '' : r.message })
      s.history = s.history.slice(0, 100)
      save(s)
      if (r.ok && !r.dryRun) {
        try { onDiary?.(text) } catch (error) {}
      }
      return { ...r, text, images: images.length }`,String.raw`      const r = await post(text, { visibility, images, publicationKey, publicationScope, retry })
      return { ...r, images: r.imageCount || 0 }`],
    ["  async function tick() {\n    const cfg = getConfig()\n    if (!cfg.enabled || !cfg.diary.enabled) return\n    const s = state()\n    const today = dayKey()\n    if (s.plan.day !== today) {\n      s.plan = { day: today, times: planDiaryTimes(cfg.diary), done: [], retry: {} }\n      save(s)\n      log.info(`今天的日记时间：${s.plan.times.map((m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`).join('、') || '（不写）'}`)\n    }\n    const now = new Date()\n    const nowMin = now.getHours() * 60 + now.getMinutes()\n    const due = s.plan.times.find((m) => m <= nowMin && !s.plan.done.includes(m))\n    if (due === undefined) return\n    const retry = s.plan.retry && s.plan.retry[due]\n    if (retry && retry.at > Date.now()) return\n    const once = cfg.diary.onceDailyAttempt === true && Number(cfg.diary.timesPerDay) === 1\n    if (once) {\n      // Persist before model work so a crash or failed call cannot create a second daily attempt.\n      if (!s.plan.done.includes(due)) s.plan.done.push(due)\n      if (s.plan.retry) delete s.plan.retry[due]\n      save(s)\n    }\n    log.info(retry ? `写日记没成功，再试一次（第 ${retry.count + 1} 次）` : '到点了，写一篇空间日记')\n    const r = await writeDiary()\n    if (r && (r.ok || r.preview)) {\n      if (!s.plan.done.includes(due)) s.plan.done.push(due)\n      if (s.plan.retry) delete s.plan.retry[due]\n      save(s)\n      return\n    }\n    // writeDiary 内部已经记过 warn；这里只负责重试节奏\n    if (once) { log.warn('空间日记本次未完成，按每日一次设置不再自动重试'); return }\n    const count = (retry && retry.count || 0) + 1\n    const delayMin = RETRY_DELAY_MIN[count - 1]\n    if (!delayMin) {\n      s.plan.done.push(due)\n      if (s.plan.retry) delete s.plan.retry[due]\n      save(s)\n      log.warn(`写日记连续失败 ${count} 次，今天这一篇先跳过`)\n      return\n    }\n    s.plan.retry = { ...(s.plan.retry || {}), [due]: { at: Date.now() + delayMin * 60_000, count } }\n    save(s)\n    log.warn(`写日记失败，${delayMin} 分钟后再试（${r && r.message ? r.message : '未知错误'}）`)\n  }",tick],
    ["  return { post, remove, writeDiary, tick, syncHistory, history: () => state().history, nextTime }", "  return { post, remove, writeDiary, tick, syncHistory, history: () => state().history, nextTime, dispose: publications.dispose }"],
  ],
  'host/src/modules/diary/index.js':[
    ["import { createQzone } from '../../features/qzone.js'", "import { createQzone } from '../../features/qzone.js'\nimport { qzoneToolPublicationKey } from '../../features/qzone-publication.js'"],
    ["files: ['features/qzone.js', 'features/qzone-audience.js', 'features/diary-image.js']", "files: ['features/qzone.js', 'features/qzone-publication.js', 'features/qzone-audience.js', 'features/diary-image.js']"],
    ["onDiary: (text) => memory.add?.({ text: `我在 QQ 空间写过：${text}`, importance: 0.55, tags: ['空间日记'], source: 'diary' })", "onDiary: (text, { publicationKey, saidAt } = {}) => memory.add?.({ text: `我在 QQ 空间写过：${text}`, importance: 0.55, tags: ['空间日记'], source: 'diary', publicationKey, saidAt })"],
    ["    api.every(60_000,", "    api.onDispose(() => qzone.dispose())\n    api.every(60_000,"],
    ["api.tool(({ chat, level })", "api.tool(({ chat, level, sessionId })"],
    ["execute: async ({ content, images, visibility }) => {", "execute: async ({ content, images, visibility }, exec) => {"],
    ["{ images: Array.isArray(images) ? images.slice(0, 4) : [], visibility })", "{ images: Array.isArray(images) ? images.slice(0, 4) : [], visibility, publicationKey: qzoneToolPublicationKey({ sessionId, exec, turnBoundaryOf: session => api.dsh.get('agents')?.turnBoundaryOf?.(session) }) })"],
    ["return r.ok ? { ok: true, message: '发好了（' + (r.label || r.visibility) + '）', tid: r.tid } : { ok: false, message: r.message }", "return r.ok ? { ok: true, message: '发好了（' + (r.label || r.visibility) + '）', tid: r.tid, deliveryStatus: r.deliveryStatus, publicationKey: r.publicationKey } : { ok: false, message: r.message, deliveryStatus: r.deliveryStatus, publicationKey: r.publicationKey }"],
  ],
  'modules/memory/memory.js':[
    ["kind, meta, followUp, guard = null, acquaintedOnly = false }) {", "kind, meta, followUp, guard = null, acquaintedOnly = false, publicationKey = '' }) {"],
    [String.raw`    const s = load()
    const spokenAt = Number(saidAt) || Date.now()`,String.raw`    const s = load()
    // thinkstar-qzone-publication-v1: this is an event identity, not sameFact.
    const diaryKey = source === 'diary' && typeof publicationKey === 'string' && /^[a-f0-9]{64}$/.test(publicationKey) ? publicationKey : ''
    if (diaryKey) {
      const id = s.diaryPublications?.[diaryKey] || s.items.find(m => m.source === 'diary' && m.publicationKey === diaryKey)?.id
      if (id) return s.items.some(m => m.id === id) ? { ok: true, id, message: '✓' } : { ok: true, publicationSkipped: true, message: '这条发布已记账，原记忆已移除，保持原来的移除结果' }
    }
    const spokenAt = Number(saidAt) || Date.now()`],
    ["    const dup = s.items.find((m) => isCurrent(m)", "    const dup = !diaryKey && s.items.find((m) => isCurrent(m)"],
    ["    item.validFrom = from", "    if (diaryKey) item.publicationKey = diaryKey\n    item.validFrom = from"],
    [String.raw`    save(s)
    return s.items.includes(item) ? { ok: true, message: '✓', id: item.id } : { ok: false, message: '这个来源的记忆已满' }`,String.raw`    if (diaryKey && s.items.includes(item)) { s.diaryPublications ||= {}; s.diaryPublications[diaryKey] = item.id }
    save(s)
    return s.items.includes(item) ? { ok: true, message: '✓', id: item.id } : { ok: false, message: '这个来源的记忆已满' }`],
  ],
};

// Unique reviewed interval; its full-file before/after SHA remains the authority.
export function patchNativeQzone(source,file,{version}={}){
  if(version!==QZONE_PUBLICATION_PATCH.version)throw Error('Unsupported qzone publication host version');
  const item=QZONE_PUBLICATION_PATCH.files.find(row=>row.area+'/'+row.path===file);
  if(!item||typeof source!=='string')throw Error('Unreviewed qzone publication target');
  const before=sha(source);if(before===item.after)return source;
  if(before!==item.before)throw Error('Unrecognized qzone publication source hash: '+file);
  let next=source;
  for(const [old,replacement]of QZONE_PUBLICATION_EDITS[file]){if(next.split(old).length!==2)throw Error('Qzone publication anchor is not unique: '+file);next=next.replace(old,replacement);}
  if(sha(next)!==item.after)throw Error('Qzone publication result hash differs: '+file+' '+sha(next));
  return next;
}
// Code-only fixture/restoration aid. Unknown text is returned unchanged so its
// owning version guard still rejects it; no fuzzy inverse or fallback applies.
export function reviewedNativeQzoneBaseline(source,file){
  const item=QZONE_PUBLICATION_PATCH.files.find(row=>row.area+'/'+row.path===file);
  if(!item||typeof source!=='string'||sha(source)!==item.after)return source;
  let before=source;
  for(const [old,replacement]of [...QZONE_PUBLICATION_EDITS[file]].reverse()){
    if(before.split(replacement).length!==2)throw Error('Qzone inverse anchor is not unique');before=before.replace(replacement,old);
  }
  if(sha(before)!==item.before||patchNativeQzone(before,file,{version:QZONE_PUBLICATION_PATCH.version})!==source)throw Error('Qzone reviewed baseline roundtrip failed');
  return before;
}
export function qzonePublicationTransforms(){
  const helper=fs.readFileSync(new URL('../../adapters/aurabot/native/qzone-publication.js',import.meta.url),'utf8');
  if(sha(helper)!==QZONE_PUBLICATION_PATCH.helper.sha256)throw Error('Qzone publication helper differs from reviewed hash');
  return [{...QZONE_PUBLICATION_PATCH.helper,transform:(source,{version}={})=>{
    if(version!==QZONE_PUBLICATION_PATCH.version)throw Error('Unsupported qzone publication helper version');
    if(source!==null&&sha(source)!==QZONE_PUBLICATION_PATCH.helper.sha256)throw Error('Unrecognized qzone publication helper');return helper;
  }},...QZONE_PUBLICATION_PATCH.files.map(row=>({area:row.area,path:row.path,transform:(source,options)=>patchNativeQzone(source,row.area+'/'+row.path,options)}))];
}
