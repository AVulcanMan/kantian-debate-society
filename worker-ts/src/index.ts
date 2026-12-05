import { authenticate, AuthenticationError, type AuthIdentity } from "./auth";
import type { Env } from "./env";
import { defaultGenerationHandler, GenerationUnavailableError, type GenerationHandler } from "./generation/runtime";
import { GoogleNewsRssEvidenceSearch, NewsApiEvidenceSearch } from "./generation/evidence";
import { handleLibraryRequest } from "./library";
import { createCaseListSearchFromEnv, handleCaseListRequest, type OpenCaseListSearch } from "./caselist";
import { createDrillServiceFromEnv, handleDrillRequest, type DrillService } from "./drills";
import { isWorkersAILimitError } from "./generation/workers-ai";
import { handleTabroomRequest, tabroomOptionsFromEnv, type TabroomRouteOptions } from "./tabroom";
import {
  canonicalCacheKey,
  QuotaExceededError,
  StorageConfigurationError,
  storeForEnv,
  type GenerationStore,
} from "./repository";

const GENERATION_KINDS = new Set(["motion", "round_set", "ld_framework", "pf_brief", "bill", "resolution"]);
const MAX_BODY_BYTES = 64 * 1024;

interface WorkerOptions {
  store?: GenerationStore;
  generate?: GenerationHandler;
  caseList?: OpenCaseListSearch;
  drills?: DrillService;
  /** Optional wiring for the independently deployable Tabroom module. */
  tabroom?: TabroomRouteOptions;
}

function json(data: unknown, status = 200, headers: HeadersInit = {}): Response {
  const responseHeaders = new Headers(headers);
  responseHeaders.set("Content-Type", "application/json; charset=utf-8");
  return new Response(JSON.stringify(data), {
    status,
    headers: responseHeaders,
  });
}

function withSecurityHeaders(response: Response, request: Request): Response {
  const headers = new Headers(response.headers);
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("X-Frame-Options", "DENY");
  headers.set("Referrer-Policy", "strict-origin-when-cross-origin");
  headers.set("Permissions-Policy", "camera=(), microphone=(self), geolocation=()");
  headers.set("Content-Security-Policy", "default-src 'self'; connect-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'");
  if (new URL(request.url).protocol === "https:") headers.set("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

async function bodyObject(request: Request): Promise<Record<string, unknown>> {
  const declared = Number(request.headers.get("Content-Length") || 0);
  if (declared > MAX_BODY_BYTES) throw new HttpError(413, "Request body is too large");
  const body = await request.arrayBuffer();
  if (body.byteLength > MAX_BODY_BYTES) throw new HttpError(413, "Request body is too large");
  let parsed: unknown;
  try { parsed = JSON.parse(new TextDecoder().decode(body)); } catch { throw new HttpError(400, "Request body must be valid JSON"); }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new HttpError(400, "Request body must be an object");
  return parsed as Record<string, unknown>;
}

class HttpError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

async function identity(request: Request, env: Env, context: ExecutionContext): Promise<AuthIdentity> {
  try { return await authenticate(request, env, context); }
  catch (error) {
    if (error instanceof AuthenticationError) throw new HttpError(401, error.message);
    throw new HttpError(401, "Authentication failed");
  }
}

function generationInput(body: Record<string, unknown>): { kind: string; input: Record<string, unknown>; fresh: boolean } {
  const kind = typeof body.kind === "string" ? body.kind.trim().toLowerCase() : "";
  if (!GENERATION_KINDS.has(kind)) throw new HttpError(400, "kind is not supported");
  if (!body.input || typeof body.input !== "object" || Array.isArray(body.input)) throw new HttpError(400, "input must be an object");
  if (body.fresh !== undefined && typeof body.fresh !== "boolean") throw new HttpError(400, "fresh must be boolean");
  const input = body.input as Record<string, unknown>;
  if (input.n !== undefined && (typeof input.n !== "number" || !Number.isInteger(input.n) || input.n < 1 || input.n > 10)) {
    throw new HttpError(400, "input.n must be an integer between 1 and 10");
  }
  for (const field of ["theme", "resolution", "format", "type"]) {
    if (input[field] !== undefined && (typeof input[field] !== "string" || input[field].length > 4096)) {
      throw new HttpError(400, `${field} must be a string of at most 4096 characters`);
    }
  }
  if (kind === "motion" && input.type !== undefined && !["policy", "value", "fact"].includes(String(input.type).trim().toLowerCase())) {
    throw new HttpError(400, "motion input.type must be policy, value, or fact");
  }
  if (input.evidenceLimit !== undefined && (typeof input.evidenceLimit !== "number" || !Number.isInteger(input.evidenceLimit) || input.evidenceLimit < 1 || input.evidenceLimit > 25)) {
    throw new HttpError(400, "input.evidenceLimit must be an integer between 1 and 25");
  }
  if (input.useEvidence !== undefined && typeof input.useEvidence !== "boolean") {
    throw new HttpError(400, "input.useEvidence must be boolean");
  }
  return { kind, input, fresh: body.fresh === true };
}

function retryAfterSeconds(): number {
  const now = new Date();
  const tomorrow = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1));
  return Math.max(1, Math.ceil((tomorrow.getTime() - now.getTime()) / 1000));
}

