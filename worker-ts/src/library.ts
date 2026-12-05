/**
 * D1-backed resolution/topic search.
 *
 * The library is intentionally a small, local corpus browser. Search values
 * are always bound parameters; table and column names are selected from the
 * closed allow-lists below. The response retains the original search shape
 * while adding stable sorting, honest limit+1 pagination, and optional
 * filter facets.
 */

export type LibraryKind = "resolution" | "topic";
export type LibrarySort = "newest" | "oldest" | "alphabetical";

export interface LibraryItem {
  id: number;
  text: string;
  kind: LibraryKind;
  type?: string | null;
  format?: string | null;
  class?: string | null;
  confidence?: string | null;
  season?: string | null;
  tournament?: string | null;
  region?: string | null;
  year?: string | null;
  source?: string | null;
  startDate?: string | null;
  endDate?: string | null;
  tags?: string | null;
  needsReview?: boolean;
}

export interface LibraryFacetValues {
  type: string[];
  format: string[];
  season: string[];
  tournament: string[];
  region: string[];
  year: string[];
}

export interface LibrarySearchOptions {
  q?: string;
  kind?: LibraryKind;
  /** For resolutions this is class; for topics it is a format alias. */
  type?: string;
  format?: string;
  year?: string;
  season?: string;
  tournament?: string;
  region?: string;
  sort?: LibrarySort;
  limit?: number;
  offset?: number;
  facets?: boolean;
}

export interface LibrarySearchResponse {
  results: LibraryItem[];
  query: string;
  kind: LibraryKind;
  limit: number;
  offset: number;
  hasMore: boolean;
  sort: LibrarySort;
  facets?: LibraryFacetValues;
}

export interface D1StatementLike {
  bind(...values: unknown[]): D1StatementLike;
  all<T = Record<string, unknown>>(): Promise<{ results?: T[] }>;
}

export interface D1Like {
  prepare(sql: string): D1StatementLike;
}

export class LibraryRequestError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
    this.name = "LibraryRequestError";
  }
}

export const LIBRARY_MAX_QUERY = 120;
export const LIBRARY_MAX_LIMIT = 50;
export const LIBRARY_MAX_OFFSET = 10_000;
const LIBRARY_MAX_FILTER = 80;

export function normalizeLibraryQuery(value: unknown): string {
  if (typeof value !== "string") return "";
  return value.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, LIBRARY_MAX_QUERY);
}

export function clampLibraryLimit(value: unknown, fallback = 20): number {
  if (typeof value !== "number" || !Number.isInteger(value)) return fallback;
  return Math.max(1, Math.min(LIBRARY_MAX_LIMIT, value));
}

export function clampLibraryOffset(value: unknown): number {
  if (typeof value !== "number" || !Number.isInteger(value)) return 0;
  return Math.max(0, Math.min(LIBRARY_MAX_OFFSET, value));
}

function kindFrom(value: unknown): LibraryKind {
  if (value === "topic") return "topic";
  if (value === "resolution" || value === undefined || value === "") return "resolution";
  throw new LibraryRequestError(400, "kind must be resolution or topic");
}

function sortFrom(value: unknown): LibrarySort {
  if (value === undefined || value === "" || value === "newest") return "newest";
  if (value === "oldest") return "oldest";
  if (value === "alphabetical" || value === "title") return "alphabetical";
  throw new LibraryRequestError(400, "sort must be newest, oldest, or alphabetical");
}

function safeFilter(value: unknown): string {
  if (typeof value !== "string") return "";
  return value.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, LIBRARY_MAX_FILTER);
}

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, "\\$&");
}

function textValue(value: unknown): string | null {
  return value == null ? null : String(value);
}

