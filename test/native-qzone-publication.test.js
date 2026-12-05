import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import {DatabaseSync} from 'node:sqlite';
import {testRuntimeRoot,writeTestResult} from '../scripts/lib/test-workspace.js';
import {createQzonePublications,qzoneToolPublicationKey,writeQzoneState} from '../adapters/aurabot/native/qzone-publication.js';
import {QZONE_PUBLICATION_PATCH,QZONE_PUBLICATION_EDITS,patchNativeQzone,qzonePublicationTransforms,reviewedNativeQzoneBaseline} from '../scripts/lib/native-qzone-patch.js';
import {extractRuntime} from './helpers/extract-host-runtime.js';
import {nativeChatSnapshot,updateNativeChat} from '../scripts/lib/native-chat-updater.js';

const HOST=process.env.AURABOT_NATIVE_HOST||'D:/DSH/profiles/desktop/node_modules/dsh-aurabot-qq';
const nativeFile=path.join(HOST,'src/features/qzone.js');
const available=fs.existsSync(nativeFile),active={skip:!available};
const sha=value=>createHash('sha256').update(value).digest('hex');
const BEFORE='e9d959b34c649c7a0ad0dfc52f5ef8ab46f89fa6c4ba19f0a1f5154eecec366a';
function baseline(source,file){
 const row=QZONE_PUBLICATION_PATCH.files.find(x=>x.area+'/'+x.path===file);if(sha(source)===row.before)return source;
 assert.equal(sha(source),row.after,'Unknown native source must not become a fixture');let old=source;
 for(const [before,after]of [...QZONE_PUBLICATION_EDITS[file]].reverse()){assert.equal(old.split(after).length,2);old=old.replace(after,before);}
 assert.equal(sha(old),row.before);assert.equal(patchNativeQzone(old,file,{version:QZONE_PUBLICATION_PATCH.version}),source);return old;
}
const original=available?baseline(fs.readFileSync(nativeFile,'utf8'),'host/src/features/qzone.js'):'';
const patched=available?patchNativeQzone(original,'host/src/features/qzone.js',{version:QZONE_PUBLICATION_PATCH.version}):'';
if(available)assert.equal(sha(original),BEFORE,'Use the exact reviewed native baseline');
const initial=()=>({plan:{day:'',times:[],done:[]},history:[],untouched:{synthetic:'keep'}});
const onebotLib=available?await import(pathToFileURL(path.join(HOST,'src/onebot/client.js')).href):null;
function qzoneFixture(source=original,{once=true,send,onDiary,model,fetchImage,composeDiary}={}){
 let state=initial(),sends=0,memories=0,modelOptions=[];
 const folder=fs.mkdtempSync(path.join(testRuntimeRoot(null),'native-qzone-')),file=path.join(folder,'diary.json'),after=source.includes('createQzonePublications');
 fs.writeFileSync(file,JSON.stringify(state));
 const cfg={enabled:true,dryRun:false,visibility:'friends',ownerQQ:'synthetic-owner',persona:{current:'synthetic-persona'},diary:{enabled:true,timesPerDay:1,windowStart:'00:00',windowEnd:'00:01',minGapMinutes:1,onceDailyAttempt:once,minChars:1,maxChars:100,attachImage:false}};
 const deps={dataDir:()=>file,readJson:()=>structuredClone(state),writeJson:(_file,next)=>{state=structuredClone(next);},fetchImage:fetchImage||(async()=>Buffer.from('synthetic')),resolveAudience:()=>({visibility:'friends',label:'好友',ugc_right:1}),cleanOutboundText:s=>String(s),createQzonePublications,isDefiniteFailure:onebotLib.isDefiniteFailure};
 const code=source.replace(/^import .*\n/gm,'').replace(/export function /g,'function ');
 const create=Function(...Object.keys(deps),code+'\nreturn createQzone;')(...Object.values(deps));
 const hub={chatLogOf:()=>[],runSystemTurn:async(...args)=>{modelOptions.push(args[3]);return model?model(...args):'合成说说';}},onebot={call:async(action,args)=>{sends++;return send?send(action,args,sends):{tid:'synthetic-tid-'+sends};}};
 const qzone=create({getConfig:()=>cfg,log:{info(){},warn(){}},hub,onebot,onDiary:(...args)=>{memories++;return onDiary?onDiary(...args):{ok:true,id:'synthetic-memory'};},composeDiary});
 return{qzone,create,hub,onebot,cfg,file,folder,modelOptions,state:()=>after?JSON.parse(fs.readFileSync(file,'utf8')):structuredClone(state),counts:()=>({sends,memories})};
}