async function api(request: Request, env: Env, options: WorkerOptions, context: ExecutionContext): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname;
  if (path === "/__health" || path === "/api/health") {
    return json({ ok: true, service: "kantian-debate-society", storage: Boolean(env.KDS_DB), cache: Boolean(env.GENERATION_CACHE), ai: Boolean(env.AI) });
  }
  // Handle preflight before authentication (browsers do not send credentials
  // on OPTIONS); the actual request still goes through the trusted auth layer.
  if (path.startsWith("/tabroom")) {
    const tabroom = options.tabroom || tabroomOptionsFromEnv(env);
    if (!tabroom) throw new HttpError(503, "Tabroom integration is not configured");
    const tabroomUser = request.method === "OPTIONS" ? null : await identity(request, env, context);
    const tabroomResponse = await handleTabroomRequest(request, tabroom, tabroomUser);
    if (tabroomResponse) return tabroomResponse;
  }
  // Public motion practice has one shared, strictly capped allowance. No user
  // history or personal integration is exposed through this endpoint.
  const publicMotions = path === "/api/motions" && request.method === "POST";
  const user = publicMotions ? { id: "public-motion-library" } : await identity(request, env, context);
  if (path === "/api/library" || path === "/api/library/search") {
    if (!env.KDS_DB) throw new StorageConfigurationError("KDS_DB binding is required for library search");
    return handleLibraryRequest(request, env.KDS_DB);
  }
  if (path === "/api/caselist/search") {
    const search = options.caseList || createCaseListSearchFromEnv(env);
    return handleCaseListRequest(request, search);
  }
  if (path === "/api/drills/refutation" || path === "/api/drills/grade") {
    const service = options.drills || createDrillServiceFromEnv(env);
    let drillStore: GenerationStore;
    try { drillStore = options.store || storeForEnv(env); }
    catch (error) { throw error instanceof StorageConfigurationError ? error : new StorageConfigurationError("Storage is unavailable"); }
    return handleDrillRequest(request, service, {
      store: drillStore,
      userId: user.id,
      email: user.email,
      name: user.name,
      promptVersion: env.PROMPT_VERSION,
    });
  }
  if (path === "/api/evidence/search" && request.method === "GET") {
    const query = url.searchParams.get("q")?.trim().replace(/\s+/g, " ") || "";
    const rawLimit = url.searchParams.get("limit") || "10";
    const provider = (url.searchParams.get("provider") || "google").trim().toLowerCase();
    if (!query || query.length > 256 || /[\u0000-\u001f\u007f]/.test(query)) throw new HttpError(400, "q must be 1-256 safe characters");
    if (!/^\d+$/.test(rawLimit) || Number(rawLimit) < 1 || Number(rawLimit) > 25) throw new HttpError(400, "limit must be an integer between 1 and 25");
    if (provider !== "google" && provider !== "newsapi") throw new HttpError(400, "provider must be google or newsapi");
    if (!env.EVIDENCE_CACHE && env.APP_ENV !== "test" && env.APP_ENV !== "development") {
      throw new StorageConfigurationError("EVIDENCE_CACHE binding is required");
    }
    const limit = Number(rawLimit);
    const { key } = await canonicalCacheKey("evidence", { provider, query, limit }, env.PROMPT_VERSION || "resources-v1");
    const cached = env.EVIDENCE_CACHE
      ? await env.EVIDENCE_CACHE.get(`evidence:v1:${key}`, "json") as { results?: unknown[]; query?: string; provider?: string; fetchedAt?: number } | null
      : null;
    if (cached?.results) return json({ ...cached, cached: true });
    let articles;
    try {
      if (provider === "newsapi") {
        if (!env.NEWSAPI_API_KEY) throw new GenerationUnavailableError();
        articles = await new NewsApiEvidenceSearch({ apiKey: env.NEWSAPI_API_KEY }).search(query, limit);
      } else {
        // The endpoint is fixed inside the adapter; no user-supplied URL can
        // turn this search into an SSRF primitive.
        articles = await new GoogleNewsRssEvidenceSearch().search(query, limit);
      }
    } catch (error) {
      if (error instanceof GenerationUnavailableError) throw error;
      throw new HttpError(502, "Evidence provider unavailable");
    }
    const payload = { query, provider, results: articles, fetchedAt: Date.now() };
    if (env.EVIDENCE_CACHE) {
      await env.EVIDENCE_CACHE.put(`evidence:v1:${key}`, JSON.stringify(payload), { expirationTtl: 6 * 60 * 60 });
    }
    return json({ ...payload, cached: false });
  }
  let store: GenerationStore;
  try { store = options.store || storeForEnv(env); }
  catch (error) { throw error instanceof StorageConfigurationError ? error : new StorageConfigurationError("Storage is unavailable"); }

  if (path === "/api/auth/me" && request.method === "GET") {
    await store.ensureUser(user.id, user.email, user.name);
    return json({ user, quota: await store.quota(user.id) });
  }
  if (path === "/api/quota" && request.method === "GET") return json(await store.quota(user.id));
  if (path === "/api/history" && request.method === "GET") {
    const limitRaw = url.searchParams.get("limit") || "50";
    const offsetRaw = url.searchParams.get("offset") || "0";
    if (!/^\d+$/.test(limitRaw) || !/^\d+$/.test(offsetRaw)) throw new HttpError(400, "limit and offset must be integers");
    const limit = Number(limitRaw), offset = Number(offsetRaw);
    if (limit < 1 || limit > 100 || offset > 1_000_000) throw new HttpError(400, "history pagination is out of range");
    return json({ artifacts: await store.listArtifacts(user.id, limit, offset) });
  }
  const artifactMatch = path.match(/^\/api\/history\/([^/]+)$/);
  if (artifactMatch && request.method === "GET") {
    const artifact = await store.getArtifact(user.id, artifactMatch[1]);
    if (!artifact) throw new HttpError(404, "Artifact not found");
    return json(artifact);
  }
  if ((path === "/api/generations" || publicMotions) && request.method === "POST") {
    const body = await bodyObject(request);
    const { kind, input, fresh } = generationInput(body);
    if (publicMotions && kind !== "motion" && kind !== "round_set") throw new HttpError(400, "Public generation supports motion and round_set only");
    if (publicMotions) input.useEvidence = false;
    const { key: cacheKey, inputHash } = await canonicalCacheKey(kind, input, env.PROMPT_VERSION || "resources-v1");
    if (!fresh) {
      const cached = await store.cacheGet(cacheKey);
      if (cached !== null) {
        if (publicMotions) return json({ result: cached, cached: true, artifactIds: [] });
        const reservation = await store.recordCacheHit({ userId: user.id, email: user.email, name: user.name, kind, inputHash, cacheKey });
        const artifactId = await store.saveArtifact(reservation, cached, input);
        return json({ result: cached, cached: true, artifactIds: [artifactId] });
      }
    }
    let reservation;
    try {
      reservation = await store.reserveGeneration({ userId: user.id, email: user.email, name: user.name, kind, inputHash, cacheKey, fresh });
    } catch (error) {
      if (error instanceof QuotaExceededError) throw new HttpError(429, error.message);
      throw error;
    }
    const handler = options.generate || defaultGenerationHandler;
    try {
      const result = await handler({ kind, input, requestId: reservation.requestId }, env);
      await store.completeGeneration(reservation);
      const artifactId = await store.saveArtifact(reservation, result, input);
      await store.cachePut(cacheKey, result, ["motion", "round_set"].includes(kind) ? {} : { ttlSeconds: 86400 });
      return json({ result, cached: false, artifactIds: [artifactId] });
    } catch (error) {
      await store.failGeneration(reservation, error instanceof Error ? error.name : "generation_error");
      if (error instanceof GenerationUnavailableError) throw error;
      if (isWorkersAILimitError(error)) throw new HttpError(429, "Daily AI generation limit reached");
      throw new HttpError(502, "Generation provider failed");
    }
  }
  throw new HttpError(404, "Not found");
}