function rowToItem(row: Record<string, unknown>, kind: LibraryKind): LibraryItem {
  const type = textValue(row.type);
  const format = textValue(row.format) || (kind === "topic" ? type : null);
  const classification = textValue(row.class) || (kind === "resolution" ? type : null);
  return {
    id: Number(row.id),
    text: row.text == null ? "" : String(row.text),
    kind,
    type,
    format,
    class: classification,
    confidence: textValue(row.confidence),
    season: textValue(row.season),
    tournament: textValue(row.tournament),
    region: textValue(row.region),
    year: textValue(row.year),
    source: textValue(row.source),
    startDate: textValue(row.start_date),
    endDate: textValue(row.end_date),
    tags: textValue(row.tags),
    needsReview: row.needs_review == null ? undefined : Boolean(Number(row.needs_review)),
  };
}

interface QueryPlan {
  kind: LibraryKind;
  table: "resolutions" | "topics";
  fields: string;
  conditions: string[];
  values: unknown[];
}

function queryPlan(kind: LibraryKind, options: LibrarySearchOptions): QueryPlan {
  const table = kind === "topic" ? "topics" : "resolutions";
  const fields = kind === "topic"
    ? "id, text, format AS type, format, year, season, class, confidence, tags, source"
    : "id, text, class AS type, class, confidence, season, tournament, region, start_date, end_date, tags, needs_review";
  const conditions: string[] = [];
  const values: unknown[] = [];
  const query = normalizeLibraryQuery(options.q);

  if (query) {
    // Provenance is deliberately part of the search surface. Keep this list
    // aligned with the selected table's real schema; resolutions have no
    // source column and topics have no tournament/region columns.
    const searchable = kind === "topic"
      ? "COALESCE(text, '') || ' ' || COALESCE(format, '') || ' ' || COALESCE(year, '') || ' ' || COALESCE(season, '') || ' ' || COALESCE(class, '') || ' ' || COALESCE(confidence, '') || ' ' || COALESCE(tags, '') || ' ' || COALESCE(source, '')"
      : "COALESCE(text, '') || ' ' || COALESCE(class, '') || ' ' || COALESCE(confidence, '') || ' ' || COALESCE(season, '') || ' ' || COALESCE(tournament, '') || ' ' || COALESCE(region, '') || ' ' || COALESCE(start_date, '') || ' ' || COALESCE(end_date, '') || ' ' || COALESCE(tags, '')";
    conditions.push(`(${searchable}) COLLATE NOCASE LIKE ? ESCAPE '\\'`);
    values.push(`%${escapeLike(query)}%`);
  }

  if (kind === "topic") {
    const format = safeFilter(options.format) || safeFilter(options.type);
    if (format) { conditions.push("format = ?"); values.push(format); }
    const year = safeFilter(options.year);
    if (year) { conditions.push("year = ?"); values.push(year); }
    // Topics have a season column in the existing schema. Supporting it is
    // useful for local corpora while remaining backwards-compatible.
    const season = safeFilter(options.season);
    if (season) { conditions.push("season = ?"); values.push(season); }
  } else {
    const type = safeFilter(options.type);
    if (type) { conditions.push("class = ?"); values.push(type); }
    const season = safeFilter(options.season);
    if (season) { conditions.push("season = ?"); values.push(season); }
    const tournament = safeFilter(options.tournament);
    if (tournament) { conditions.push("tournament = ?"); values.push(tournament); }
    const region = safeFilter(options.region);
    if (region) { conditions.push("region = ?"); values.push(region); }
  }

  return { kind, table, fields, conditions, values };
}

function whereClause(conditions: readonly string[]): string {
  return conditions.length ? ` WHERE ${conditions.join(" AND ")}` : "";
}

/** Convert common ISO and M/D/YYYY dates into a sortable YYYY-MM-DD value. */
function normalizedDateExpression(column: "start_date" | "end_date"): string {
  const firstSlash = `instr(${column}, '/')`;
  const remainder = `substr(${column}, ${firstSlash} + 1)`;
  const secondSlash = `instr(${remainder}, '/')`;
  return `(CASE
    WHEN ${column} GLOB '[0-9][0-9][0-9][0-9]-*' THEN substr(${column}, 1, 10)
    WHEN ${firstSlash} > 0 AND ${secondSlash} > 0 THEN printf('%04d-%02d-%02d',
      CAST(substr(${column}, ${firstSlash} + ${secondSlash} + 1) AS INTEGER),
      CAST(substr(${column}, 1, ${firstSlash} - 1) AS INTEGER),
      CAST(substr(${column}, ${firstSlash} + 1, ${secondSlash} - 1) AS INTEGER))
    ELSE COALESCE(${column}, '')
  END)`;
}

