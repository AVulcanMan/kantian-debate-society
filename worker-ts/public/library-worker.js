/* Static motion library worker. The page downloads this script only after the
 * user enters #library; all corpus work stays off the main thread. */
const DEFAULT_MANIFEST = '/motion-library/manifest.json';
const MAX_QUERY = 120;
const MAX_FILTER = 80;
let manifestPromise;
let corpusPromise;
let activeJob;

const clean = (value, max = MAX_FILTER) => typeof value === 'string'
  ? value.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max)
  : '';

function abortError() {
  const error = new Error('Search was cancelled');
  error.name = 'AbortError';
  return error;
}

async function fetchJson(url, signal, attempts = 3) {
  let lastError;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    if (signal.aborted) throw abortError();
    try {
      const response = await fetch(url, { cache: String(url).endsWith('/manifest.json') ? 'no-cache' : 'force-cache', signal });
      if (!response.ok) throw new Error(`Library asset request failed (${response.status})`);
      return await response.json();
    } catch (error) {
      if (error.name === 'AbortError' || signal.aborted) throw abortError();
      lastError = error;
      if (attempt + 1 < attempts) await new Promise(resolve => setTimeout(resolve, 150 * (2 ** attempt)));
    }
  }
  throw lastError || new Error('Library asset request failed');
}

function getManifest(manifestUrl, signal) {
  if (!manifestPromise) {
    manifestPromise = fetchJson(manifestUrl || DEFAULT_MANIFEST, signal).catch(error => {
      manifestPromise = null;
      throw error;
    });
  }
  return manifestPromise;
}

async function loadCorpus(manifestUrl, signal) {
  if (!corpusPromise) {
    // One shared immutable download serves rapid edits to the search box.
    // Cancelling a query must not cancel a subsequent query's shared load.
    signal = new AbortController().signal;
    corpusPromise = getManifest(manifestUrl, signal).then(async manifest => {
      if (!manifest || manifest.version !== 1 || !Array.isArray(manifest.chunks)) throw new Error('The motion library manifest is invalid');
      const base = new URL('.', new URL(manifestUrl || DEFAULT_MANIFEST, self.location.href));
      // Keep first-entry library navigation friendly on slower connections;
      // the corpus remains fully static while fetch concurrency stays bounded.
      const chunks = new Array(manifest.chunks.length);
      let nextChunk = 0;
      const loadNext = async () => {
        while (nextChunk < manifest.chunks.length) {
          const index = nextChunk++;
          const chunk = manifest.chunks[index];
          chunks[index] = await fetchJson(new URL(chunk.file, base), signal);
        }
      };
      await Promise.all(Array.from({ length: Math.min(6, manifest.chunks.length) }, () => loadNext()));
      const records = [];
      for (const chunk of chunks) {
        if (!chunk || !Array.isArray(chunk.records)) throw new Error('The motion library contains an invalid chunk');
        records.push(...chunk.records);
      }
      if (records.length !== Number(manifest.source?.uniqueMotions)) throw new Error('The motion library is incomplete');
      return { manifest, records };
    }).catch(error => {
      // A cancelled first load must be retryable when the user searches again.
      corpusPromise = null;
      throw error;
    });
  }
  return corpusPromise;
}

function compareDate(a, b, direction) {
  const yearA = String(a.year || '');
  const yearB = String(b.year || '');
  const missingA = yearA ? 0 : 1;
  const missingB = yearB ? 0 : 1;
  if (missingA !== missingB) return missingA - missingB;
  const year = yearA.localeCompare(yearB, undefined, { numeric: true });
  if (year) return direction * year;
  const date = String(a.start_date || '').localeCompare(String(b.start_date || ''));
  if (date) return direction * date;
  return String(a.id).localeCompare(String(b.id));
}

function compareRecords(a, b, sort) {
  if (sort === 'alphabetical') {
    const text = String(a.text || '').localeCompare(String(b.text || ''), undefined, { sensitivity: 'base' });
    return text || String(a.id).localeCompare(String(b.id));
  }
  return compareDate(a, b, sort === 'oldest' ? 1 : -1);
}

function matchesOccurrence(occurrence, options, omit = '') {
  if (omit !== 'kind' && options.kind !== 'all' && occurrence.kind !== options.kind) return false;
  if (omit !== 'q' && options.q && !String(occurrence.search || '').includes(options.q.toLocaleLowerCase())) return false;
  const fields = ['format', 'type', 'year', 'season', 'tournament', 'region', 'category'];
  for (const field of fields) {
    if (omit === field || !options[field]) continue;
    if (field === 'category') {
      if (!Array.isArray(occurrence.categories) || !occurrence.categories.includes(options[field])) return false;
    } else if (String(occurrence[field] || '') !== options[field]) return false;
  }
  return true;
}

