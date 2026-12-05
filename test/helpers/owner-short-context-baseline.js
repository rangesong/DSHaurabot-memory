import assert from 'node:assert/strict';
import {reviewedNativeQzoneBaseline} from '../../scripts/lib/native-qzone-patch.js';
import fs from 'node:fs';
import {createHash} from 'node:crypto';
import {OWNER_SHORT_CONTEXT_PATCH,patchOwnerShortContext} from '../../scripts/lib/owner-short-context-patch.js';

const sha=value=>createHash('sha256').update(value).digest('hex');
function once(source,before,after){assert.equal(source.split(before).length,2,'Reviewed baseline reverse anchor must occur exactly once');return source.replace(before,after);}

// Only remove this one reviewed forward patch. Older and unknown inputs retain
// the callers' existing version/hash refusal behavior; no private backup is read.
export function ownerShortContextBaseline(source){
 source=reviewedNativeQzoneBaseline(source,'modules/memory/memory.js');
 if(sha(source)!==OWNER_SHORT_CONTEXT_PATCH.after_sha256)return source;
 const patch=fs.readFileSync(new URL('../../scripts/lib/owner-short-context-patch.js',import.meta.url),'utf8').replaceAll('\r\n','\n');
 const helper=patch.match(/const helper=String.raw`([\s\S]*?)`;/)?.[1];assert.ok(helper,'Exact reviewed helper literal is required');
 let before=once(source,helper,'');
 before=once(before,'    const snapshot = load(), state = snapshot.shortTerm?.[String(qq)]\n    return shortTermFresh(state) && ownerShortTermUsable(qq, state, snapshot) ? state : null','    const state = load().shortTerm?.[String(qq)]\n    return shortTermFresh(state) ? state : null');
 before=once(before,"      if (String(qq) === String(getConfig().ownerQQ || '') && !rows.some(row => row.who !== 'bot')) continue\n",'');
 before=once(before,'      const old = freshShortTermOf(qq)','      const old = shortTermOf(qq)');
 assert.equal(sha(before),OWNER_SHORT_CONTEXT_PATCH.before_sha256,'The entire reconstructed profile baseline must match its reviewed hash');
 assert.equal(patchOwnerShortContext(before,{version:OWNER_SHORT_CONTEXT_PATCH.version}).source,source,'The complete forward transformation must exactly round-trip');
 return before;
}
