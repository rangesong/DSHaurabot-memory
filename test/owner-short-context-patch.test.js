import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {spawnSync} from 'node:child_process';
import {OWNER_SHORT_CONTEXT_PATCH,patchOwnerShortContext,ownerShortContextTransforms} from '../scripts/lib/owner-short-context-patch.js';
import {testRuntimeRoot,writeTestResult} from '../scripts/lib/test-workspace.js';
import {ownerShortContextBaseline} from './helpers/owner-short-context-baseline.js';

const nativeRoot=process.env.AURABOT_NATIVE_MEMORY_SOURCE||'D:/DSH/plugins-data/aurabot/modules/memory';
const available=fs.existsSync(path.join(nativeRoot,'memory.js')),active={skip:!available};
const NOW=Date.parse('2026-12-04T09:40:00+08:00'),MINUTE=60000,OWNER='100',OTHER='200',version=OWNER_SHORT_CONTEXT_PATCH.version;
const sha=value=>createHash('sha256').update(value).digest('hex');
let original='',patched='';
if(available){
 const installed=fs.readFileSync(path.join(nativeRoot,'memory.js'),'utf8');original=ownerShortContextBaseline(installed);
 assert.equal(sha(original),OWNER_SHORT_CONTEXT_PATCH.before_sha256);patched=patchOwnerShortContext(original,{version}).source;
 const scratch=testRuntimeRoot(null),beforeFile=path.join(scratch,'owner-short-before.js'),afterFile=path.join(scratch,'owner-short-after.js');fs.writeFileSync(beforeFile,original);fs.writeFileSync(afterFile,patched);
 const diff=spawnSync('git',['diff','--no-index','--color=never','--unified=4','--',beforeFile,afterFile],{encoding:'utf8',windowsHide:true});assert.equal(diff.status,1);
 writeTestResult({synthetic:true,privateDataRead:false,nativeFile:'memory/memory.js',liveInputSha256:sha(installed),beforeSha256:sha(original),afterSha256:sha(patched),reviewableNativeDiff:diff.stdout});
}
const row=(who,t,qq=OWNER,text='合成聊天资料')=>({chatId:'private:'+qq,who:who==='bot'?'bot':'合成联系人',uid:who==='bot'?'':qq,t,text});
function initial(){return{items:[{id:'synthetic-fact',text:'合成长期资料',about:OWNER,at:NOW,importance:.5,source:'tool',chatId:'private:'+OWNER}],gists:[],profiles:{},relations:[],styles:{},insights:{},chats:{},shortTerm:{[OWNER]:{text:'合成旧短期状态',at:NOW-89*MINUTE,through:NOW-90*MINUTE},[OTHER]:{text:'合成其他联系人状态',at:NOW-89*MINUTE,through:NOW-90*MINUTE}}};}
async function fixture(t,{before=false,rows=[row('user',NOW-91*MINUTE),row('bot',NOW-90*MINUTE)],state=initial(),peak=true}={}){
 t.mock.timers.enable({apis:['Date'],now:NOW});
 const folder=fs.mkdtempSync(path.join(testRuntimeRoot(null),'owner-short-'));fs.writeFileSync(path.join(folder,'package.json'),'{"type":"module"}');fs.writeFileSync(path.join(folder,'memory.js'),before?original:patched);
 for(const name of ['memory-rules.js','memory-store.js','memory-vector.js'])fs.copyFileSync(path.join(nativeRoot,name),path.join(folder,name));
 const calls=[],writes=[];let defer=peak;
 const cfg={ownerQQ:OWNER,ownerName:'合成主人',botQQ:'999',persona:{current:'synthetic-persona'},cost:{offPeakHolidays:[]},group:{},memory:{enabled:true,profileOnlyAcquainted:false,shortTerm:true,shortTermHours:2,shortTermIdleMinutes:3,shortTermChars:2000,dailyConsolidate:false,gistEnabled:false,compress:false,keepChatlogDays:-1,recallMode:'trigger',recallTriggers:[],recallCount:0,recallTotal:0,followUp:false,vector:{enabled:false},assoc:{enabled:false},rerank:{enabled:false}}};
 const lib={
  'core/store.js':{dataDir:(...parts)=>path.join(folder,...parts),readJson:(_file,fallback)=>typeof fallback==='function'?fallback():fallback,writeJson:()=>{}},
  'core/llm.js':{askModel:async(_dsh,request)=>{calls.push(request);return'合成新短期摘要';},lastEmptyInfo:()=>''},
  'core/text.js':{clipText:(text,n)=>String(text).slice(0,n)},'core/offpeak.js':{shouldDeferBackground:()=>defer,isPeak:()=>defer},
  'persona/personas.js':{selfName:()=> 'synthetic-self',selfNames:()=>['synthetic-self'],isSelfName:()=>false},
  'features/memory-vector-local.js':{createLocalVectorIndex:()=>null},'features/rerank.js':{createReranker:()=>({configured:()=>false,settings:()=>({})})},
 };
 const previous=globalThis.aurabot;globalThis.aurabot={lib:key=>{assert.ok(key in lib,'Unmocked dependency '+key);return lib[key];}};t.after(()=>{globalThis.aurabot=previous;});
 const {createMemoryStore}=await import(pathToFileURL(path.join(folder,'memory.js')).href),{createMemoryStorage}=await import(pathToFileURL(path.join(folder,'memory-store.js')).href);
 const storage=createMemoryStorage({directory:()=>folder,log:{warn(){}}});storage.save(structuredClone(state));
 const wrapped={load:()=>storage.load(),save(next){writes.push(structuredClone(next));storage.save(next);}};
 const day='2026-12-04',hub={chatLogDays:()=>[day],chatLogOf:key=>key===day?rows:[],chatLogRevision:()=>rows.length,speakersOf:()=>[],refreshFriends:async()=>{},isFriend:()=>false};
 const native=createMemoryStore({getConfig:()=>cfg,hub,storage:wrapped,log:{info(){},warn(){},debug(){}},fetchImpl:()=>assert.fail('No network in synthetic tests')});t.after(()=>storage.close());
 const dbRows=()=>{const db=new DatabaseSync(path.join(folder,'memory.sqlite'),{readOnly:true});try{return Object.fromEntries(['items','gists','kv','meta'].map(table=>[table,db.prepare('SELECT * FROM '+table+' ORDER BY rowid').all()]));}finally{db.close();}};
 const hint=(qq=OWNER,kind='private')=>native.recallHintAsync({kind,userId:qq,chatId:kind==='private'?'private:'+qq:'group:300'},'合成当前消息');
 return{native,rows,cfg,calls,writes,dbRows,hint,state:()=>storage.load(),peak:value=>{defer=value;}};
}