async function fetchStatic(request: Request, env: Env): Promise<Response> {
  if (env.ASSETS) {
    const asset = await env.ASSETS.fetch(request);
    if (asset.status !== 404) return asset;
  }
  if (request.method !== "GET") return json({ error: "Not found" }, 404);
  return new Response(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Kantian Debate Society</title></head><body><main><h1>Kantian Debate Society</h1><p>Reason. Inquiry. Disputation.</p><p>Use the authenticated API at <code>/api/history</code> and <code>/api/generations</code>.</p></main></body></html>`, { headers: { "Content-Type": "text/html; charset=utf-8" } });
}

export function createApp(options: WorkerOptions = {}) {
  return {
    async fetch(request: Request, env: Env, context: ExecutionContext): Promise<Response> {
      try {
        const response = new URL(request.url).pathname.startsWith("/api/") || new URL(request.url).pathname.startsWith("/tabroom/") || new URL(request.url).pathname === "/__health"
          ? await api(request, env, options, context)
          : await fetchStatic(request, env);
        return withSecurityHeaders(response, request);
      } catch (error) {
        if (error instanceof HttpError) {
          const headers = new Headers(error.status === 401 ? { "WWW-Authenticate": "Bearer" } : {});
          if (error.status === 429) headers.set("Retry-After", String(retryAfterSeconds()));
          return withSecurityHeaders(json({ error: error.message }, error.status, headers), request);
        }
        if (error instanceof StorageConfigurationError) return withSecurityHeaders(json({ error: error.message }, 503), request);
        if (error instanceof GenerationUnavailableError) return withSecurityHeaders(json({ error: error.message }, 503), request);
        return withSecurityHeaders(json({ error: "Internal Worker error" }, 500), request);
      }
    },
  };
}

const app = createApp();
export default app;

