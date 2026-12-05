/** Unified local motion bank. Values are bound; filters and sorts use closed SQL maps. */
interface Statement { bind(...values: unknown[]): Statement; all<T = Record<string, unknown>>(): Promise<{results?: T[]}>; }
interface Database { prepare(sql: string): Statement; }
const columns: Record<string,string> = { format:'format',type:'motion_type',season:'season',year:'year',tournament:'tournament',region:'region',category:'category' };
const clean = (s:string|null,max=160) => (s||'').replace(/[\u0000-\u001f\u007f]/g,' ').replace(/\s+/g,' ').trim().slice(0,max);
const escapeLike = (s:string) => s.replace(/[\\%_]/g,'\\$&');
export async function handleMotionBankRequest(request:Request,db:Database):Promise<Response> {
 if(request.method!=='GET') return Response.json({error:'Method not allowed'},{status:405});
 const p=new URL(request.url).searchParams;
 const kind=p.get('kind')||'all';
 if(!['all','resolution','topic'].includes(kind))return Response.json({error:'Unknown collection'},{status:400});
 const sort=p.get('sort')||'newest';
 if(!['newest','oldest','alphabetical'].includes(sort))return Response.json({error:'Unknown sort'},{status:400});
 for(const key of ['limit','offset'])if(p.has(key)&&!/^\d+$/.test(p.get(key)!))return Response.json({error:`${key} must be an integer`},{status:400});
 const limit=Math.min(50,Math.max(1,Number(p.get('limit')||20)));
 const offset=Number(p.get('offset')||0);
 if(!Number.isSafeInteger(offset)||offset>1000000)return Response.json({error:'Offset is out of range'},{status:400});
 const filters:{key:string;sql:string;values:unknown[]}[]=[];
 if(kind!=='all')filters.push({key:'kind',sql:'kind = ?',values:[kind]});
 const q=clean(p.get('q'),120);
 if(q)filters.push({key:'q',sql:"search_text LIKE ? ESCAPE '\\' COLLATE NOCASE",values:[`%${escapeLike(q)}%`]});
 for(const [key,column]of Object.entries(columns)) {
  const value=clean(p.get(key));
  if(value)filters.push({key,sql:key==='category'?"EXISTS (SELECT 1 FROM json_each(categories_json) WHERE value = ?)":`${column} = ?`,values:[value]});
 }
 const where=(omit='')=>{const f=filters.filter(x=>x.key!==omit);return {sql:f.length?' WHERE '+f.map(x=>x.sql).join(' AND '):'',values:f.flatMap(x=>x.values)};};
 const query=async(sql:string,values:unknown[]=[]) => (await db.prepare(sql).bind(...values).all<Record<string,unknown>>()).results||[];
 try {
  const w=where();
  const order=sort==='alphabetical'?'text COLLATE NOCASE ASC, id ASC':sort==='oldest'?"COALESCE(NULLIF(year,''),'9999') ASC, start_date ASC, id ASC":"year DESC, start_date DESC, id ASC";
  const rows=await query(`WITH matching AS (SELECT id,ROW_NUMBER() OVER(PARTITION BY dedup_key ORDER BY year DESC,id ASC) AS rank FROM motion_bank${w.sql}), page AS (SELECT b.id,b.text,b.year,b.start_date FROM matching m JOIN motion_bank b ON b.id=m.id WHERE m.rank=1 ORDER BY ${order.replace(/\b(text|year|start_date|id)\b/g, "b.$1")} LIMIT ? OFFSET ?) SELECT b.* FROM page p JOIN motion_bank b ON b.id=p.id ORDER BY ${order.replace(/\b(text|year|start_date|id)\b/g, "b.$1")}`,[...w.values,limit,offset]);
  const counts=(await query(`SELECT COUNT(DISTINCT dedup_key) AS total,COUNT(*) AS records FROM motion_bank${w.sql}`,w.values))[0];
  const results=[];
  for(const row of rows) {
   const occurrences=await query('SELECT source_name,source_url,source_id,format,tournament,round,year,region,infoslide,original_url FROM motion_bank WHERE dedup_key=? ORDER BY year DESC,id',[row.dedup_key]);
   results.push({id:row.id,motionKey:row.dedup_key,text:row.text,kind:row.kind,type:row.motion_type,format:row.format,season:row.season,year:row.year,tournament:row.tournament,round:row.round,region:row.region,source:row.source_url,sourceName:row.source_name,originalUrl:row.original_url,infoslide:row.infoslide,categories:JSON.parse(String(row.categories_json||'[]')),occurrences});
  }
  const facets:Record<string,unknown>={};
  if(p.get('facets')==='1')for(const [key,column]of Object.entries(columns)) {
   const f=where(key);
   const sql=key==='category'?`SELECT DISTINCT j.value AS value FROM motion_bank,json_each(categories_json) j${f.sql} ORDER BY value COLLATE NOCASE`:`SELECT DISTINCT ${column} AS value FROM motion_bank${f.sql} ORDER BY ${column} ${['year','season'].includes(key)?'DESC':'COLLATE NOCASE ASC'}`;
   facets[key]=(await query(sql,f.values)).map(r=>r.value).filter(Boolean);
  }
  return Response.json({results,query:q,kind,sort,limit,offset,total:Number(counts.total),totalRecords:Number(counts.records),hasMore:offset+results.length<Number(counts.total),facets},{headers:{'Cache-Control':'no-store'}});
 }catch(error){console.error('Motion bank query failed',error);return Response.json({error:'The motion library is temporarily unavailable'},{status:503});}
}
