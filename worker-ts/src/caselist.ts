/** OpenCaseList search adapter.
 *
 * The upstream service is optional. A missing token is an intentional 503,
 * not an anonymous request, so the UI can distinguish configuration from an
 * empty search. The adapter keeps the endpoint configurable because hosted
 * OpenCaseList deployments can use different API origins.
 */

export const DEFAULT_OPENCASELIST_ENDPOINT = "https://opencaselist.com/api/search";
export const CASELIST_MAX_QUERY = 160;
export const CASELIST_MAX_LIMIT = 50;
export const CASELIST_MAX_BYTES = 512 * 1024;
export const CASELIST_TIMEOUT_MS = 5_000;

export interface CaseListItem {
  id: string;
  title: string;
  team?: string;
  school?: string;
  side?: string;
  format?: string;
  round?: string;
  url?: string;
  updatedAt?: string;
}

export interface CaseListSearchResponse {
  query: string;
  limit: number;
  results: CaseListItem[];
}

export interface CaseListFetchOptions {
  endpoint?: string;
  token?: string;
  fetcher?: typeof fetch;
  timeoutMs?: number;
  maxBytes?: number;
}

export interface CaseListEnvLike {
  CASELIST_TOKEN?: string;
  CASELIST_API_URL?: string;
}

export class OpenCaseListError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
    this.name = "OpenCaseListError";
  }
}

function cleanQuery(value: unknown): string {
  if (typeof value !== "string") return "";
  return value.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, CASELIST_MAX_QUERY);
}

function limitOf(value: unknown): number {
  if (typeof value !== "number" || !Number.isInteger(value)) return 20;
  return Math.max(1, Math.min(CASELIST_MAX_LIMIT, value));
}

function timeoutOf(value: number | undefined): number {
  return Math.max(250, Math.min(15_000, Number.isFinite(value) ? Number(value) : CASELIST_TIMEOUT_MS));
}

function bytesOf(value: number | undefined): number {
  return Math.max(1024, Math.min(CASELIST_MAX_BYTES, Number.isFinite(value) ? Number(value) : CASELIST_MAX_BYTES));
}

