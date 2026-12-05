import { createHash } from 'node:crypto';
export const normalizeMotion = text => text.normalize('NFKC').toLowerCase().replace(/\s+/g,' ').trim();
export function canonicalFormat(value) {
 const format=String(value||'').trim();
 if(!format||['N/A','University'].includes(format))return 'Unspecified';
 if(['Asians/Australa','Australs/Asians'].includes(format))return 'Asians/Australs';
 return format;
}
export function buildMotionBank(sqlite, snapshot) {
 sqlite.exec(`CREATE TABLE motion_bank(id TEXT PRIMARY KEY,dedup_key TEXT NOT NULL,text TEXT NOT NULL,kind TEXT,format TEXT,motion_type TEXT,season TEXT,year TEXT,start_date TEXT,tournament TEXT,round TEXT,region TEXT,source_name TEXT,source_url TEXT,source_id TEXT,infoslide TEXT,categories_json TEXT,search_text TEXT,original_url TEXT);`);
 const insert=sqlite.prepare('INSERT INTO motion_bank VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)');
 const add=r=>{const key=createHash('sha256').update(normalizeMotion(r.text)).digest('hex'); const cats=JSON.stringify(r.categories||[]);insert.run(r.id,key,r.text,r.kind,r.format,r.type||'',r.season||'',r.year||'',r.date||'',r.tournament||'',r.round||'',r.region||'',r.sourceName,r.sourceUrl,r.sourceId||r.id,r.infoslide||'',cats,[r.text,r.infoslide,r.format,r.type,r.season,r.year,r.tournament,r.round,r.region,r.sourceName,...(r.categories||[])].filter(Boolean).join(' '),r.originalUrl||'');};
 sqlite.exec('BEGIN');
 for(const r of sqlite.prepare('SELECT * FROM resolutions').all()) add({id:`parli:${r.id}`,text:r.text,kind:'resolution',format:'US Parliamentary',type:r.class,season:r.season,year:(r.season||'').slice(0,4),date:r.start_date,tournament:r.tournament,region:r.region,sourceName:'KDS parli corpus',sourceUrl:'https://github.com/AVulcanMan/kantiandebate/blob/main/data/parliresolutions_classified.csv'});
 const seen=new Set();
 for(const r of snapshot.records) {
  if(!r.id||typeof r.motion!=='string'||!r.motion.trim())throw Error('Invalid source record');
  if(seen.has(r.id))throw Error('Duplicate source ID: '+r.id); seen.add(r.id);
  add({id:`nekotab:${r.id}`,text:r.motion,kind:'topic',format:canonicalFormat(r.style),type:r.motion_type,year:(r.start_date||'').slice(0,4),date:r.start_date,tournament:r.tournament_name,round:r.round,region:r.region,sourceName:'NekoTab',sourceUrl:'https://nekotab.app/motions/?q='+encodeURIComponent(r.motion.slice(0,120)),sourceId:r.id,originalUrl:r.tab_url,infoslide:r.infoslide,categories:[...new Set([...(r.primary_types||[]),...(r.secondary_types||[])])]});
 }
 if(seen.size!==snapshot.expected_total)throw Error('Source snapshot is incomplete');
 sqlite.exec('COMMIT; CREATE INDEX bank_dedup ON motion_bank(dedup_key); CREATE INDEX bank_format ON motion_bank(format); CREATE INDEX bank_year ON motion_bank(year); CREATE INDEX bank_kind ON motion_bank(kind);');
 return { ...sqlite.prepare('SELECT COUNT(*) AS records,COUNT(DISTINCT dedup_key) AS uniqueMotions FROM motion_bank').get(),nekotabRecords:seen.size,formats:sqlite.prepare('SELECT format,COUNT(DISTINCT dedup_key) AS motions FROM motion_bank GROUP BY format ORDER BY motions DESC').all() };
}