function sortClause(kind: LibraryKind, sort: LibrarySort): string {
  if (sort === "alphabetical") return "ORDER BY text COLLATE NOCASE ASC, id ASC";
  if (kind === "topic") {
    const year = "COALESCE(year, season, '')";
    return sort === "newest"
      ? `ORDER BY CAST(substr(${year}, 1, 4) AS INTEGER) DESC, ${year} DESC, id DESC`
      : `ORDER BY CAST(substr(${year}, 1, 4) AS INTEGER) ASC, ${year} ASC, id ASC`;
  }
  const start = normalizedDateExpression("start_date");
  const end = normalizedDateExpression("end_date");
  const date = `(CASE WHEN NULLIF(start_date, '') IS NOT NULL THEN ${start} WHEN NULLIF(end_date, '') IS NOT NULL THEN ${end} ELSE COALESCE(season, '') END)`;
  const seasonYear = `(CASE WHEN COALESCE(season, '') GLOB '[0-9][0-9][0-9][0-9]*' THEN CAST(substr(season, 1, 4) AS INTEGER) ELSE CAST(substr(${date}, 1, 4) AS INTEGER) END)`;
  // Season is the most trustworthy recency signal in the imported corpus;
  // dates are a secondary tie-breaker because historical source rows contain
  // a few inconsistent dates. IDs make every final tie deterministic.
  return sort === "newest"
    ? `ORDER BY ${seasonYear} DESC, ${date} DESC, id DESC`
    : `ORDER BY ${seasonYear} ASC, ${date} ASC, id ASC`;
}

const EMPTY_FACETS = (): LibraryFacetValues => ({
  type: [],
  format: [],
  season: [],
  tournament: [],
  region: [],
  year: [],
});

const FACET_COLUMNS: Record<keyof LibraryFacetValues, "class" | "format" | "season" | "tournament" | "region" | "year"> = {
  type: "class",
  format: "format",
  season: "season",
  tournament: "tournament",
  region: "region",
  year: "year",
};

async function facetValues(
  db: D1Like,
  plan: QueryPlan,
  column: "class" | "format" | "season" | "tournament" | "region" | "year",
): Promise<string[]> {
  // The field/column pair is closed above; only filter values are bound.
  // Omit the facet's own equality condition so a selected value does not
  // make the other choices disappear from the filter menu. Keep q and the
  // other active filters in place.
  const conditions: string[] = [];
  const values: unknown[] = [];
  let valueIndex = 0;
  for (const condition of plan.conditions) {
    const parameterCount = (condition.match(/\?/g) || []).length;
    if (condition === `${column} = ?`) {
      valueIndex += parameterCount;
      continue;
    }
    conditions.push(condition);
    values.push(...plan.values.slice(valueIndex, valueIndex + parameterCount));
    valueIndex += parameterCount;
  }
  const facetConditions = [...conditions, `${column} IS NOT NULL`, `TRIM(${column}) <> ''`];
  const sql = `SELECT DISTINCT ${column} AS value FROM ${plan.table}${whereClause(facetConditions)} ORDER BY ${column} COLLATE NOCASE ASC`;
  const result = await db.prepare(sql).bind(...values).all<Record<string, unknown>>();
  return (result.results || [])
    .map((row) => textValue(row.value))
    .filter((value): value is string => Boolean(value));
}

