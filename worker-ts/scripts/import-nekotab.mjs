import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
const dataDir = resolve(import.meta.dirname, '../../data');
const cacheDir = resolve(dataDir, 'nekotab-pages');
await mkdir(cacheDir, {recursive:true});
const pause = ms => new Promise(r=>setTimeout(r,ms));
async function page(n) {
 const file=resolve(cacheDir, `${n}.json`);
 try { return JSON.parse(await readFile(file,'utf8')); } catch {}
 for(let attempt=0;attempt<4;attempt++) {
  const url=`https://nekotab.app/motions/api/?page=${n}&page_size=100`;
  try {
   const r=await fetch(url,{headers:{'User-Agent':'KDS-local-library-import/1.0'},signal:AbortSignal.timeout(45000)});
   if(!r.ok) throw Error(`HTTP ${r.status}`);
   const d=await r.json();
   if(!Array.isArray(d.results)||d.page!==n) throw Error('Unexpected pagination response');
   await writeFile(file,JSON.stringify(d)); await pause(400); return d;
  } catch(e) { if(attempt===3) throw e; console.log(`Retry page ${n}: ${e.message}`); await pause(15000*(attempt+1)); }
 }
}
const first=await page(1); const records=[...first.results];
console.log(`Importing ${first.total} records across ${first.pages} pages`);
for(let n=2;n<=first.pages;n++) {const d=await page(n); if(d.total!==first.total)throw Error('Source count changed; restart with a fresh cache'); records.push(...d.results); if(n%25===0)console.log(`Downloaded ${n}/${first.pages} pages (${records.length} records)`);}
const ids=new Set(records.map(r=>r.id));
if(records.length!==first.total||ids.size!==first.total)throw Error(`Incomplete snapshot: rows=${records.length}, unique IDs=${ids.size}, expected=${first.total}`);
const snapshot={source:'NekoTab',source_url:'https://nekotab.app/motions/',endpoint:'https://nekotab.app/motions/api/',retrieved_at:new Date().toISOString(),expected_total:first.total,records};
await writeFile(resolve(dataDir,'nekotab-motions.json'),JSON.stringify(snapshot));
console.log(`COMPLETE: ${ids.size} unique source records saved to data/nekotab-motions.json`);