test('reviewed old native tick reproduces history loss after a successful diary publication',active,async()=>{
 const f=qzoneFixture();await f.qzone.tick();
 assert.equal(f.counts().sends,1);assert.equal(f.state().history.length,0);
 assert.equal(f.state().plan.done.length,1);assert.deepEqual(f.state().untouched,{synthetic:'keep'});
 writeTestResult({synthetic:true,phase:'old-native-repro',privateDataRead:false,baselineSha256:sha(original),reproduced:['successful publication history overwritten by old tick state','direct post omits history and memory','normal plain generator still permits tools']});
});
test('reviewed old direct publisher omits both local history and onDiary projection',active,async()=>{
 const f=qzoneFixture();assert.equal((await f.qzone.post('合成直接发布')).ok,true);
 assert.equal(f.counts().sends,1);assert.equal(f.counts().memories,0);assert.equal(f.state().history.length,0);
});
test('reviewed old plain draft generation permits publishing tools before its outer publisher',active,async()=>{
 const f=qzoneFixture();await f.qzone.writeDiary();
 assert.equal(f.modelOptions.length,1);assert.equal(f.modelOptions[0],undefined);
});

test('exact transforms are idempotent refuse drift and preserve complete inverse/forward reviewed baselines',active,()=>{
 const transforms=qzonePublicationTransforms();assert.equal(transforms.length,4);assert.equal(transforms[0].path,'src/features/qzone-publication.js');
 for(const row of QZONE_PUBLICATION_PATCH.files){const key=row.area+'/'+row.path,live=fs.readFileSync(path.join(row.area==='host'?HOST:'D:/DSH/plugins-data/aurabot/modules',row.path),'utf8'),before=baseline(live,key),after=patchNativeQzone(before,key,{version:QZONE_PUBLICATION_PATCH.version});
  assert.equal(sha(after),row.after);assert.equal(patchNativeQzone(after,key,{version:QZONE_PUBLICATION_PATCH.version}),after);assert.equal(baseline(after,key),before);
  assert.equal(reviewedNativeQzoneBaseline(after,key),before);assert.equal(reviewedNativeQzoneBaseline(before,key),before);assert.equal(reviewedNativeQzoneBaseline(after+'\n',key),after+'\n');
  assert.throws(()=>patchNativeQzone(before+'\n',key,{version:QZONE_PUBLICATION_PATCH.version}),/hash/);assert.throws(()=>patchNativeQzone(before,key,{version:'unknown'}),/version/);
 }
 assert.equal(sha(transforms[0].transform(null,{version:QZONE_PUBLICATION_PATCH.version})),QZONE_PUBLICATION_PATCH.helper.sha256);
 assert.throws(()=>transforms[0].transform('foreign helper',{version:QZONE_PUBLICATION_PATCH.version}),/Unrecognized/);
});

test('native successful diary tick retains latest history and direct publication uses the same receipt/memory writer',active,async()=>{
 const f=qzoneFixture(patched);await f.qzone.tick();assert.equal(f.state().history.length,1);assert.equal(f.state().plan.done.length,1);
 const r=await f.qzone.post('合成直接发布',{publicationKey:'synthetic-direct'});assert.equal(r.ok,true);assert.equal(r.deliveryStatus,'confirmed');
 assert.equal(f.state().history.length,2);assert.deepEqual(f.counts(),{sends:2,memories:2});assert.deepEqual(f.state().untouched,{synthetic:'keep'});
 assert.equal((await f.qzone.post('合成不同重播正文',{publicationKey:'synthetic-direct'})).tid,r.tid);assert.deepEqual(f.counts(),{sends:2,memories:2});
 assert.equal(f.modelOptions[0].noTools,true);assert.equal(f.state().publications[r.publicationKey].memory.state,'done');
});

test('a diary await cannot overwrite a concurrent direct post or a later plan day',active,async()=>{
 const gate=Promise.withResolvers(),entered=Promise.withResolvers(),f=qzoneFixture(patched,{model:()=>{entered.resolve();return gate.promise;}});
 const tick=f.qzone.tick();await entered.promise;await f.qzone.post('合成并发直接发布',{publicationKey:'concurrent'});
 const latest=f.state();latest.plan={day:'2099-01-01',times:[100],done:[],retry:{}};latest.untouched.during='keep';fs.writeFileSync(f.file,JSON.stringify(latest));
 gate.resolve('合成日记正文');await tick;
 assert.equal(f.state().history.length,2);assert.equal(f.state().plan.day,'2099-01-01');assert.deepEqual(f.state().plan.done,[]);assert.equal(f.state().untouched.during,'keep');
});

