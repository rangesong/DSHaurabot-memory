import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {FishBridge} from '../extensions/aurabot/fish-world/bridge.mjs';
import {LifeEngine} from '../extensions/aurabot/fish-world/life.mjs';
import {testRuntimeRoot} from '../scripts/lib/test-workspace.js';

const NOW=Date.parse('2026-12-03T22:00:00+08:00');
function fixture(t){
 const dir=fs.mkdtempSync(path.join(testRuntimeRoot(null),'fish-status-'));
 const bridge=new FishBridge({file:path.join(dir,'runtime.json'),credential:()=>'',fetcher:()=>{throw Error('Synthetic test forbids network');},clock:()=>NOW});
 bridge.data.keyId='synthetic-configured';bridge.data.state={stage:'alive',where:{id:'synthetic-place'}};bridge.next={state:NOW+60000};
 t.after(()=>bridge.dispose());return bridge;
}

test('life-excluding snapshot skips the large history and life getters while defensively cloning all selected fields',t=>{
 const bridge=fixture(t),payload='合成'.repeat(4500000);let lifeReads=0,historyReads=0;
 const life={};Object.defineProperty(life,'journal',{enumerable:true,get(){historyReads++;return[{id:'synthetic-history',text:payload}];}});
 Object.defineProperty(bridge.data,'life',{enumerable:true,configurable:true,get(){lifeReads++;return life;}});
 const snapshot=bridge.snapshot({includeLife:false});
 assert.equal(lifeReads,0);assert.equal(historyReads,0);assert.equal(Object.hasOwn(snapshot,'life'),false);
 assert.deepEqual(snapshot.state,bridge.data.state);assert.notEqual(snapshot.state,bridge.data.state);assert.notEqual(snapshot.next,bridge.next);assert.notEqual(snapshot.at,bridge.data.at);
 snapshot.state.where.id='changed copy';snapshot.next.state=0;snapshot.at.changed=1;
 assert.equal(bridge.data.state.where.id,'synthetic-place');assert.equal(bridge.next.state,NOW+60000);assert.equal(bridge.data.at.changed,undefined);
});
test('default and explicit complete snapshots preserve life and its defensive clone exactly',t=>{
 const bridge=fixture(t);bridge.data.life.journal.push({id:'synthetic-history',text:'合成原始历史'});
 const expected=structuredClone({...bridge.data,active:bridge.active,next:{...bridge.next},fatal:bridge.fatal,identityReady:bridge.identityReady});
 const normal=bridge.snapshot(),explicit=bridge.snapshot({includeLife:true});
 assert.equal(JSON.stringify(normal),JSON.stringify(expected));assert.equal(JSON.stringify(explicit),JSON.stringify(expected));assert.notEqual(normal.life,bridge.data.life);assert.notEqual(normal.life.journal,bridge.data.life.journal);
 normal.life.journal[0].text='copy changed';assert.equal(bridge.data.life.journal[0].text,'合成原始历史');
});
test('the actual status closure remains byte-for-byte JSON equivalent and contains the complete engine life snapshot',t=>{
 const bridge=fixture(t),engine=new LifeEngine({bridge,identity:()=>({owner:'synthetic-owner',persona:'synthetic-persona'}),clock:()=>NOW,settings:()=>({autonomy:false}),host:{idle:async()=>true,cancel:async()=>{},remember:async()=>({ok:true})}});
 engine.l.journal.push({id:'synthetic-history',text:'合成全部面板历史'});engine.l.plans.push({id:'synthetic-plan',status:'active',goal:'合成完整计划'});
 const source=fs.readFileSync(new URL('../extensions/aurabot/fish-world/index.mjs',import.meta.url),'utf8').replaceAll('\r\n','\n');
 const start=source.indexOf('    const status=')+'    const status='.length,end=source.indexOf(';\n    const writeStatus=',start);
 assert.ok(start>='    const status='.length&&end>start);const actual=source.slice(start,end);
 const old=actual.replace('const {keyId,...snapshot}=bridge.snapshot({includeLife:false});','const {keyId,life,...snapshot}=bridge.snapshot();');assert.notEqual(old,actual);
 const compile=body=>Function('bridge','engine','gateStatus','allowed','return '+body)(bridge,engine,{state:'synthetic-open'},()=>true);
 assert.equal(JSON.stringify(compile(actual)()),JSON.stringify(compile(old)()));
 const status=compile(actual)();assert.equal(status.life.journal.at(-1).text,'合成全部面板历史');assert.equal(status.life.plans.at(-1).goal,'合成完整计划');assert.equal(status.configured,true);assert.equal(Object.hasOwn(status,'keyId'),false);
 status.life.journal[0].text='copy changed';assert.equal(engine.l.journal[0].text,'合成全部面板历史');
});
