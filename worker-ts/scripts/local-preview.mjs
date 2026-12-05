import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { resolve, dirname, extname, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import ts from 'typescript';
import { buildMotionBank } from './motion-bank-data.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const publicRoot = resolve(root, 'public');

// RFC 4180-style CSV reader: quoted commas, newlines and doubled quotes.
export function parseCsv(text) {
  const rows = []; let row = [], field = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (char === '"') {
      if (quoted && text[i + 1] === '"') { field += '"'; i++; }
      else quoted = !quoted;
    } else if (!quoted && (char === ',' || char === '\n' || char === '\r')) {
      row.push(field); field = '';
      if (char !== ',') { if (row.some(Boolean)) rows.push(row); row = []; if (char === '\r' && text[i + 1] === '\n') i++; }
    } else field += char;
  }
  if (quoted) throw new Error('CSV contains an unterminated quoted field');
  if (field || row.length) { row.push(field); rows.push(row); }
  const header = (rows.shift() || []).map(value => value.replace(/^\uFEFF/, ''));
  return rows.map(values => Object.fromEntries(header.map((key, i) => [key, values[i] || ''])));
}

export function createCorpus(csv) {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(`CREATE TABLE resolutions (id INTEGER PRIMARY KEY, text TEXT, class TEXT, confidence TEXT, season TEXT, tournament TEXT, region TEXT, start_date TEXT, end_date TEXT, tags TEXT, needs_review INTEGER DEFAULT 0);
    CREATE TABLE topics (id INTEGER PRIMARY KEY, text TEXT, format TEXT, class TEXT, confidence TEXT, season TEXT, year TEXT, source TEXT, tags TEXT);`);
  const insert = sqlite.prepare('INSERT INTO resolutions (text,class,confidence,season,tournament,region,start_date,end_date,tags) VALUES (?,?,?,?,?,?,?,?,?)');
  const seen = new Set();
  sqlite.exec('BEGIN');
  for (const record of parseCsv(csv)) {
    const text = (record.Resolution || record.text || '').trim();
    const season = record.Season || record.season || '';
    const tournament = record.Tournament || record.tournament || '';
    // Preserve different tournament occurrences of the same resolution.
    const key = JSON.stringify([text.toLowerCase().replace(/\s+/g, ' '), season, tournament]);
    if (!text || seen.has(key)) continue;
    seen.add(key);
    insert.run(text, record.classification || record.class || '', record.classification_confidence || record.confidence || '', season, tournament, record.Region || record.region || '', record['Start Date'] || record.start_date || '', record['End Date'] || record.end_date || '', record.tags || '');
  }
  sqlite.exec('COMMIT');
  const db = { prepare(sql) { let parameters = []; return { bind(...values) { parameters = values; return this; }, async all() { return { results: sqlite.prepare(sql).all(...parameters) }; } }; } };
  return { sqlite, db, count: seen.size };
}

export async function startPreview(port = 4173) {
  const csvPath = process.env.KDS_LOCAL_CORPUS || resolve(root, '../data/parliresolutions_classified.csv');
  const { db, sqlite, count } = createCorpus(await readFile(csvPath, 'utf8'));
  const snapshot = JSON.parse(await readFile(resolve(root, '../data/nekotab-motions.json'), 'utf8'));
  const bank = buildMotionBank(sqlite, snapshot);
  const source = await readFile(resolve(root, 'src/motion-bank.ts'), 'utf8');
  const { outputText: code } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } });
  const { handleMotionBankRequest: handleLibraryRequest } = await import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`);
  const mime = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml' };
  const server = createServer(async (request, response) => {
    try {
      const url = new URL(request.url || '/', `http://127.0.0.1:${port}`);
      if (url.pathname === '/api/library' || url.pathname === '/api/library/search') {
        const result = await handleLibraryRequest(new Request(url, { method: request.method }), db);
        response.writeHead(result.status, Object.fromEntries(result.headers));
        response.end(await result.text()); return;
      }
      if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/tabroom/')) {
        response.writeHead(503, { 'Content-Type': 'application/json' });
        response.end(JSON.stringify({ error: 'This service is unavailable in the local preview. Library search, copying, saved motions and prep selection work locally.' })); return;
      }
      if (request.method !== 'GET' && request.method !== 'HEAD') { response.writeHead(405); response.end(); return; }
      const path = resolve(publicRoot, '.' + decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname));
      if (!path.startsWith(publicRoot + sep)) { response.writeHead(403); response.end(); return; }
      let content = await readFile(path);
      if (extname(path) === '.html') {
        content = Buffer.from(content.toString().replace('<body>', `<body><div role="note" style="padding:10px 20px;background:#172d35;color:white;font:14px system-ui;text-align:center">Local preview · ${bank.uniqueMotions.toLocaleString()} distinct motions · ${bank.records.toLocaleString()} source records · Online generation is unavailable here.</div>`));
      }
      response.writeHead(200, { 'Content-Type': mime[extname(path)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
      response.end(request.method === 'HEAD' ? undefined : content);
    } catch (error) {
      response.writeHead(error.code === 'ENOENT' ? 404 : 500, { 'Content-Type': 'text/plain' });
      response.end(error.code === 'ENOENT' ? 'Not found' : 'Local preview could not complete the request.');
      if (error.code !== 'ENOENT') console.error(error);
    }
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, '127.0.0.1', resolve); });
  console.log(`Local library preview: http://127.0.0.1:${port}/#library (${bank.uniqueMotions} distinct motions from ${count} parli and ${bank.nekotabRecords} NekoTab records). No Cloudflare connections.`);
  return server;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) startPreview(Number(process.env.PORT || 4173)).catch(error => { console.error(error); process.exitCode = 1; });
