import { describe, it, expect } from 'vitest';
import { createCorpus } from '../scripts/local-preview.mjs';
import { buildMotionBank } from '../scripts/motion-bank-data.mjs';
import { handleMotionBankRequest } from '../src/motion-bank.ts';
const record = (id, motion, style='BP', extra={}) => ({id,motion,style,start_date:'2026-01-01',tournament_name:'Worlds',primary_types:['Economics'],...extra});
const request = async (db, query='') => {
 const response=await handleMotionBankRequest(new Request('http://local/api/library?'+query),db);
 expect(response.status).toBe(200); return response.json();
};
describe('unified motion bank',()=>{
 it('deduplicates wording while preserving each format, source and infoslide',async()=>{
  const {db,sqlite}=createCorpus('Resolution,Season,Tournament,classification\nA shared motion,2025-26,NPDL,policy\n');
  const snapshot={expected_total:3,records:[record('one','A shared motion'),record('two','A shared motion','World Schools',{infoslide:'Important context'}),record('three','Tax 10% of wealth','Public Forum')]};
  const stats=buildMotionBank(sqlite,snapshot);
  expect(stats.records).toBe(4); expect(stats.uniqueMotions).toBe(2);
  const all=await request(db,'facets=1'); expect(all.total).toBe(2); expect(all.totalRecords).toBe(4);
  expect(all.facets.format).toContain('US Parliamentary');
  const ws=await request(db,'format=World%20Schools&category=Economics');
  expect(ws.total).toBe(1); expect(ws.results[0].infoslide).toBe('Important context'); expect(ws.results[0].occurrences).toHaveLength(3);
  const literal=await request(db,'q=%25'); expect(literal.total).toBe(1); expect(literal.results[0].text).toBe('Tax 10% of wealth');
  const parli=await request(db,'kind=resolution'); expect(parli.results[0].format).toBe('US Parliamentary');
  sqlite.close();
 });
 it('keeps the corpus beyond 10,000 browsable and rejects incomplete imports',async()=>{
  const {db,sqlite}=createCorpus('Resolution\n');
  const records=Array.from({length:10025},(_,i)=>record(String(i),'Distinct motion '+i));
  buildMotionBank(sqlite,{expected_total:records.length,records});
  const page=await request(db,'offset=10000&limit=20'); expect(page.total).toBe(10025); expect(page.results).toHaveLength(20); expect(page.hasMore).toBe(true);
  const last=await request(db,'offset=10020&limit=20'); expect(last.results).toHaveLength(5); expect(last.hasMore).toBe(false);
  sqlite.close();
  const other=createCorpus('Resolution\n');
  expect(()=>buildMotionBank(other.sqlite,{expected_total:2,records:[record('one','Only one')]})).toThrow('incomplete'); other.sqlite.close();
 });
});