function publicResult(record, representative) {
  const { occurrences, ...base } = record;
  return {
    ...base,
    id: representative.id,
    kind: representative.kind,
    type: representative.type,
    format: representative.format,
    season: representative.season,
    year: representative.year,
    tournament: representative.tournament,
    round: representative.round,
    region: representative.region,
    source: representative.source_url,
    sourceName: representative.source_name,
    originalUrl: representative.original_url,
    infoslide: representative.infoslide,
    categories: representative.categories,
    occurrences: occurrences.map(({ search, ...value }) => value),
  };
}

function facetValues(records, options, key) {
  const values = new Set();
  for (const record of records) for (const occurrence of record.occurrences) {
    if (!matchesOccurrence(occurrence, options, key)) continue;
    if (key === 'category') for (const value of occurrence.categories || []) if (value) values.add(String(value));
    else if (occurrence[key]) values.add(String(occurrence[key]));
  }
  return [...values].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base', numeric: key === 'year' || key === 'season' }));
}

function searchCorpus(records, rawOptions = {}) {
  const options = {
    q: clean(rawOptions.q, MAX_QUERY),
    kind: ['all', 'resolution', 'topic'].includes(rawOptions.kind) ? rawOptions.kind : 'all',
    format: clean(rawOptions.format),
    type: clean(rawOptions.type),
    year: clean(rawOptions.year),
    season: clean(rawOptions.season),
    tournament: clean(rawOptions.tournament),
    region: clean(rawOptions.region),
    category: clean(rawOptions.category),
    sort: ['newest', 'oldest', 'alphabetical'].includes(rawOptions.sort) ? rawOptions.sort : 'newest',
    limit: Math.max(1, Math.min(50, Number.isInteger(rawOptions.limit) ? rawOptions.limit : 20)),
    offset: Math.max(0, Math.min(1_000_000, Number.isInteger(rawOptions.offset) ? rawOptions.offset : 0)),
  };
  const matched = [];
  let totalRecords = 0;
  for (const record of records) {
    const matching = record.occurrences.filter(occurrence => matchesOccurrence(occurrence, options));
    if (!matching.length) continue;
    matching.sort((a, b) => compareDate(a, b, -1));
    matched.push({ record, representative: matching[0] });
    totalRecords += matching.length;
  }
  matched.sort((a, b) => compareRecords(a.representative, b.representative, options.sort));
  const page = matched.slice(options.offset, options.offset + options.limit);
  const facets = {
    type: facetValues(records, options, 'type'),
    format: facetValues(records, options, 'format'),
    season: facetValues(records, options, 'season'),
    tournament: facetValues(records, options, 'tournament'),
    region: facetValues(records, options, 'region'),
    year: facetValues(records, options, 'year'),
    category: facetValues(records, options, 'category'),
  };
  return {
    results: page.map(({ record, representative }) => publicResult(record, representative)),
    query: options.q,
    kind: options.kind,
    sort: options.sort,
    limit: options.limit,
    offset: options.offset,
    total: matched.length,
    totalRecords,
    hasMore: options.offset + page.length < matched.length,
    facets,
  };
}

async function runSearch(message) {
  if (activeJob) {
    activeJob.controller.abort();
    self.postMessage({ type: 'error', requestId: activeJob.requestId, error: { name: 'AbortError', message: 'Search was cancelled' } });
  }
  const controller = new AbortController();
  const job = { controller, requestId: message.requestId };
  activeJob = job;
  try {
    const { records } = await loadCorpus(message.manifestUrl, controller.signal);
    if (controller.signal.aborted) throw abortError();
    const result = searchCorpus(records, message.options);
    self.postMessage({ type: 'result', requestId: message.requestId, data: result });
  } catch (error) {
    self.postMessage({ type: 'error', requestId: message.requestId, error: { name: error.name, message: error.message || 'The motion library is temporarily unavailable.' } });
  } finally {
    if (activeJob === job) activeJob = null;
  }
}

self.onmessage = event => {
  const message = event.data || {};
  if (message.type === 'cancel') {
    if (activeJob && (message.requestId == null || message.requestId === activeJob.requestId)) activeJob.controller.abort();
    return;
  }
  if (message.type === 'search') runSearch(message);
};