test('unknown image publication never falls back or replays after reload while a new independent intent can publish',active,async()=>{
 let fail=true;const f=qzoneFixture(patched,{send:()=>{if(fail)throw new onebotLib.OneBotError('send_qzone_msg',{message:'超时'},{uncertain:true});return{tid:'synthetic-independent'};}});
 const r=await f.qzone.post('合成图文',{publicationKey:'unknown-one',images:['synthetic.png']});assert.equal(r.deliveryStatus,'unknown');assert.deepEqual(f.counts(),{sends:1,memories:0});
 const journal=createQzonePublications({file:()=>f.file,getConfig:()=>f.cfg});let retried=0;
 assert.equal((await journal.publish('合成图文',{publicationKey:'unknown-one'},()=>{retried++;})).deliveryStatus,'unknown');assert.equal(retried,0);
 fail=false;assert.equal((await f.qzone.post('合成独立新意图',{publicationKey:'new-one'})).ok,true);assert.equal(f.counts().sends,2);assert.equal(f.state().history.length,2);
});

test('typed tid/id aliases retain compatibility while stopped/malformed/raw acknowledgements stay unknown',active,async()=>{
 const stopped=qzoneFixture(patched,{send:()=>{throw new onebotLib.OneBotError('send_qzone_msg',{message:'QQ 网关客户端已停止'});}});
 assert.equal((await stopped.qzone.post('合成停止边界',{images:['synthetic.png']})).deliveryStatus,'unknown');assert.equal(stopped.counts().sends,1);
 for(const response of [null,{},true,'unproven-raw',123,{tid:''},{tid:{nested:true}},{id:{nested:true}},{id:false},{id:''},{id:0},{id:NaN},{id:Infinity}]){
  const f=qzoneFixture(patched,{send:()=>response}),r=await f.qzone.post('合成回执边界');assert.equal(r.deliveryStatus,'unknown');assert.equal(f.counts().memories,0);
 }
 for(const response of [{tid:'synthetic-typed-tid'},{tid:123456},{id:'synthetic-legacy-id'},{id:123456}]){
  const f=qzoneFixture(patched,{send:()=>response}),r=await f.qzone.post('合成合法ID别名');assert.equal(r.deliveryStatus,'confirmed');assert.equal(r.tid,String(response.tid??response.id));assert.equal(f.counts().memories,1);
 }
});

test('a positive definite media refusal permits one text fallback with actual empty media and one memory projection',active,async()=>{
 const f=qzoneFixture(patched,{send:(_action,args,count)=>{if(count===1)throw new onebotLib.OneBotError('send_qzone_msg',{status:'failed',retcode:100,message:'图片格式错误'});assert.equal(args.images,undefined);return{tid:'synthetic-text-only'};}});
 const r=await f.qzone.post('合成媒体拒绝',{publicationKey:'media-fallback',images:['synthetic.png'],media:[{id:'synthetic-media'}]});
 assert.equal(r.ok,true);assert.equal(r.imageCount,0);assert.deepEqual(f.counts(),{sends:2,memories:1});assert.deepEqual(f.state().history[0].media,[]);assert.equal(f.state().publications[r.publicationKey].attempts.length,2);
});

test('confirmed publication with a failed memory projection only retries local projection',active,async()=>{
 let broken=true;const keys=[];const f=qzoneFixture(patched,{onDiary:(_text,meta)=>{keys.push(meta.publicationKey);if(broken)throw Error('synthetic memory temporarily unavailable');return{ok:true,id:'synthetic-keyed-memory'};}});
 const r=await f.qzone.post('合成投影待重试',{publicationKey:'projection'});assert.equal(r.ok,true);assert.equal(f.state().publications[r.publicationKey].memory.state,'pending');
 broken=false;f.cfg.enabled=false;await f.qzone.tick();assert.equal(f.counts().sends,1);assert.deepEqual(keys,[r.publicationKey,r.publicationKey]);assert.equal(f.state().publications[r.publicationKey].memory.state,'done');
});