async function responseTextLimited(response: Response, maxBytes: number): Promise<string> {
  if (!response.body) {
    const text = await response.text();
    if (new TextEncoder().encode(text).byteLength > maxBytes) throw new OpenCaseListError(502, "OpenCaseList response exceeded size limit");
    return text;
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let bytes = 0;
  let output = "";
  try {
    while (true) {
      const part = await reader.read();
      if (part.done) break;
      bytes += part.value.byteLength;
      if (bytes > maxBytes) {
        await reader.cancel();
        throw new OpenCaseListError(502, "OpenCaseList response exceeded size limit");
      }
      output += decoder.decode(part.value, { stream: true });
    }
    return output + decoder.decode();
  } finally {
    reader.releaseLock();
  }
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function text(value: unknown): string | undefined {
  if (typeof value === "string" && value.trim()) return value.trim().slice(0, 2_000);
  if (typeof value === "number") return String(value);
  return undefined;
}

function publicHttpUrl(value: unknown): string | undefined {
  const raw = text(value);
  if (!raw) return undefined;
  try {
    const url = new URL(raw);
    return url.protocol === "https:" || url.protocol === "http:" ? url.href : undefined;
  } catch { return undefined; }
}

function resultArray(payload: unknown): unknown[] {
  if (Array.isArray(payload)) return payload;
  const record = asRecord(payload);
  for (const key of ["results", "cases", "data", "items", "hits"]) {
    if (Array.isArray(record[key])) return record[key] as unknown[];
  }
  const hits = asRecord(record.hits);
  if (Array.isArray(hits.hits)) return hits.hits as unknown[];
  return [];
}

/** Convert common OpenCaseList/Elastic-style records to a stable UI shape. */
export function normalizeCaseListResults(payload: unknown, limit = CASELIST_MAX_LIMIT): CaseListItem[] {
  const seen = new Set<string>();
  const output: CaseListItem[] = [];
  for (const entry of resultArray(payload)) {
    const record = asRecord(entry);
    const source = asRecord(record._source || record.source || record.case || record);
    const id = text(source.id || source.case_id || source.caseId || record._id || source.uuid);
    const title = text(source.title || source.name || source.case_name || source.caseName) || "Untitled case";
    const url = publicHttpUrl(source.url || source.link || source.permalink);
    const key = id || url || `${title.toLowerCase()}\u0000${text(source.team || source.school) || ""}`;
    if (seen.has(key)) continue;
    seen.add(key);
    output.push({
      id: key.slice(0, 200),
      title,
      team: text(source.team || source.team_name || source.teamName),
      school: text(source.school || source.institution),
      side: text(source.side),
      format: text(source.format || source.event),
      round: text(source.round || source.round_name || source.roundName),
      url,
      updatedAt: text(source.updated_at || source.updatedAt || source.modified),
    });
    if (output.length >= limit) break;
  }
  return output;
}

export class OpenCaseListSearch {
  private readonly endpoint: string;
  private readonly token?: string;
  private readonly fetcher: typeof fetch;
  private readonly timeoutMs: number;
  private readonly maxBytes: number;

  constructor(options: CaseListFetchOptions = {}) {
    this.endpoint = options.endpoint || DEFAULT_OPENCASELIST_ENDPOINT;
    this.token = options.token?.trim() || undefined;
    this.fetcher = options.fetcher || fetch;
    this.timeoutMs = timeoutOf(options.timeoutMs);
    this.maxBytes = bytesOf(options.maxBytes);
  }

  async search(rawQuery: string, rawLimit = 20): Promise<CaseListSearchResponse> {
    if (!this.token) throw new OpenCaseListError(503, "CASELIST_TOKEN is not configured");
    const query = cleanQuery(rawQuery);
    if (!query) throw new OpenCaseListError(400, "q is required");
    const limit = limitOf(rawLimit);
    let endpoint: URL;
    try { endpoint = new URL(this.endpoint); }
    catch { throw new OpenCaseListError(503, "OpenCaseList endpoint is invalid"); }
    if (endpoint.protocol !== "https:") {
      throw new OpenCaseListError(503, "OpenCaseList endpoint must use HTTPS");
    }
    endpoint.searchParams.set("q", query);
    endpoint.searchParams.set("limit", String(limit));
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    let response: Response;
    try {
      response = await this.fetcher(endpoint, {
        method: "GET",
        headers: { Accept: "application/json", Authorization: `Bearer ${this.token}` },
        signal: controller.signal,
      });
    } catch (error) {
      clearTimeout(timer);
      if (controller.signal.aborted) throw new OpenCaseListError(504, "OpenCaseList request timed out");
      throw new OpenCaseListError(502, `OpenCaseList request failed: ${error instanceof Error ? error.message : "unknown error"}`);
    }
    if (!response.ok) {
      clearTimeout(timer);
      throw new OpenCaseListError(502, `OpenCaseList returned HTTP ${response.status}`);
    }
    let payload: unknown;
    try { payload = JSON.parse(await responseTextLimited(response, this.maxBytes)); }
    catch (error) {
      if (error instanceof OpenCaseListError) throw error;
      throw new OpenCaseListError(502, "OpenCaseList returned invalid JSON");
    } finally { clearTimeout(timer); }
    return { query, limit, results: normalizeCaseListResults(payload, limit) };
  }
}

export function createCaseListSearchFromEnv(
  env: CaseListEnvLike,
  options: Omit<CaseListFetchOptions, "endpoint" | "token"> = {},
): OpenCaseListSearch {
  return new OpenCaseListSearch({ ...options, endpoint: env.CASELIST_API_URL, token: env.CASELIST_TOKEN });
}

/** Route hook for GET /api/caselist/search. */
export async function handleCaseListRequest(request: Request, search: OpenCaseListSearch): Promise<Response> {
  if (request.method !== "GET") return Response.json({ error: "Method not allowed" }, { status: 405 });
  const url = new URL(request.url);
  const rawLimit = url.searchParams.get("limit") || "20";
  if (!/^\d+$/.test(rawLimit) || Number(rawLimit) < 1 || Number(rawLimit) > CASELIST_MAX_LIMIT) {
    return Response.json({ error: "limit must be an integer between 1 and 50" }, { status: 400 });
  }
  try {
    return Response.json(await search.search(url.searchParams.get("q") || "", Number(rawLimit)));
  } catch (error) {
    if (error instanceof OpenCaseListError) return Response.json({ error: error.message }, { status: error.status });
    return Response.json({ error: "OpenCaseList is temporarily unavailable" }, { status: 502 });
  }
}