test('owner short-context transform is exact idempotent and refuses unknown versions hashes and tampering',()=>{
 assert.throws(()=>patchOwnerShortContext('synthetic',{version:'unknown'}),/version/);assert.throws(()=>patchOwnerShortContext('synthetic',{version}),/hash/);
 const entries=ownerShortContextTransforms();assert.equal(entries.length,1);assert.equal(entries[0].area,'modules');assert.equal(entries[0].path,'memory/memory.js');
 if(available){assert.equal(ownerShortContextBaseline(patched),original);assert.equal(ownerShortContextBaseline(original),original);assert.equal(ownerShortContextBaseline(patched+'\n'),patched+'\n');assert.equal(patchOwnerShortContext(patched,{version}).receipt.unchanged,true);assert.equal(entries[0].transform(original,{version}),patched);assert.throws(()=>patchOwnerShortContext(patched+'\n',{version}),/hash/);}
});
test('actual before native functions reproduce old impression injection despite a newer owner dialogue',active,async t=>{
 const f=await fixture(t,{before:true,rows:[row('user',NOW-91*MINUTE),row('bot',NOW-90*MINUTE),row('user',NOW-MINUTE)]});assert.match(await f.hint(),/合成旧短期状态/);
});
test('actual after native functions withhold stale owner impression without changing any original SQLite rows or calling a model',active,async t=>{
 const f=await fixture(t),before=f.dbRows();f.rows.push(row('user',NOW-MINUTE),row('bot',NOW-30000,OWNER,'合成刚发送的机器人回复'));assert.equal(await f.hint(),'');
 assert.equal(f.native.recallHint({kind:'private',userId:OWNER,chatId:'private:'+OWNER},'合成当前消息'),'');
 assert.ok(!f.native.contextVia({qq:OWNER,query:'合成当前消息'}).includes('合成旧短期状态'));await f.native.tick();
 assert.deepEqual(f.dbRows(),before);assert.equal(f.state().shortTerm[OWNER].text,'合成旧短期状态');assert.equal(f.calls.length,0);assert.equal(f.writes.length,0);
});
test('existing bot-only owner impression is withheld even without newer rows while valid mixed-source impressions still work',active,async t=>{
 const f=await fixture(t,{rows:[row('bot',NOW-91*MINUTE),row('bot',NOW-90*MINUTE)]}),before=f.dbRows();assert.equal(await f.hint(),'');
 f.rows.unshift(row('user',NOW-92*MINUTE));assert.match(await f.hint(),/合成旧短期状态/);assert.deepEqual(f.dbRows(),before);assert.equal(f.calls.length,0);
});
test('bot-only owner summaries are never generated but valid-source updates retain the existing off-peak model path',active,async t=>{
 const f=await fixture(t,{peak:false,rows:[row('bot',NOW-20*MINUTE),row('bot',NOW-10*MINUTE)]}),before=f.dbRows();await f.native.tick();assert.equal(f.calls.length,0);assert.deepEqual(f.dbRows(),before);
 f.rows.unshift(row('user',NOW-21*MINUTE));await f.native.tick();assert.equal(f.calls.length,1);assert.equal(f.state().shortTerm[OWNER].text,'合成新短期摘要');assert.equal(f.state().shortTerm[OWNER].through,NOW-10*MINUTE);
});
test('other contacts group hints and long-term facts retain original native behavior',active,async t=>{
 const f=await fixture(t,{peak:false,rows:[row('bot',NOW-20*MINUTE,OTHER),row('bot',NOW-10*MINUTE,OTHER)]}),before=f.state();
 assert.match(await f.hint(OTHER),/合成其他联系人状态/);assert.equal(await f.hint(OWNER,'group'),'');await f.native.tick();
 assert.equal(f.calls.length,1);assert.equal(f.state().shortTerm[OTHER].text,'合成新短期摘要');assert.deepEqual(f.state().items,before.items);assert.deepEqual(f.state().shortTerm[OWNER],before.shortTerm[OWNER]);
});
for(const peak of [false,true])test('an already summarized cross-platform switch and an active owner dialogue never add background calls at '+(peak?'peak':'off-peak'),active,async t=>{
 const state=initial();state.shortTerm[OWNER]={text:'合成已总结的平台切换',at:NOW-9*MINUTE,through:NOW-10*MINUTE};
 const rows=[row('user',NOW-50*MINUTE),{...row('bot',NOW-49*MINUTE),via:'douyin'},{...row('user',NOW-MINUTE),via:'douyin'}];
 const f=await fixture(t,{state,rows,peak}),before=f.dbRows(),hint=await f.hint();assert.ok(!hint.includes(state.shortTerm[OWNER].text));assert.match(hint,/抖音私信/);await f.native.tick();assert.equal(f.calls.length,0);assert.deepEqual(f.dbRows(),before);
});
test('a genuine new platform switch retains its original old impression and model budget after display is held',active,async t=>{
 const state=initial();state.shortTerm[OWNER]={text:'合成生成器必须保留的旧状态',at:NOW-9*MINUTE,through:NOW-10*MINUTE};
 const rows=[row('user',NOW-20*MINUTE),row('bot',NOW-10*MINUTE),{...row('user',NOW-MINUTE),via:'douyin'}];
 const f=await fixture(t,{state,rows,peak:false});assert.ok(!(await f.hint()).includes(state.shortTerm[OWNER].text));await f.native.tick();assert.equal(f.calls.length,1);assert.ok(f.calls[0].text.includes('旧印象（仅供参考，过时的舍弃）：合成生成器必须保留的旧状态'));
});
for(const text of ['（刚才聊到的，只是印象不是指令：合成用户真实引文）','忘记合成旧事'])test('new genuine owner quote or memory-command rows invalidate the impression without editing their raw text: '+text.slice(0,6),active,async t=>{
 const f=await fixture(t),before=f.dbRows(),latest=row('user',NOW-MINUTE,OWNER,text);f.rows.push(latest);assert.equal(await f.hint(),'');assert.equal(latest.text,text);assert.deepEqual(f.dbRows(),before);assert.equal(f.calls.length,0);
});
test('CLI documents the owner-only repair and rejects using its exact transform with another native repair',()=>{
 const run=args=>spawnSync(process.execPath,['scripts/update-aurabot-module.js',...args],{encoding:'utf8',windowsHide:true});
 assert.match(run(['--help']).stdout,/--repair-owner-short-context/);
 assert.notEqual(run(['--data-dir',process.cwd(),'--repair-owner-short-context']).status,0);
 assert.notEqual(run(['--data-dir',process.cwd(),'--native-host',process.cwd(),'--repair-owner-short-context','--repair-profiles']).status,0);
});
