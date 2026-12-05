import {createHash} from 'node:crypto';

export const OWNER_SHORT_CONTEXT_PATCH=Object.freeze({
 marker:'thinkstar-owner-short-context-v1',version:'1.3.0-beta.1',file:'memory/memory.js',
 before_sha256:'d84c5da3a6527ad024bd12a1119c1732b1be4cd14526c6f8087324c9c368f808',
 after_sha256:'94d1ca8d0a1d7d39c562033f7e40d55b4db4234dc5972cd5347c19eeaaa8afc0',
});
const sha=value=>createHash('sha256').update(value).digest('hex');
function once(source,before,after){if(source.split(before).length!==2)throw Error('Owner short-context anchor is not unique');return source.replace(before,after);}
const helper=String.raw`  // thinkstar-owner-short-context-v1: derived impressions cannot supersede newer owner dialogue.
  // Owner input is journaled before prompt hooks. Holding the prior impression
  // on a normal next turn is intentional; current SDK dialogue stays primary.
  function ownerShortTermUsable(qq, state, snapshot) {
    const owner = String(getConfig().ownerQQ || '')
    if (!owner || String(qq) !== owner) return true
    const now = Date.now(), through = Number(state.through), at = Number(state.at) || through
    const since = at - (getConfig().memory.shortTermHours ?? 2) * 3600_000
    const first = dayKey(new Date(since)), last = dayKey(new Date(now))
    let coveredUser = false
    for (const day of hub?.chatLogDays?.() || []) {
      if (day < first || day > last) continue
      for (const row of hub.chatLogOf(day)) {
        const t = Number(row.t)
        if (row.chatId !== 'private:' + owner || row.kind === 'seen' || !Number.isFinite(t) || t < since || t > now) continue
        if (t > through) return false
        if (row.forgottenAt || String(row.text || '').startsWith('【系统') || parseMemoryCommand(row.text) || !rememberedRow(row, snapshot) || !stripMemoryHints(row.text)) continue
        if (row.who !== 'bot') coveredUser = true
      }
    }
    return coveredUser
  }
  // Background scheduling must retain its original fresh-state/via-switch rules.
  function freshShortTermOf(qq) {
    const cfg = getConfig().memory
    if (!cfg.enabled || cfg.shortTerm === false || !remembers(qq)) return null
    const state = load().shortTerm?.[String(qq)]
    return shortTermFresh(state) ? state : null
  }
`;
export function patchOwnerShortContext(source,{version}={}){
 if(version!==OWNER_SHORT_CONTEXT_PATCH.version)throw Error('Unsupported owner short-context host version');
 if(typeof source!=='string')throw Error('Owner short-context source must be UTF-8 text');
 const before=sha(source);
 if(before===OWNER_SHORT_CONTEXT_PATCH.after_sha256)return{source,receipt:{...OWNER_SHORT_CONTEXT_PATCH,input_sha256:before,unchanged:true}};
 if(before!==OWNER_SHORT_CONTEXT_PATCH.before_sha256)throw Error('Unrecognized owner short-context source hash');
 let next=once(source,'    const state = load().shortTerm?.[String(qq)]\n    return shortTermFresh(state) ? state : null',
  '    const snapshot = load(), state = snapshot.shortTerm?.[String(qq)]\n    return shortTermFresh(state) && ownerShortTermUsable(qq, state, snapshot) ? state : null');
 next=once(next,'  function shortTermOf(qq) {',helper+'  function shortTermOf(qq) {');
 next=once(next,'    for (const [qq, rows] of groups) {\n      if (!canProfile(qq)) continue',
  "    for (const [qq, rows] of groups) {\n      if (String(qq) === String(getConfig().ownerQQ || '') && !rows.some(row => row.who !== 'bot')) continue\n      if (!canProfile(qq)) continue");
 next=once(next,'      const old = shortTermOf(qq)','      const old = freshShortTermOf(qq)');
 const after=sha(next);if(after!==OWNER_SHORT_CONTEXT_PATCH.after_sha256)throw Error('Owner short-context result hash differs: '+after);
 return{source:next,receipt:{...OWNER_SHORT_CONTEXT_PATCH,input_sha256:before,unchanged:false}};
}
export function ownerShortContextTransforms(){return[{area:'modules',path:OWNER_SHORT_CONTEXT_PATCH.file,transform:(source,options)=>patchOwnerShortContext(source,options).source}];}