test('preview and dry-run never create a confirmed memory; actual images retain original index provenance',active,async()=>{
 const f=qzoneFixture(patched,{fetchImage:async source=>{if(source==='missing')throw Error('synthetic missing image');return Buffer.from('synthetic');}}),before=fs.readFileSync(f.file,'utf8');
 assert.equal((await f.qzone.writeDiary({preview:true})).preview,true);assert.equal(fs.readFileSync(f.file,'utf8'),before);assert.deepEqual(f.counts(),{sends:0,memories:0});
 f.cfg.dryRun=true;assert.equal((await f.qzone.post('合成dryrun')).dryRun,true);assert.equal(f.counts().memories,0);
 f.cfg.dryRun=false;const r=await f.qzone.post('合成实际图片',{images:['missing','readable'],media:[{id:'missing'},{id:'actual'}]});assert.equal(r.ok,true);assert.deepEqual(f.state().history[0].media,[{id:'actual'}]);assert.equal(r.imageCount,1);
});

test('original malformed state and intent persistence failure prevent any remote submission',active,async()=>{
 const f=qzoneFixture(patched);fs.writeFileSync(f.file,'{synthetic-malformed');const before=fs.readFileSync(f.file);
 await assert.rejects(f.qzone.post('合成不应发送'),/无法读取/);assert.deepEqual(fs.readFileSync(f.file),before);assert.equal(f.counts().sends,0);
 const file=path.join(f.folder,'failed.json');writeQzoneState(file,initial());const original=fs.readFileSync(file);let sends=0;
 const p=createQzonePublications({file:()=>file,getConfig:()=>f.cfg,persist(){throw Error('synthetic write failure');}});
 assert.equal((await p.publish('合成写失败',{},()=>{sends++;})).deliveryStatus,'failed');assert.equal(sends,0);assert.deepEqual(fs.readFileSync(file),original);
});

test('post-submission result persistence failure remains unknown and cannot resend after reload',active,async()=>{
 const f=qzoneFixture(patched);let fail=true,sends=0;const journal=createQzonePublications({file:()=>f.file,getConfig:()=>f.cfg,persist(file,s){if(fail&&Object.values(s.publications||{}).some(x=>x.status==='confirmed'))throw Error('synthetic result write failure');writeQzoneState(file,s);}});
 const send=async({beforeSubmit})=>{beforeSubmit();sends++;return{ok:true,tid:'synthetic-real-receipt'};};
 assert.equal((await journal.publish('合成结果保存失败',{publicationKey:'persist-result'},send)).deliveryStatus,'unknown');fail=false;
 const reloaded=createQzonePublications({file:()=>f.file,getConfig:()=>f.cfg});assert.equal((await reloaded.publish('合成结果保存失败',{publicationKey:'persist-result'},send)).deliveryStatus,'unknown');assert.equal(sends,1);
});

test('persona change or module disposal before physical send does not submit the old draft',active,async()=>{
 for(const mode of ['identity','dispose']){
  const gate=Promise.withResolvers(),entered=Promise.withResolvers(),f=qzoneFixture(patched,{fetchImage:()=>{entered.resolve();return gate.promise;}});
  const pending=f.qzone.post('合成身份绑定',{images:['synthetic.png']});await entered.promise;
  if(mode==='identity')f.cfg.persona.current='synthetic-new-persona';else f.qzone.dispose();gate.resolve(Buffer.from('synthetic'));assert.equal((await pending).ok,false);assert.equal(f.counts().sends,0);
 }
 const gate=Promise.withResolvers(),entered=Promise.withResolvers(),f=qzoneFixture(patched,{model:()=>{entered.resolve();return gate.promise;}}),pending=f.qzone.writeDiary();await entered.promise;f.cfg.persona.current='synthetic-new-persona';gate.resolve('合成旧人格draft');assert.equal((await pending).ok,false);assert.equal(f.counts().sends,0);
});

test('same in-flight intent shares one physical attempt and legacy history is never truncated by new accounting',active,async()=>{
 const gate=Promise.withResolvers(),entered=Promise.withResolvers(),f=qzoneFixture(patched,{send:()=>{entered.resolve();return gate.promise;}});
 const initialState=f.state();initialState.history=Array.from({length:105},(_,i)=>({at:i,text:'合成旧历史-'+i,tid:'synthetic-old-'+i,ok:true}));fs.writeFileSync(f.file,JSON.stringify(initialState));
 const a=f.qzone.post('合成同意图',{publicationKey:'same-flight'});await entered.promise;const b=f.qzone.post('合成同意图',{publicationKey:'same-flight'});gate.resolve({tid:'synthetic-one'});
 assert.equal((await a).tid,(await b).tid);assert.equal(f.counts().sends,1);assert.equal(f.counts().memories,1);assert.equal(f.state().history.length,106);assert.deepEqual(f.state().history.slice(1),initialState.history);
});

