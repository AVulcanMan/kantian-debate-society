import { describe,it,expect,vi } from 'vitest';
import { createApp } from '../src/index';
import { MemoryGenerationStore } from '../src/repository';
const env={APP_ENV:'test'} as never;
const req=(theme='water',fresh=false,kind='motion')=>new Request('https://kds.test/api/motions',{method:'POST',body:JSON.stringify({kind,input:{theme,n:1},fresh})});
describe('public motion library generation',()=>{
 it('reuses results across anonymous requests without additional generation or history writes',async()=>{
  const store=new MemoryGenerationStore(); const gen=vi.fn(async()=>({motions:[{text:'Original practice motion'}]}));
  const app=createApp({store,generate:gen});
  expect((await app.fetch(req(),env,{} as never)).status).toBe(200);
  const before=await store.listArtifacts('public-motion-library',100,0);
  const response=await app.fetch(req(),env,{} as never);
  expect(await response.json()).toMatchObject({cached:true});expect(gen).toHaveBeenCalledTimes(1);
  expect((await store.listArtifacts('public-motion-library',100,0)).length).toBe(before.length);
 });
 it('shares the hard daily cap across requests, but still serves cached content at the cap',async()=>{
  const app=createApp({store:new MemoryGenerationStore(2),generate:async()=>({motions:[]})});
  expect((await app.fetch(req('one'),env,{} as never)).status).toBe(200);
  expect((await app.fetch(req('two'),env,{} as never)).status).toBe(200);
  expect((await app.fetch(req('three'),env,{} as never)).status).toBe(429);
  expect((await app.fetch(req('one'),env,{} as never)).status).toBe(200);
 });
 it('retains a freshly requested version for later reuse',async()=>{
  const gen=vi.fn(async()=>({motions:[]}));const app=createApp({store:new MemoryGenerationStore(),generate:gen});
  await app.fetch(req('water',true),env,{} as never);
  expect(await (await app.fetch(req(),env,{} as never)).json()).toMatchObject({cached:true});
  expect(gen).toHaveBeenCalledTimes(1);
 });
 it('does not grant anonymous access to history or other generator kinds',async()=>{
  const app=createApp({store:new MemoryGenerationStore()});
  expect((await app.fetch(req('water',false,'pf_brief'),env,{} as never)).status).toBe(400);
  expect((await app.fetch(new Request('https://kds.test/api/history'),env,{} as never)).status).toBe(401);
 });
});
