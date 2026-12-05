import { createHash } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCorpus } from './local-preview.mjs';
import { buildMotionBank } from './motion-bank-data.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const DEFAULT_LIBRARY_DIR = resolve(root, 'public/motion-library');
export const STATIC_LIBRARY_VERSION = 1;
export const DEFAULT_CHUNK_RECORDS = 1000;

const clean = (value, max = 160) => String(value ?? '')
  .replace(/[\u0000-\u001f\u007f]/g, ' ')
  .replace(/\s+/g, ' ')
  .trim()
  .slice(0, max);

const parseCategories = value => {
  try { return JSON.parse(String(value || '[]')); } catch (_) { return []; }
};

function compareNewest(a, b) {
  const year = String(b.year || '').localeCompare(String(a.year || ''), undefined, { numeric: true });
  if (year) return year;
  const date = String(b.start_date || '').localeCompare(String(a.start_date || ''));
  if (date) return date;
  return String(a.id).localeCompare(String(b.id));
}

function rowToOccurrence(row) {
  return {
    id: String(row.id),
    kind: String(row.kind || ''),
    text: String(row.text || ''),
    type: String(row.motion_type || ''),
    format: String(row.format || ''),
    season: String(row.season || ''),
    year: String(row.year || ''),
    start_date: String(row.start_date || ''),
    tournament: String(row.tournament || ''),
    round: String(row.round || ''),
    region: String(row.region || ''),
    source_name: String(row.source_name || ''),
    source_url: String(row.source_url || ''),
    source_id: String(row.source_id || ''),
    infoslide: String(row.infoslide || ''),
    original_url: String(row.original_url || ''),
    categories: parseCategories(row.categories_json),
    // This is used only inside the worker. It is removed before a result is
    // posted to the page, but keeping it in the static chunk makes searching
    // metadata equivalent to the existing SQL search_text column.
    search: String(row.search_text || '').toLocaleLowerCase(),
  };
}

function resultFromOccurrence(occurrence, occurrences, motionKey) {
  return {
    id: occurrence.id,
    motionKey,
    text: occurrence.text,
    kind: occurrence.kind,
    type: occurrence.type,
    format: occurrence.format,
    season: occurrence.season,
    year: occurrence.year,
    tournament: occurrence.tournament,
    round: occurrence.round,
    region: occurrence.region,
    source: occurrence.source_url,
    sourceName: occurrence.source_name,
    originalUrl: occurrence.original_url,
    infoslide: occurrence.infoslide,
    categories: occurrence.categories,
    // Keep the search projection in generated chunks. The worker strips it
    // from response objects before they reach the page.
    occurrences,
  };
}

/**
 * Read both checked-in corpora through the same builder used by local preview
 * and return deterministic grouped records. The generated chunks are static
 * data: no D1, Worker request, or AI call is needed by the browser library.
 */
export async function createStaticLibrary({ csvPath, snapshotPath } = {}) {
  const csv = await readFile(csvPath || resolve(root, '../data/parliresolutions_classified.csv'), 'utf8');
  const snapshot = JSON.parse(await readFile(snapshotPath || resolve(root, '../data/nekotab-motions.json'), 'utf8'));
  const corpus = createCorpus(csv);
  const stats = buildMotionBank(corpus.sqlite, snapshot);
  const rows = corpus.sqlite.prepare('SELECT * FROM motion_bank ORDER BY id').all();
  const groups = new Map();
  for (const row of rows) {
    const motionKey = String(row.dedup_key);
    let group = groups.get(motionKey);
    if (!group) { group = []; groups.set(motionKey, group); }
    group.push(rowToOccurrence(row));
  }
  corpus.sqlite.close();

  const records = [...groups.entries()].map(([motionKey, occurrences]) => {
    const ordered = occurrences.slice().sort((a, b) => compareNewest(a, b));
    return resultFromOccurrence(ordered[0], occurrences, motionKey);
  }).sort((a, b) => {
    const dateFor = record => record.occurrences.find(occurrence => occurrence.id === record.id)?.start_date || '';
    return compareNewest({ ...a, start_date: dateFor(a) }, { ...b, start_date: dateFor(b) });
  });

  const occurrenceCount = records.reduce((count, record) => count + record.occurrences.length, 0);
  if (occurrenceCount !== Number(stats.records) || records.length !== Number(stats.uniqueMotions)) {
    throw new Error(`Static library count mismatch: ${occurrenceCount}/${records.length} vs ${stats.records}/${stats.uniqueMotions}`);
  }
  return {
    records,
    source: {
      parliRecords: corpus.count,
      nekotabRecords: Number(stats.nekotabRecords),
      occurrences: occurrenceCount,
      uniqueMotions: records.length,
    },
  };
}

export async function writeStaticLibrary({ outputDir = DEFAULT_LIBRARY_DIR, chunkRecords = DEFAULT_CHUNK_RECORDS, csvPath, snapshotPath } = {}) {
  if (!Number.isInteger(chunkRecords) || chunkRecords < 1) throw new Error('chunkRecords must be a positive integer');
  const { records, source } = await createStaticLibrary({ csvPath, snapshotPath });
  await rm(outputDir, { recursive: true, force: true });
  await mkdir(outputDir, { recursive: true });

  const chunks = [];
  for (let start = 0, index = 0; start < records.length; start += chunkRecords, index += 1) {
    const body = JSON.stringify({ version: STATIC_LIBRARY_VERSION, index, records: records.slice(start, start + chunkRecords) });
    const bytes = Buffer.byteLength(body);
    const sha256 = createHash('sha256').update(body).digest('hex');
    const file = `library-${String(index).padStart(4, '0')}-${sha256.slice(0, 16)}.json`;
    await writeFile(resolve(outputDir, file), body, 'utf8');
    chunks.push({ file, index, records: Math.min(chunkRecords, records.length - start), bytes, sha256 });
  }

  const manifest = {
    version: STATIC_LIBRARY_VERSION,
    chunkRecords,
    source,
    chunks,
  };
  await writeFile(resolve(outputDir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', 'utf8');
  return manifest;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  writeStaticLibrary().then(manifest => {
    console.log(`Wrote ${manifest.source.uniqueMotions.toLocaleString()} motions, ${manifest.source.occurrences.toLocaleString()} occurrences in ${manifest.chunks.length} static chunks.`);
  }).catch(error => {
    console.error(error);
    process.exitCode = 1;
  });
}