test('unresolved auto occurrence is not regenerated or resent and a definite failure retains the original retry policy',active,async()=>{
 for(const mode of ['unknown','failed']){
  const f=qzoneFixture(patched,{once:false,send:()=>{throw new onebotLib.OneBotError('send_qzone_msg',mode==='unknown'?{message:'超时'}:{status:'failed',retcode:100,message:'明确拒绝'},{uncertain:mode==='unknown'});}});
  await f.qzone.tick();const after=f.state();assert.equal(f.counts().sends,1);
  if(mode==='unknown'){assert.equal(after.plan.done.length,1);await f.qzone.tick();assert.equal(f.counts().sends,1);assert.equal(f.modelOptions.length,1);}
  else{assert.equal(after.plan.done.length,0);const due=after.plan.times[0];assert.equal(after.plan.retry[due].count,1);after.plan.retry[due].at=1;fs.writeFileSync(f.file,JSON.stringify(after));await f.qzone.tick();assert.equal(f.counts().sends,2);assert.equal(f.state().plan.retry[due].count,2);}
 }
});

test('native qzone targets archive complete public old program and verify restoration before replacing only reviewed code',active,async()=>{
 const folder=fs.mkdtempSync(path.join(testRuntimeRoot(null),'qzone-updater-')),host=path.join(folder,'host'),data=path.join(folder,'data');
 for(const dir of ['release','host/src/chat','host/src/features','host/src/modules/diary','host/models','data/modules/memory'])fs.mkdirSync(path.join(folder,dir),{recursive:true});
 fs.writeFileSync(path.join(folder,'release/backup-policy.json'),JSON.stringify({repository:'example/project',include_private_data:false,verify_public_download:true,verify_disk_restoration:true}));
 fs.writeFileSync(path.join(host,'package.json'),JSON.stringify({name:'dsh-aurabot-qq',version:QZONE_PUBLICATION_PATCH.version}));fs.writeFileSync(path.join(host,'LICENSE'),'Synthetic license');fs.writeFileSync(path.join(host,'src/chat/hub.js'),'export const priorOwnerAndRuntimeFixes = true;\n');fs.writeFileSync(path.join(data,'modules/memory/index.mjs'),'export default {};\n');
 for(const row of QZONE_PUBLICATION_PATCH.files){const key=row.area+'/'+row.path,base=row.area==='host'?HOST:'D:/DSH/plugins-data/aurabot/modules',code=baseline(fs.readFileSync(path.join(base,row.path),'utf8'),key);fs.writeFileSync(path.join(row.area==='host'?host:path.join(data,'modules'),row.path),code);}
 fs.writeFileSync(path.join(data,'diary.json'),'synthetic private diary must remain untouched');fs.writeFileSync(path.join(host,'models/synthetic.private'),'synthetic private model excluded');
 const old=nativeChatSnapshot({host,data}),assets=[];let publicReads=0,hostChecks=0;
 const client={async release(){return{id:1,html_url:'https://example.test/code-recovery'};},async assets(){return assets;},async publish(r){return r;},async upload(_r,name,bytes){const a={id:assets.length+1,name,bytes:Buffer.from(bytes)};assets.push(a);return a;},async download(a,{publicOnly}={}){if(publicOnly)publicReads++;return a.bytes;}};
 const result=await updateNativeChat({root:folder,host,data,transforms:qzonePublicationTransforms(),apply:true,client,validateHost:async()=>{hostChecks++;}});
 assert.equal(result.changes.length,4);assert.equal(result.public_download_verified,true);assert.equal(result.code_restoration_verified,true);assert.ok(publicReads>0);assert.ok(hostChecks>0);
 assert.equal(result.archivedProgramFiles,old.entries.size);assert.equal(fs.readFileSync(path.join(host,'src/chat/hub.js'),'utf8'),'export const priorOwnerAndRuntimeFixes = true;\n');assert.equal(fs.readFileSync(path.join(data,'diary.json'),'utf8'),'synthetic private diary must remain untouched');
 assert.ok([...old.entries.keys()].every(key=>!key.includes('models')&&!key.includes('diary.json')));
 for(const row of QZONE_PUBLICATION_PATCH.files)assert.equal(sha(fs.readFileSync(path.join(row.area==='host'?host:path.join(data,'modules'),row.path))),row.after);
 assert.equal(sha(fs.readFileSync(path.join(host,'src/features/qzone-publication.js'))),QZONE_PUBLICATION_PATCH.helper.sha256);
 assert.equal((await updateNativeChat({root:folder,host,data,transforms:qzonePublicationTransforms(),client})).unchanged,true);
});

