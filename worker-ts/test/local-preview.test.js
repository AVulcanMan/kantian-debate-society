import { describe, it, expect } from 'vitest';
import { parseCsv, createCorpus } from '../scripts/local-preview.mjs';
import { handleLibraryRequest } from '../src/library.ts';

describe('local corpus preview', () => {
  it('preserves quoted commas, multiline motions, doubled quotes and BOM headers', () => {
    expect(parseCsv('\uFEFFResolution,Season\r\n"A, B\nSay ""yes""",2025-26\r\n'))
      .toEqual([{ Resolution: 'A, B\nSay "yes"', Season: '2025-26' }]);
    expect(() => parseCsv('Resolution\n"unfinished')).toThrow('unterminated');
  });
  it('deduplicates identical occurrences but preserves tournament provenance', async () => {
    const corpus = createCorpus('Resolution,Season,Tournament,classification\nA motion,2025-26,One,policy\nA motion,2025-26,One,policy\nA motion,2025-26,Two,value\n');
    expect(corpus.count).toBe(2);
    const response = await corpus.db.prepare('SELECT text,tournament FROM resolutions WHERE class = ?').bind('policy').all();
    expect(response.results).toEqual([{ text: 'A motion', tournament: 'One' }]);
    corpus.sqlite.close();
  });
  it('runs real library SQL against the local corpus, including facets and pagination', async () => {
    const corpus = createCorpus('Resolution,Season,Tournament,Region,classification,Start Date\nOlder motion,2016-17,Old,West,policy,3/24/2027\nCurrent motion,2025-26,NPDL Nationals,West,value,5/30/2026\nAnother current motion,2025-26,Other,East,policy,5/29/2026\n');
    const query = async parameters => {
      const response = await handleLibraryRequest(new Request('http://local/api/library?' + parameters), corpus.db);
      expect(response.status).toBe(200);
      return response.json();
    };
    const newest = await query('limit=1&facets=1');
    expect(newest.results[0].text).toBe('Current motion');
    expect(newest.hasMore).toBe(true);
    const next = await query('limit=1&offset=1');
    expect(next.results[0].text).toBe('Another current motion');
    const filtered = await query('q=NPDL&season=2025-26&region=West&type=value');
    expect(filtered.results.map(item => item.text)).toEqual(['Current motion']);
    expect(filtered.hasMore).toBe(false);
    const topics = await query('kind=topic&facets=1');
    expect(topics.results).toEqual([]);
    corpus.sqlite.close();
  });
});
