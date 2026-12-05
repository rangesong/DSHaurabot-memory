import fs from 'node:fs';
import vm from 'node:vm';
import {createHash} from 'node:crypto';
import {OWNER_DELIVERY_PATCH,patchOwnerDelivery} from '../../scripts/lib/owner-delivery-patch.js';

const sha=value=>createHash('sha256').update(value).digest('hex');
export function ownerDeliveryHubBaseline(source){
 const file='src/chat/hub.js',spec=OWNER_DELIVERY_PATCH.files[file],hash=sha(source);
 if(hash===spec.before)return source;
 if(hash!==spec.after)throw Error('Unrecognized owner-delivery negative fixture baseline');
 const program=fs.readFileSync(new URL('../../scripts/lib/owner-delivery-patch.js',import.meta.url),'utf8');
 const start=program.indexOf('const hubHelpers='),end=program.indexOf('\nfunction outbox(');
 if(start<0||end<=start)throw Error('Reviewed owner-delivery transform definition unavailable');
 const edits=[];
 vm.runInNewContext(program.slice(start,end)+'\nhub(value);',{value:'',once:(s,before,after)=>{edits.push([before,after]);return s;}},{timeout:1000});
 let baseline=source;
 for(const[before,after]of edits.reverse()){
  if(baseline.split(after).length!==2)throw Error('Reviewed owner-delivery inverse anchor is not unique');
  baseline=baseline.replace(after,before);
 }
 if(sha(baseline)!==spec.before||patchOwnerDelivery(baseline,{file,version:OWNER_DELIVERY_PATCH.version}).source!==source)throw Error('Owner-delivery negative baseline failed SHA or forward roundtrip');
 return baseline;
}