async function memoryFixture(t,{before=false}={}){
 const root=process.env.AURABOT_NATIVE_MEMORY_SOURCE||'D:/DSH/plugins-data/aurabot/modules/memory',key='modules/memory/memory.js',row=QZONE_PUBLICATION_PATCH.files.find(x=>x.area+'/'+x.path===key),old=baseline(fs.readFileSync(path.join(root,'memory.js'),'utf8'),key),code=before?old:patchNativeQzone(old,key,{version:QZONE_PUBLICATION_PATCH.version});
 assert.equal(sha(old),row.before);
 const folder=fs.mkdtempSync(path.join(testRuntimeRoot(null),'qzone-memory-'));fs.writeFileSync(path.join(folder,'package.json'),'{"type":"module"}');fs.writeFileSync(path.join(folder,'memory.js'),code);
 for(const name of ['memory-rules.js','memory-store.js','memory-vector.js'])fs.copyFileSync(path.join(root,name),path.join(folder,name));
 const cfg={ownerQQ:'100',ownerName:'synthetic-owner',botQQ:'999',persona:{current:'synthetic-persona'},group:{},memory:{enabled:true,profileOnlyAcquainted:false,shortTerm:true,followUp:false,vector:{enabled:false},assoc:{enabled:false},rerank:{enabled:false}}};let modelCalls=0;
 const lib={
  'core/store.js':{dataDir:(...p)=>path.join(folder,...p),readJson:(_f,fallback)=>typeof fallback==='function'?fallback():fallback,writeJson:()=>{}},
  'core/llm.js':{askModel:async()=>{modelCalls++;assert.fail('No model in native memory fixture');},lastEmptyInfo:()=>''},'core/text.js':{clipText:(text,n)=>String(text).slice(0,n)},'core/offpeak.js':{shouldDeferBackground:()=>true,isPeak:()=>true},
  'persona/personas.js':{selfName:()=> 'synthetic-self',selfNames:()=>['synthetic-self'],isSelfName:()=>false},'features/memory-vector-local.js':{createLocalVectorIndex:()=>null},'features/rerank.js':{createReranker:()=>({configured:()=>false,settings:()=>({})})},
 };
 const previous=globalThis.aurabot;globalThis.aurabot={lib:key=>{assert.ok(key in lib,key);return lib[key];}};t.after(()=>{globalThis.aurabot=previous;});
 const {createMemoryStore}=await import(pathToFileURL(path.join(folder,'memory.js')).href),{createMemoryStorage}=await import(pathToFileURL(path.join(folder,'memory-store.js')).href);
 const storage=createMemoryStorage({directory:()=>folder,log:{warn(){}}});storage.save({items:[{id:'synthetic-existing-fact',text:'合成原有长期资料',at:1,importance:.5,source:'tool',about:'100'}],gists:[],profiles:{},relations:[],styles:{},insights:{},chats:{},shortTerm:{'100':{text:'合成已有主人摘要',at:1,through:1}}});t.after(()=>storage.close());
 const native=createMemoryStore({getConfig:()=>cfg,hub:{chatLogDays:()=>[],chatLogOf:()=>[],speakersOf:()=>[],isFriend:()=>false},storage,log:{info(){},warn(){},debug(){}},fetchImpl:()=>assert.fail('No network')});
 const rows=()=>{const db=new DatabaseSync(path.join(folder,'memory.sqlite'),{readOnly:true});try{return Object.fromEntries(['items','gists','kv','meta'].map(t=>[t,db.prepare('SELECT * FROM '+t+' ORDER BY rowid').all()]));}finally{db.close();}};
 return{native,cfg,storage,rows,modelCalls:()=>modelCalls};
}

