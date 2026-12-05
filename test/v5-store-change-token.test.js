import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {V5Store} from '../core/v5-store.js';
import {testRuntimeRoot} from '../scripts/lib/test-workspace.js';

function fixture(t){
  const folder=fs.mkdtempSync(path.join(testRuntimeRoot(null),'store-token-'));
  const file=path.join(folder,'synthetic.sqlite'),store=new V5Store(file);
  t.after(()=>store.close());return {file,store};
}

test('cache token reads do not mutate memory, metadata, or their own generation',t=>{
  const {store}=fixture(t),before=store.sql('SELECT total_changes() AS changes').get().changes;
  const token=store.changeToken();assert.equal(typeof token,'string');
  for(let n=0;n<10;n++)assert.equal(store.changeToken(),token);
  assert.equal(store.sql('SELECT total_changes() AS changes').get().changes,before);
});

test('local source changes, raw SQL, deletion and rolled-back writes invalidate conservative cache tokens',t=>{
  const {store}=fixture(t);let token=store.changeToken();
  store.source({id:'synthetic-source',scope:'synthetic-scope',chat_id:'private:synthetic',sequence:1,occurred_at:1,support_root:'synthetic-root'});
  assert.notEqual(store.changeToken(),token);token=store.changeToken();
  store.sql('UPDATE sources SET json=? WHERE id=?').run(JSON.stringify({id:'synthetic-source',revised:true}),'synthetic-source');
  assert.notEqual(store.changeToken(),token);token=store.changeToken();
  store.deleteSource('synthetic-source');assert.notEqual(store.changeToken(),token);token=store.changeToken();
  assert.throws(()=>store.tx(()=>{
    assert.equal(store.changeToken(),null);
    store.setMeta('synthetic-uncommitted',true);throw Error('synthetic rollback');
  }),/synthetic rollback/);
  assert.equal(store.meta('synthetic-uncommitted'),null);
  assert.notEqual(store.changeToken(),token);
});

test('other SQLite connections invalidate after a commit without requiring changes to every writer',t=>{
  const {store,file}=fixture(t),other=new DatabaseSync(file);t.after(()=>other.close());
  const token=store.changeToken();
  other.exec('BEGIN IMMEDIATE');other.prepare('INSERT INTO meta VALUES(?,?)').run('synthetic-external','true');
  assert.equal(store.changeToken(),token);
  other.exec('COMMIT');assert.notEqual(store.changeToken(),token);
  const committed=store.changeToken();assert.equal(store.changeToken(),committed);
  assert.equal(store.meta('synthetic-external'),true);
});

test('closed and in-flight stores cannot supply a reusable token; reopening gets a distinct identity',t=>{
  const {store,file}=fixture(t),before=store.changeToken();
  store.tx(()=>assert.equal(store.changeToken(),null));
  store.close();assert.equal(store.changeToken(),null);
  const next=new V5Store(file);t.after(()=>next.close());
  assert.notEqual(next.changeToken(),before);
  assert.equal(next.changeToken(),next.changeToken());
});

test('an explicit SQLite read snapshot never supplies a reusable generation across an external commit',t=>{
  const {store,file}=fixture(t),other=new DatabaseSync(file);t.after(()=>other.close());
  const before=store.changeToken();
  store.db.exec('BEGIN');store.sql('SELECT count(*) AS n FROM meta').get();
  assert.equal(store.changeToken(),null);
  other.prepare('INSERT INTO meta VALUES(?,?)').run('synthetic-during-read','true');
  assert.equal(store.changeToken(),null);
  store.db.exec('COMMIT');
  assert.notEqual(store.changeToken(),before);
  assert.equal(store.meta('synthetic-during-read'),true);
});

test('raw write transactions cannot cache rolled-back values, and committed schema changes invalidate',t=>{
  const {store}=fixture(t);store.setMeta('synthetic-raw',1);
  store.db.exec('BEGIN');store.sql('UPDATE meta SET json=? WHERE key=?').run('2','synthetic-raw');
  assert.equal(store.changeToken(),null);store.db.exec('ROLLBACK');
  assert.equal(store.meta('synthetic-raw'),1);
  const token=store.changeToken();store.db.exec('CREATE INDEX synthetic_meta_index ON meta(json)');
  assert.notEqual(store.changeToken(),token);
});
