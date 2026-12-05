import vm from 'node:vm';
import {createHash} from 'node:crypto';
import {OWNER_RUNTIME_CONTEXT_PATCH,ownerRuntimeContextSource} from '../../scripts/lib/native-input-context-patch.js';

const sha=value=>createHash('sha256').update(value).digest('hex');
// Only undo this exact reviewed layer for older native-repair fixtures. Unknown
// code is returned intact so each original fixture keeps its rejection policy.
export function nativeInputContextBaseline(source){
 if(sha(source)!==OWNER_RUNTIME_CONTEXT_PATCH.after_sha256)return source;
 const edits=[];
 vm.runInNewContext('('+ownerRuntimeContextSource.toString()+')(value)',{value:'',once:(s,before,after)=>{edits.push([before,after]);return s;}},{timeout:1000});
 let baseline=source;
 for(const[before,after]of edits.reverse()){
  if(baseline.split(after).length!==2)throw Error('Reviewed input-context inverse anchor is not unique');
  baseline=baseline.replace(after,before);
 }
 if(sha(baseline)!==OWNER_RUNTIME_CONTEXT_PATCH.before_sha256||ownerRuntimeContextSource(baseline)!==source)throw Error('Reviewed input-context baseline failed SHA or forward roundtrip');
 return baseline;
}
