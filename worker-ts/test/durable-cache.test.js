import { describe,it,expect } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { D1GenerationStore } from '../src/repository';
describe('durable generation reuse',()=>{
 it('retains motions without expiry across store instances and expires time-sensitive prep',async()=>{
  const sqlite=new DatabaseSync(':memory:');
  sqlite.exec(readFileSync(new URL('../../migrations/0004_generation_cache.sql',import.meta.url),'utf8'));
  const db={prepare(sql){let values=[]; return {bind(...v){values=v;return this;},async first(){return sqlite.prepare(sql).get(...values);},async run(){return sqlite.prepare(sql).run(...values);}};}};
  const kv={get:async()=>null,put:async()=>{throw Error('Durable write unexpectedly fell back');}};
  const first=new D1GenerationStore(db,kv);
  await first.cachePut('motion-key',{motions:['Practice motion']});
  const second=new D1GenerationStore(db,kv);
  expect(await second.cacheGet('motion-key')).toEqual({motions:['Practice motion']});
  expect(sqlite.prepare('SELECT expires_at FROM generation_cache').get()?.expires_at).toBeNull();
  await second.cachePut('brief-key',{brief:'Time sensitive'},{ttlSeconds:86400});
  sqlite.prepare('UPDATE generation_cache SET expires_at=1 WHERE cache_key=?').run('brief-key');
  expect(await second.cacheGet('brief-key')).toBeNull();
  expect(await second.cacheGet('motion-key')).not.toBeNull();sqlite.close();
 });
});

