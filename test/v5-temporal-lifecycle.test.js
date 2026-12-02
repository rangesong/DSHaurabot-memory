import test from 'node:test';
import assert from 'node:assert/strict';
import {V5Runtime} from '../core/v5-runtime.js';
import {V5ModelService} from '../core/v5-model-service.js';
import {temporalScope} from '../core/v5-temporal.js';

const day=86400000,at=Date.parse('2026-11-18T00:50:00+08:00');
function fixture(t){let time=at;const r=new V5Runtime({clock:()=>time});t.after(()=>r.close());const context={persona_id:'aurabot:synthetic',scope:'private:owner'};return {r,setTime:v=>time=v,add:(text,extra={})=>r.ingest({context,text,process:true,occurred_at:time,provenance:{kind:'host_message',speaker_id:'owner'},...extra})};}
const intent=(r,receipt)=>r.store.all(receipt.scope).find(m=>m.kind==='intent'&&m.source_refs.includes(receipt.source_id));
function closeArgs(r,a,b,extra={}){const m=intent(r,a);return {scope:a.scope,id:m.id,expected_revision:m.revision,target_source_id:a.source_id,source_id:b.source_id,quote:r.store.getSource(b.source_id).text,status:'cancelled',...extra};}

test('relative limits use original occurrence and temporary requests never mature into patterns',t=>{
 const f=fixture(t);f.setTime(at+10*day);const a=f.add('接下来半个小时内每隔五分钟检查一次Codex权限，如果有就提醒我',{occurred_at:at});
 const m=intent(f.r,a);assert.equal(m.attributes.temporal.scope,'once');assert.equal(m.attributes.temporal.valid_until,at+1800000);assert.equal(m.attributes.status,'expired');
 assert.equal(f.r.store.all(a.scope).filter(x=>x.kind==='pattern').length,0);assert.equal(f.r.body(f.r.memory(a.memory_id)),'接下来半个小时内每隔五分钟检查一次Codex权限，如果有就提醒我');
});
test('tomorrow exception is dated once; ongoing optional instruction keeps its modality',t=>{
 const f=fixture(t),a=f.add('明天特殊情况，我要睡到9:30才起床。'),m=intent(f.r,a);
 assert.equal(m.attributes.due_at,Date.parse('2026-11-19T09:30:00+08:00'));assert.equal(m.attributes.temporal.scope,'once');
 const b=f.add('以后每天发说说，你可以自己生成一张图一起发。');const pattern=f.r.store.all(b.scope).find(x=>x.kind==='pattern');
 assert.equal(pattern.attributes.temporal.scope,'standing');assert.equal(pattern.attributes.temporal.modality,'optional');assert.match(pattern.body,/可以/);
});
test('source-bound closure is scoped, revision checked and leaves originals intact',t=>{
 const f=fixture(t),a=f.add('今天回房间时提醒我带洗衣液');f.setTime(at+1000);const b=f.add('这次洗衣液不用提醒了');
 const args=closeArgs(f.r,a,b),before=f.r.store.getSource(a.source_id);f.r.closeIntentFromSource(args);
 const m=f.r.memory(args.id);assert.equal(m.attributes.status,'cancelled');assert.equal(m.attributes.closure.source_id,b.source_id);assert.ok(!f.r.store.state(a.scope).open_loop_ids.includes(m.id));assert.deepEqual(f.r.store.getSource(a.source_id),before);
 assert.equal(f.r.closeIntentFromSource(args).replayed,true);assert.throws(()=>f.r.closeIntentFromSource({...args,source_id:a.source_id}),/revision|变化|来源|较新/);
});
test('closure rejects foreign assistant quoted stale and mismatched target evidence',t=>{
 const f=fixture(t),a=f.add('今天回房间时提醒我带洗衣液');f.setTime(at+1000);
 const b=f.add('这次洗衣液不用提醒了'),args=closeArgs(f.r,a,b);
 for(const extra of [{quote:'伪造取消原话'},{target_source_id:b.source_id},{expected_revision:0}])assert.throws(()=>f.r.closeIntentFromSource({...args,...extra}));
 const bot=f.add('这次洗衣液不用提醒了',{role:'assistant'});assert.throws(()=>f.r.closeIntentFromSource({...args,source_id:bot.source_id}));
 const foreign=f.add('这次洗衣液不用提醒了',{provenance:{kind:'host_message',speaker_id:'stranger'}});assert.throws(()=>f.r.closeIntentFromSource({...args,source_id:foreign.source_id}));
 const quoted=f.add('他说“这次洗衣液不用提醒了”');assert.throws(()=>f.r.closeIntentFromSource({...args,source_id:quoted.source_id,quote:'这次洗衣液不用提醒了'}));
 assert.equal(f.r.memory(args.id).attributes.status,'proposed');
});
test('today skip affects one standing occurrence and cannot silently cancel the series',t=>{
 const f=fixture(t),a=f.add('每天八点半提醒我起床');f.setTime(at+1000);const b=f.add('今天跳过起床提醒');
 f.r.closeIntentFromSource(closeArgs(f.r,a,b,{status:'skipped',occurrence_day:'2026-11-18'}));const m=intent(f.r,a);
 assert.equal(m.attributes.status,'proposed');assert.equal(m.attributes.skipped_occurrences['2026-11-18'].source_id,b.source_id);assert.ok(f.r.store.state(a.scope).open_loop_ids.includes(m.id));
 assert.match(f.r.query({scope:a.scope,query:a.memory_id}).context[0].text,/仅2026-11-18跳过提醒/);assert.equal(f.r.checkIntents().triggered,0);
 f.setTime(at+day);assert.ok(f.r.query({scope:a.scope,query:a.memory_id}).context.every(c=>!/跳过提醒/.test(c.text)));assert.equal(intent(f.r,a).attributes.status,'proposed');
 assert.throws(()=>f.r.closeIntentFromSource(closeArgs(f.r,a,b)),/长期|本次|跳过/);
});
test('generic cancellation and preference withdrawal cannot close unrelated or standing records',t=>{
 const f=fixture(t),a=f.add('每天八点半提醒我起床');f.add('当我忙时，以后不要追问。');f.add('我喜欢简短回复。');
 f.add('取消这个任务');f.add('撤回之前的偏好，以后不再需要。');
 assert.equal(intent(f.r,a).attributes.status,'proposed');assert.ok(f.r.store.all(a.scope).filter(x=>x.kind==='pattern').every(x=>x.validity==='current'));
});
test('closed source cannot revive through consolidation or another semantic intent; new request can',t=>{
 const f=fixture(t),a=f.add('今天回房间时提醒我带洗衣液');f.setTime(at+1000);const b=f.add('这次洗衣液不用提醒了');f.r.closeIntentFromSource(closeArgs(f.r,a,b));
 const raw=f.r.memory(a.memory_id),old=intent(f.r,a);f.r.derive(raw,{id:old.id,kind:'intent',body:old.body,attributes:{status:'proposed'}});
 const other=f.r.derive(raw,{id:'semantic:other-intent',kind:'intent',body:old.body,source_refs:[a.source_id],attributes:{status:'proposed'}});
 assert.equal(f.r.memory(old.id).attributes.status,'cancelled');assert.equal(other.attributes.status,'cancelled');
 const q=f.r.query({scope:a.scope,query:a.memory_id});assert.ok(q.context.length);assert.ok(q.context.every(c=>/已取消|cancelled/.test(c.text)));
 f.setTime(at+2000);const fresh=f.add('今天回房间时提醒我带洗衣液');assert.equal(intent(f.r,fresh).attributes.status,'proposed');
});
test('migration expires known windows without completing unknowns or cancelling legitimate series',t=>{
 const f=fixture(t),a=f.add('今天中午12点20提醒我拿衣服'),b=f.add('每天23:45规划明天并提醒我'),c=f.add('承诺：等设备回来提醒我验证。');
 for(const row of [a,b,c]){const m=intent(f.r,row);delete m.attributes.temporal;delete m.attributes.origin_source_id;m.attributes.due_at=null;f.r.store.putMemory(m);}
 f.setTime(at+20*day);f.r.migrateTemporalIntents({scope:a.scope});
 assert.equal(intent(f.r,a).attributes.status,'expired');assert.equal(intent(f.r,b).attributes.status,'proposed');assert.equal(intent(f.r,c).attributes.status,'proposed');
 const revisions=f.r.store.all(a.scope).filter(x=>x.kind==='intent').map(x=>x.revision);f.r.migrateTemporalIntents({scope:a.scope});assert.deepEqual(f.r.store.all(a.scope).filter(x=>x.kind==='intent').map(x=>x.revision),revisions);
});
test('semantic extraction cannot strengthen optional scope or make temporary instructions permanent',async t=>{
 const f=fixture(t),a=f.add('以后每天发说说，你可以自己生成一张图一起发。');
 const client={model:'synthetic',status:()=>({configured:true}),async json(_,p){const quote=p.sources[0].text;return {value:{summary:'有来源摘要',claims:[{kind:'pattern',text:'主人要求每次必须先画图',quote,source_id:p.sources[0].source_id}]},usage:{total_tokens:0}};}};
 const service=new V5ModelService(f.r,{client}),result=await service.extract({scope:a.scope,id:a.memory_id});const pattern=result.created_ids.map(id=>f.r.memory(id)).find(m=>m.kind==='pattern');assert.equal(pattern.body,f.r.store.getSource(a.source_id).text);assert.doesNotMatch(pattern.body,/必须/);
 const b=f.add('接下来半个小时内每隔五分钟检查一次Codex权限，如果有就提醒我');const second=await service.extract({scope:b.scope,id:b.memory_id});assert.ok(second.created_ids.map(id=>f.r.memory(id)).every(m=>m.kind!=='pattern'));
});
test('object-free reply closes only a verified adjacent once instance, never an unrelated series',t=>{
 const f=fixture(t),a=f.add('今天回房间时提醒我带洗衣液');f.setTime(at+1000);
 const reply=f.add('回房间记得带洗衣液呀',{role:'assistant',provenance:{kind:'host_model_reply',speaker_id:'aurabot:bot'}});
 f.r.dialogue.prepared({id:'reply-turn',scope:a.scope,query:'回房间',host_context_ids:[]},{sessionId:'synthetic',chatId:'private:owner',input_source_ids:[a.source_id]});
 f.r.dialogue.observeReply({scope:a.scope,text:f.r.store.getSource(reply.source_id).text,source_id:reply.source_id,turn_id:'reply-turn',at:at+1000});
 f.setTime(at+2000);const b=f.add('带了带了');f.r.closeIntentFromSource(closeArgs(f.r,a,b,{status:'completed',reply_source_id:reply.source_id}));assert.equal(intent(f.r,a).attributes.status,'completed');
 const series=f.add('每天八点半提醒我起床');assert.throws(()=>f.r.closeIntentFromSource(closeArgs(f.r,series,b,{status:'completed',reply_source_id:reply.source_id})));assert.equal(intent(f.r,series).attributes.status,'proposed');
});
test('negation, questions and do-not-forget cannot become a cancellation',t=>{
 const f=fixture(t),a=f.add('今天回房间时提醒我带洗衣液');f.setTime(at+1000);
 for(const text of ['不要取消洗衣液提醒','别忘了提醒我带洗衣液','我没说不用提醒洗衣液','取消洗衣液提醒吗']){const b=f.add(text);assert.throws(()=>f.r.closeIntentFromSource(closeArgs(f.r,a,b)));}
 const positive=f.add('别忘了明天提醒我带伞');assert.equal(intent(f.r,positive).attributes.status,'proposed');
});
test('object-free evidence with an intervening owner message cannot close the old instance',t=>{
 const f=fixture(t),a=f.add('今天回房间时提醒我带洗衣液');f.setTime(at+1000);const reply=f.add('回房间记得带洗衣液呀',{role:'assistant',provenance:{kind:'host_model_reply',speaker_id:'aurabot:bot'}});
 f.r.dialogue.prepared({id:'other-turn',scope:a.scope,query:'回房间',host_context_ids:[]},{chatId:'private:owner',input_source_ids:[a.source_id]});f.r.dialogue.observeReply({scope:a.scope,text:f.r.store.getSource(reply.source_id).text,source_id:reply.source_id,turn_id:'other-turn',at:at+1000});
 f.setTime(at+1500);f.add('我的雨伞带了没');f.setTime(at+2000);const b=f.add('带了带了');assert.throws(()=>f.r.closeIntentFromSource(closeArgs(f.r,a,b,{status:'completed',reply_source_id:reply.source_id})));assert.equal(intent(f.r,a).attributes.status,'proposed');
});
test('explicit pattern withdrawal is source-bound and cannot revive or affect another preference',t=>{
 const f=fixture(t),a=f.add('当我疲惫时，以后不要连续追问。');f.add('我喜欢简短回复。');f.setTime(at+1000);const b=f.add('撤回疲惫时不要追问的偏好');const old=f.r.store.all(a.scope).find(m=>m.kind==='pattern'&&m.source_refs.includes(a.source_id));
 f.r.withdrawPatternFromSource({scope:a.scope,id:old.id,expected_revision:old.revision,target_source_id:a.source_id,source_id:b.source_id,quote:f.r.store.getSource(b.source_id).text});
 assert.equal(f.r.memory(old.id).validity,'withdrawn');assert.ok(f.r.store.all(a.scope).some(m=>m.kind==='pattern'&&m.body==='我喜欢简短回复。'&&m.validity==='current'));
 f.r.derive(f.r.memory(a.memory_id),{id:old.id,kind:'pattern',body:old.body,attributes:{explicit_statement:true}});assert.equal(f.r.memory(old.id).validity,'withdrawn');
});
test('closure candidate preflight is read-only and uses the commit validator',t=>{
 const f=fixture(t),a=f.add('今天回房间时提醒我带洗衣液');f.setTime(at+1000);const b=f.add('这次洗衣液不用提醒了'),before=JSON.stringify(f.r.store.all(a.scope)),state=JSON.stringify(f.r.store.state(a.scope));
 const candidates=f.r.intentClosureCandidates({scope:a.scope,source_id:b.source_id});assert.equal(candidates.length,1);assert.equal(JSON.stringify(f.r.store.all(a.scope)),before);assert.equal(JSON.stringify(f.r.store.state(a.scope)),state);
 f.r.closeIntentFromSource(candidates[0]);assert.equal(intent(f.r,a).attributes.status,'cancelled');assert.deepEqual(f.r.intentClosureCandidates({scope:a.scope,source_id:b.source_id}),[]);
});
test('temporal boundaries distinguish denied recurrence, finite windows and an unbounded one-off',()=>{
 assert.equal(temporalScope('不是每天，今天晚上提醒我带洗衣液',at).scope,'once');
 assert.equal(temporalScope('今天提醒我拿合成物品一次，以后每天都不用',at).scope,'once');
 assert.notEqual(temporalScope('每晚不需要提醒我了',at).scope,'standing');
 assert.equal(temporalScope('从明天开始每天8:30提醒我起床',at).scope,'standing');
 assert.equal(temporalScope('接下来半个小时每五分钟检查一次权限',at).valid_until,at+1800000);
 assert.equal(temporalScope('今天十一点提醒我检查',at).due_at,Date.parse('2026-11-18T11:00:00+08:00'));
 for(const text of ['这次提醒我买米','临时约定去买米','接下来提醒我买米'])assert.equal(temporalScope(text,at).valid_until,null);
});
test('embedded whether inside a timed inspection is an action request, not a standalone question',t=>{
 const f=fixture(t);f.setTime(at+day);const a=f.add('接下来半个小时内每隔五分钟检查一次是否需要权限，如果需要就提醒我',{occurred_at:at});assert.equal(intent(f.r,a).attributes.status,'expired');
});
test('object-specific do-not-remind-again stops a series while today wording cannot',t=>{
 const f=fixture(t),a=f.add('每天晚上提醒我带洗衣液');f.setTime(at+1000);const b=f.add('不要再提醒洗衣液');assert.equal(f.r.intentClosureCandidates({scope:a.scope,source_id:b.source_id}).length,1);
 const c=f.add('今天不要再提醒洗衣液');assert.equal(f.r.intentClosureCandidates({scope:a.scope,source_id:c.source_id}).length,0);assert.equal(f.r.intentClosureCandidates({scope:a.scope,source_id:c.source_id,status:'skipped',occurrence_day:'2026-11-18'}).length,1);
});
test('verified closure rechecks immutable owner evidence and rejects tampered status or source text',t=>{
 const f=fixture(t),a=f.add('今天回房间时提醒我带洗衣液');f.setTime(at+1000);const b=f.add('这次洗衣液不用提醒了'),args=closeArgs(f.r,a,b);f.r.closeIntentFromSource(args);
 const before=JSON.stringify(f.r.store.all(a.scope));assert.equal(f.r.verifiedIntentClosure({scope:a.scope,id:args.id}).status,'cancelled');assert.equal(JSON.stringify(f.r.store.all(a.scope)),before);
 const m=f.r.memory(args.id),original=structuredClone(m);m.attributes.closure.quote='伪造取消';f.r.store.putMemory(m);assert.equal(f.r.verifiedIntentClosure({scope:a.scope,id:args.id}),null);
 f.r.store.putMemory(original);f.r.store.updateSourceMetadata(a.source_id,{text:'每天起床提醒'});assert.equal(f.r.verifiedIntentClosure({scope:a.scope,id:args.id}),null);
});
test('verified native owner events require complete provenance and an explicit object completion',t=>{
 const f=fixture(t),a=f.add('今天回房间时提醒我带洗衣液');f.setTime(at+1000);
 const missing=f.add('洗衣液昨天就拿完了',{provenance:{kind:'native_owner_event',speaker_id:'owner',owner_verified:true}});assert.throws(()=>f.r.closeIntentFromSource(closeArgs(f.r,a,missing,{status:'completed'})));
 const b=f.add('洗衣液昨天就拿完了',{provenance:{kind:'native_owner_event',speaker_id:'owner',owner_verified:true,native_session_id:'session-synthetic-native',native_event_seq:42,native_message_id:'synthetic-message',source_event_sha256:'a'.repeat(64)}});
 f.setTime(at+day+1000);const dated=f.add('洗衣液昨天就拿完了',{provenance:{kind:'native_owner_event',speaker_id:'owner',owner_verified:true,native_session_id:'session-synthetic-native',native_event_seq:43,native_message_id:'synthetic-dated-message',source_event_sha256:'b'.repeat(64)}});const args=closeArgs(f.r,a,dated,{status:'completed'});f.r.closeIntentFromSource(args);assert.equal(f.r.verifiedIntentClosure({scope:a.scope,id:args.id}).status,'completed');
});
test('an unrelated optional reply does not weaken a direct object-bound closure proof',t=>{
 const f=fixture(t),a=f.add('今天回房间时提醒我带洗衣液');f.setTime(at+1000);const b=f.add('洗衣液已经拿完了');const args=closeArgs(f.r,a,b,{status:'completed',reply_source_id:'unrelated-optional-reply'});f.r.closeIntentFromSource(args);assert.equal(f.r.verifiedIntentClosure({scope:a.scope,id:args.id}).status,'completed');
});
test('an expired old instance cannot prevent cancelling a unique current request for the same object',t=>{
 const f=fixture(t),old=f.add('今天提醒我拿合成物品');f.setTime(at+day);f.r.migrateTemporalIntents({scope:old.scope});const current=f.add('今天提醒我拿合成物品');f.setTime(at+day+1000);const b=f.add('合成物品不用提醒了');
 const candidates=f.r.intentClosureCandidates({scope:old.scope,source_id:b.source_id});assert.equal(candidates.length,1);assert.equal(candidates[0].target_source_id,current.source_id);f.r.closeIntentFromSource(candidates[0]);assert.equal(intent(f.r,current).attributes.status,'cancelled');assert.equal(intent(f.r,old).attributes.status,'expired');
 assert.equal(f.r.verifiedIntentClosure({scope:old.scope,id:candidates[0].id}).status,'cancelled');
});
test('a yesterday completion cannot close a today request for the same object',t=>{
 const f=fixture(t),old=f.add('今天提醒我拿合成包裹');f.setTime(at+day);f.r.migrateTemporalIntents({scope:old.scope});const current=f.add('今天提醒我拿合成包裹');f.setTime(at+day+1000);const b=f.add('昨天合成包裹就拿完了');
 const candidates=f.r.intentClosureCandidates({scope:old.scope,source_id:b.source_id,status:'completed'});assert.equal(candidates.length,1);assert.equal(candidates[0].target_source_id,old.source_id);f.r.closeIntentFromSource(candidates[0]);assert.equal(intent(f.r,current).attributes.status,'proposed');assert.equal(intent(f.r,old).attributes.status,'completed');assert.equal(f.r.verifiedIntentClosure({scope:old.scope,id:candidates[0].id}).status,'completed');
});
test('two simultaneous current requests stay unchanged on an ambiguous object-only cancellation',t=>{
 const f=fixture(t),a=f.add('今天提醒我拿合成物品');f.setTime(at+1000);const b=f.add('今天提醒我拿合成物品');f.setTime(at+2000);const c=f.add('合成物品不用提醒了');
 assert.deepEqual(f.r.intentClosureCandidates({scope:a.scope,source_id:c.source_id}),[]);assert.equal(intent(f.r,a).attributes.status,'proposed');assert.equal(intent(f.r,b).attributes.status,'proposed');
});
test('migration preserves an existing known due time when the original wording cannot recompute it',t=>{
 const f=fixture(t),a=f.add('承诺：完成这个合成任务。'),m=intent(f.r,a),due=at-1000;m.attributes.due_at=due;f.r.store.putMemory(m);
 f.r.maintenance();assert.equal(f.r.memory(m.id).attributes.due_at,due);assert.equal(f.r.memory(m.id).attributes.trigger_status,'due');assert.equal(f.r.memory(m.id).attributes.status,'proposed');
 const revision=f.r.memory(m.id).revision;f.r.migrateTemporalIntents({scope:a.scope});assert.equal(f.r.memory(m.id).revision,revision);
});
test('known due fallback does not override an explicit original clock or turn a standing request into an expired instance',t=>{
 const f=fixture(t),a=f.add('今天十一点提醒我检查'),m=intent(f.r,a);m.attributes.due_at=at-1000;f.r.store.putMemory(m);f.r.migrateTemporalIntents({scope:a.scope});assert.equal(f.r.memory(m.id).attributes.due_at,Date.parse('2026-11-18T11:00:00+08:00'));
 const b=f.add('每天23:45规划明天并提醒我'),daily=intent(f.r,b);daily.attributes.due_at=at+1000;f.r.store.putMemory(daily);f.r.migrateTemporalIntents({scope:b.scope});assert.equal(f.r.memory(daily.id).attributes.due_at,at+1000);assert.equal(f.r.memory(daily.id).attributes.temporal.scope,'standing');assert.equal(f.r.memory(daily.id).attributes.status,'proposed');
});