test('closed native memory factory stores keyed diary events once, respects removal, and leaves ordinary add/short context intact',active,async t=>{
 const f=await memoryFixture(t),key='a'.repeat(64),input={text:'合成同一篇日记',source:'diary',publicationKey:key,saidAt:100};
 const before=f.storage.load(),created=f.native.add(input),after=f.rows();assert.equal(created.ok,true);assert.ok(created.id);
 assert.equal(f.native.add({...input,saidAt:999}).id,created.id);assert.deepEqual(f.rows(),after,'same publication is a byte-for-byte no-op across every SQLite row');
 const other=f.native.add({...input,publicationKey:'b'.repeat(64)});assert.ok(other.id);assert.notEqual(other.id,created.id);
 const state=f.storage.load();assert.deepEqual(state.items.find(x=>x.id==='synthetic-existing-fact'),before.items[0]);assert.deepEqual(state.shortTerm,before.shortTerm);assert.deepEqual(state.profiles,before.profiles);
 f.native.remove(created.id);const removed=f.rows();assert.equal(f.native.add(input).publicationSkipped,true);assert.deepEqual(f.rows(),removed,'local retry must not resurrect a removed keyed memory');
 const normal=f.native.add({text:'合成普通资料',source:'tool'}),again=f.native.add({text:'合成普通资料',source:'tool'});assert.equal(again.updated,normal.id);assert.equal(f.modelCalls(),0);
});

test('old memory factory reproduces sameFact event merge and after publication/projection retries remain one actual SQLite event',active,async t=>{
 const old=await memoryFixture(t,{before:true}),a=old.native.add({text:'合成重复日记',source:'diary',publicationKey:'c'.repeat(64)}),b=old.native.add({text:'合成重复日记',source:'diary',publicationKey:'d'.repeat(64)});assert.equal(b.updated,a.id);
 const fixed=await memoryFixture(t),f=qzoneFixture(patched),journal=createQzonePublications({file:()=>f.file,getConfig:()=>f.cfg,onDiary:(text,meta)=>fixed.native.add({text,source:'diary',...meta})});let sends=0,breakCommit=true;
 const failing=createQzonePublications({file:()=>f.file,getConfig:()=>f.cfg,onDiary:(text,meta)=>fixed.native.add({text,source:'diary',...meta}),persist(file,state){if(breakCommit&&Object.values(state.publications||{}).some(x=>x.memory?.state==='done'))throw Error('synthetic projection acknowledgement lost');writeQzoneState(file,state);}});
 const result=await failing.publish('合成回调提交重试',{publicationKey:'projection-crash'},async({beforeSubmit})=>{beforeSubmit();sends++;return{ok:true,tid:'synthetic-confirmed'};});assert.equal(result.ok,true);const rows=fixed.rows();breakCommit=false;await journal.repairProjections();assert.deepEqual(fixed.rows(),rows);assert.equal(sends,1);assert.equal(fixed.storage.load().items.filter(x=>x.source==='diary').length,1);assert.equal(fixed.modelCalls(),0);
});

let installedSdk;
async function sdkFixture(t){
 const asar=process.env.DSH_ASAR||'D:/DeepSeek Harness/resources/app.asar';if(!fs.existsSync(asar)){t.skip('Installed SDK unavailable');return null;}
 if(!installedSdk){
  const scratch=fs.mkdtempSync(path.join(testRuntimeRoot(null),'qzone-sdk-')),runtime=extractRuntime(asar,scratch,['@deepseek-ai/dsh-agent','@deepseek-ai/dsh-tools']),entry=name=>path.join(runtime,'node_modules/@deepseek-ai',name,'lib/index.js'),pipeline=path.join(runtime,'node_modules/@deepseek-ai/dsh-tools/lib/pipeline.js');
  fs.appendFileSync(entry('dsh-agent'),'\nexport { turnBoundaryProjectionDefinition as qzoneTestTurnBoundary };\n');fs.appendFileSync(pipeline,'\nexport { executeToolBatch as qzoneTestExecuteToolBatch, ToolExecutionPipeline as qzoneTestPipeline };\n');
  installedSdk=Promise.all([import(pathToFileURL(entry('dsh-session')).href),import(pathToFileURL(entry('dsh-agent')).href),import(pathToFileURL(pipeline).href),import(pathToFileURL(entry('cordis')).href)]).then(([session,agent,tools,cordis])=>({Session:session.Session,projection:agent.qzoneTestTurnBoundary,execute:tools.qzoneTestExecuteToolBatch,Pipeline:tools.qzoneTestPipeline,Context:cordis.Context}));
 }
 return installedSdk;
}