async function loadFacets(db: D1Like, plan: QueryPlan): Promise<LibraryFacetValues> {
  const facets = EMPTY_FACETS();
  const fields: (keyof LibraryFacetValues)[] = plan.kind === "topic"
    ? ["type", "format", "year", "season"]
    : ["type", "season", "tournament", "region"];
  const resolved = new Map<string, string[]>();
  for (const field of fields) {
    const column = FACET_COLUMNS[field];
    const values = resolved.get(column) || await facetValues(db, plan, column);
    resolved.set(column, values);
    facets[field] = values;
  }
  // type is the backwards-compatible alias for topic format.
  if (plan.kind === "topic") facets.type = facets.format;
  return facets;
}

/** Query the imported D1 corpus. No count query is issued: pagination uses limit+1. */
export async function searchLibrary(
  db: D1Like,
  options: LibrarySearchOptions = {},
): Promise<LibrarySearchResponse> {
  const kind = kindFrom(options.kind);
  const sort = sortFrom(options.sort);
  const limit = clampLibraryLimit(options.limit);
  const offset = clampLibraryOffset(options.offset);
  // Do not let a client walk past the bounded offset window and then receive
  // the same clamped page forever. Near the cap, return only the remaining
  // bounded rows and mark the page terminal.
  const pageLimit = Math.min(limit, Math.max(0, LIBRARY_MAX_OFFSET - offset));
  const plan = queryPlan(kind, options);
  const sql = `SELECT ${plan.fields} FROM ${plan.table}${whereClause(plan.conditions)} ${sortClause(kind, sort)} LIMIT ? OFFSET ?`;
  const result = await db.prepare(sql).bind(...plan.values, pageLimit + 1, offset).all<Record<string, unknown>>();
  const rows = result.results || [];
  const hasMore = offset + pageLimit < LIBRARY_MAX_OFFSET && rows.length > pageLimit;
  const response: LibrarySearchResponse = {
    results: rows.slice(0, pageLimit).map((row) => rowToItem(row, kind)),
    query: normalizeLibraryQuery(options.q),
    kind,
    limit,
    offset,
    hasMore,
    sort,
  };
  if (options.facets) response.facets = await loadFacets(db, plan);
  return response;
}

function parseUnsignedInteger(raw: string | null, name: string): number | undefined {
  if (raw === null) return undefined;
  if (!/^\d+$/.test(raw)) throw new LibraryRequestError(400, `${name} must be an integer`);
  const parsed = Number(raw);
  // Large digit strings are safely reduced by the normal max cap. This keeps
  // pagination bounded without allowing Infinity or NaN into D1 bindings.
  return Number.isSafeInteger(parsed) ? parsed : Number.MAX_SAFE_INTEGER;
}

/** Route hook for GET /api/library (or /api/library/search). */
export async function handleLibraryRequest(request: Request, db: D1Like): Promise<Response> {
  if (request.method !== "GET") return Response.json({ error: "Method not allowed" }, { status: 405 });
  const url = new URL(request.url);
  try {
    const limit = parseUnsignedInteger(url.searchParams.get("limit"), "limit");
    const offset = parseUnsignedInteger(url.searchParams.get("offset"), "offset");
    const rawFacets = url.searchParams.get("facets");
    const facets = rawFacets === "1" || rawFacets === "true";
    const response = await searchLibrary(db, {
      q: url.searchParams.get("q") || "",
      kind: (url.searchParams.get("kind") || "resolution") as LibraryKind,
      type: url.searchParams.get("type") || "",
      format: url.searchParams.get("format") || "",
      year: url.searchParams.get("year") || "",
      season: url.searchParams.get("season") || "",
      tournament: url.searchParams.get("tournament") || "",
      region: url.searchParams.get("region") || "",
      sort: (url.searchParams.get("sort") || "newest") as LibrarySort,
      limit,
      offset,
      facets,
    });
    return Response.json(response, { headers: { "Cache-Control": "private, max-age=30" } });
  } catch (error) {
    if (error instanceof LibraryRequestError) return Response.json({ error: error.message }, { status: error.status });
    return Response.json({ error: "Library is temporarily unavailable" }, { status: 503 });
  }
}
