import { describe, expect, it } from 'vitest';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { createStaticLibrary, writeStaticLibrary } from '../scripts/build-static-library.mjs';

const fixtureCsv = [
  'Resolution,Season,Tournament,classification,Region,Start Date',
  'A shared motion,2025-26,NPDL,policy,West,2025-09-01',
  'A shared motion,2025-26,NPDL,policy,West,2025-09-01',
].join('\n');
const fixtureSnapshot = {
  expected_total: 3,
  records: [
    { id: 'one', motion: 'A shared motion', style: 'BP', start_date: '2026-01-01', tournament_name: 'Worlds', primary_types: ['Economics'], infoslide: 'First context' },
    { id: 'two', motion: 'A shared motion', style: 'World Schools', start_date: '2025-01-01', tournament_name: 'Worlds', primary_types: ['Economics'], infoslide: 'Second context' },
    { id: 'three', motion: 'Tax 10% of wealth', style: 'Public Forum', start_date: '2024-01-01', tournament_name: 'Civic', primary_types: ['Tax'], secondary_types: ['Economics'] },
  ],
};

async function fixturePaths() {
  const dir = await mkdtemp(resolve(tmpdir(), 'kds-static-library-'));
  const csvPath = resolve(dir, 'parli.csv');
  const snapshotPath = resolve(dir, 'nekotab.json');
  await writeFile(csvPath, fixtureCsv, 'utf8');
  await writeFile(snapshotPath, JSON.stringify(fixtureSnapshot), 'utf8');
  return { dir, csvPath, snapshotPath };
}

describe('static motion library builder', () => {
  it('preserves source occurrences and provenance while grouping wording', async () => {
    const paths = await fixturePaths();
    try {
      const library = await createStaticLibrary(paths);
      expect(library.source).toEqual({ parliRecords: 1, nekotabRecords: 3, occurrences: 4, uniqueMotions: 2 });
      const shared = library.records.find(record => record.text === 'A shared motion');
      expect(shared).toBeDefined();
      expect(shared.occurrences).toHaveLength(3);
      expect(shared.occurrences.map(value => value.format)).toEqual(expect.arrayContaining(['US Parliamentary', 'BP', 'World Schools']));
      expect(shared.occurrences.map(value => value.infoslide)).toEqual(expect.arrayContaining(['First context', 'Second context']));
      expect(shared.occurrences.every(value => value.source_url)).toBe(true);
    } finally {
      await rm(paths.dir, { recursive: true, force: true });
    }
  });

  it('writes deterministic hashed chunks with complete counts', async () => {
    const paths = await fixturePaths();
    const firstDir = resolve(paths.dir, 'first');
    const secondDir = resolve(paths.dir, 'second');
    try {
      const first = await writeStaticLibrary({ ...paths, outputDir: firstDir, chunkRecords: 1 });
      const second = await writeStaticLibrary({ ...paths, outputDir: secondDir, chunkRecords: 1 });
      expect(first.source).toEqual(second.source);
      expect(first.chunks).toEqual(second.chunks);
      const firstFiles = (await readdir(firstDir)).sort();
      const secondFiles = (await readdir(secondDir)).sort();
      expect(firstFiles).toEqual(secondFiles);
      for (const file of firstFiles) expect(await readFile(resolve(firstDir, file), 'utf8')).toBe(await readFile(resolve(secondDir, file), 'utf8'));
      expect(first.chunks.reduce((sum, chunk) => sum + chunk.records, 0)).toBe(2);
    } finally {
      await rm(paths.dir, { recursive: true, force: true });
    }
  });
});