test('actual SDK direct-call replay shares an unknown intent while a later callSeq remains independent without copying history',active,async t=>{
 const sdk=await sdkFixture(t);if(!sdk)return;
 const session=sdk.Session.create('synthetic-qzone-session'),ctx=new sdk.Context(),agent={session,ctx};let boundary=sdk.projection.init(),reads=0;t.after(()=>ctx.fiber.dispose());
 const append=session.append.bind(session);session.append=(...args)=>{const e=append(...args);boundary=sdk.projection.apply(boundary,e);return e;};
 const eventAt=session.eventAt.bind(session);session.eventAt=seq=>{reads++;return eventAt(seq);};session.snapshotEvents=()=>assert.fail('No full history copy in tool origin');
 const f=qzoneFixture(patched,{send:(_action,_args,count)=>{if(count===1)throw new onebotLib.OneBotError('send_qzone_msg',{message:'超时'},{uncertain:true});return{tid:'synthetic-second-independent'};}}),memory=await memoryFixture(t),created=[],disposers=[];
 const diaryKey='host/src/modules/diary/index.js',diaryBaseline=baseline(fs.readFileSync(path.join(HOST,'src/modules/diary/index.js'),'utf8'),diaryKey),diary=patchNativeQzone(diaryBaseline,diaryKey,{version:QZONE_PUBLICATION_PATCH.version});
 const nativeTools=fs.readFileSync(path.join(HOST,'src/tools/tools.js'),'utf8').replace(/export /g,''),{defineTool,str}=Function(nativeTools+';return {defineTool,str};')();
 const api={config:()=>f.cfg,core:{hub:f.hub,onebot:f.onebot,http:{}},lazy:()=>memory.native,dataDir:()=>f.file,onDispose:fn=>disposers.push(fn),every(){},route(){},rule(){},tool:fn=>created.push(fn),dsh:{get:()=>({turnBoundaryOf:s=>{assert.equal(s,session);return boundary;}})},log:{warn(){},info(){}}};
 const deps={createQzone:f.create,qzoneToolPublicationKey,resolveAudience:()=>({}),pickDiaryImage:()=>null,defineTool,str,mimeOf:()=>'',createDiaryMedia:()=>({dispose(){}}),createDiaryArchive:()=>({collect(){},dispose(){}})};
 const setup=Function(...Object.keys(deps),diary.replace(/^import .*\n/gm,'').replace('export default','return'))(...Object.values(deps));setup.setup(api);t.after(()=>disposers.forEach(fn=>fn()));
 const tool=created[0]({chat:{kind:'private'},level:'full',sessionId:session.id});let boundKeys=[];
 ctx.provide('tools',{ctx,checkGuards:()=>undefined});
 const executable={...tool,execute:async(args,exec)=>{boundKeys.push(qzoneToolPublicationKey({sessionId:session.id,exec,turnBoundaryOf:()=>boundary}));const first=await tool.execute(args,exec),replay=await tool.execute(args,exec);assert.equal(first.publicationKey,replay.publicationKey);assert.equal(first.deliveryStatus,replay.deliveryStatus);return first;}};
 const pipeline=new sdk.Pipeline(ctx,{get:()=>executable});
 const run=async(turn,step)=>{session.append('turn/start',{turn});session.append('step/start',{turn,step});return sdk.execute({calls:[{type:'tool-call',id:'reused-call-id',name:'qq_send_qzone',arguments:'{"content":"合成SDK实际工具"}'}],agent,log:{turn,step},signal:new AbortController().signal},pipeline,()=>1);};
 await run(1,1);assert.equal(f.counts().sends,1);assert.equal(memory.storage.load().items.filter(x=>x.source==='diary').length,0);assert.match(boundKeys[0],/^tool:synthetic-qzone-session:\d+$/);
 session.append('step/end',{turn:1,step:1,reason:{kind:'completed'}});session.append('turn/end',{turn:1,reason:{kind:'completed'}});await run(2,1);
 assert.equal(f.counts().sends,2);assert.notEqual(boundKeys[0],boundKeys[1]);assert.ok(reads<30,'Only current step plus two indexed boundary reads');
 assert.equal(memory.storage.load().items.filter(x=>x.source==='diary').length,1);assert.equal(memory.modelCalls(),0);assert.deepEqual(f.state().history.map(x=>x.deliveryStatus),['confirmed','unknown']);
 assert.equal(qzoneToolPublicationKey({sessionId:'foreign-session',exec:{agent,callId:'reused-call-id',name:'qq_send_qzone'},turnBoundaryOf:()=>boundary}),null);
 assert.equal(qzoneToolPublicationKey({sessionId:session.id,exec:{agent,parent:{},callId:'reused-call-id',name:'qq_send_qzone'},turnBoundaryOf:()=>boundary}),null);
});
