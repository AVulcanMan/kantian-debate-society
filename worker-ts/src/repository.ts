import type { Env } from "./env";

export const DAILY_GENERATION_LIMIT = 10;
export const MAX_GLOBAL_DAILY_GENERATION_LIMIT = 10;
export const DEFAULT_PROMPT_VERSION = "resources-v1";

export interface Artifact {
  id: string;
  requestId: string;
  userId: string;
  kind: string;
  title: string | null;
  payload: unknown;
  input: unknown;
  createdAt: number;
}

export interface Reservation {
  requestId: string;
  userId: string;
  periodStart: string;
  cacheKey: string;
  kind: string;
}

export interface QuotaSnapshot {
  periodStart: string;
  used: number;
  limit: number;
  remaining: number;
  globalUsed?: number;
  globalLimit?: number;
}

/** Optional expiry for cache families that intentionally need freshness.  A
 * missing value is deliberate: generated library material is reusable until
 * its prompt version changes, while callers that need a freshness window can
 * opt into one without changing the cache key contract. */
export interface CachePutOptions {
  ttlSeconds?: number;
}

export class QuotaExceededError extends Error {
  constructor() {
    super("Daily generation limit reached");
    this.name = "QuotaExceededError";
  }
}

export class StorageConfigurationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "StorageConfigurationError";
  }
}

export interface GenerationStore {
  ensureUser(userId: string, email?: string, name?: string): Promise<void>;
  reserveGeneration(args: {
    userId: string;
    email?: string;
    name?: string;
    kind: string;
    inputHash: string;
    cacheKey: string;
    fresh: boolean;
  }): Promise<Reservation>;
  recordCacheHit(args: {
    userId: string;
    email?: string;
    name?: string;
    kind: string;
    inputHash: string;
    cacheKey: string;
  }): Promise<Reservation>;
  completeGeneration(reservation: Reservation): Promise<void>;
  failGeneration(reservation: Reservation, code: string): Promise<void>;
  saveArtifact(reservation: Reservation, result: unknown, input: unknown): Promise<string>;
  listArtifacts(userId: string, limit: number, offset: number): Promise<Artifact[]>;
  getArtifact(userId: string, artifactId: string): Promise<Artifact | null>;
  quota(userId: string): Promise<QuotaSnapshot>;
  cacheGet(cacheKey: string): Promise<unknown | null>;
  cachePut(cacheKey: string, result: unknown, options?: CachePutOptions): Promise<void>;
}

function utcPeriodStart(now = new Date()): string {
  return now.toISOString().slice(0, 10);
}

function changes(result: D1Result<unknown>): number {
  return result.meta?.changes || result.meta?.rows_written || 0;
}

function rowResults<T>(result: D1Result<T>): T[] {
  return result.results || [];
}

function titleFor(result: unknown): string | null {
  if (!result || typeof result !== "object") return null;
  const value = result as Record<string, unknown>;
  for (const candidate of Object.values(value)) {
    if (Array.isArray(candidate) && candidate.length && candidate[0] && typeof candidate[0] === "object") {
      const item = candidate[0] as Record<string, unknown>;
      const title = item.title || item.motion;
      if (title) return String(title).slice(0, 500);
    }
    if (candidate && typeof candidate === "object" && "resolution" in candidate) {
      return String((candidate as Record<string, unknown>).resolution || "").slice(0, 500) || null;
    }
  }
  return null;
}

export class D1GenerationStore implements GenerationStore {
  private readonly globalLimit: number;

  constructor(
    private readonly db: D1Database,
    private readonly generationCache: KVNamespace,
    private readonly promptVersion = DEFAULT_PROMPT_VERSION,
    globalLimit = MAX_GLOBAL_DAILY_GENERATION_LIMIT,
  ) {
    this.globalLimit = normalizeGlobalLimit(globalLimit);
  }

  async ensureUser(userId: string, email?: string, name?: string): Promise<void> {
    const now = Math.floor(Date.now() / 1000);
    await this.db.prepare(
      `INSERT INTO users(id, email, display_name, created_at, last_seen_at)
       VALUES(?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET email=excluded.email,
       display_name=COALESCE(excluded.display_name, users.display_name),
       last_seen_at=excluded.last_seen_at`,
    ).bind(userId, email || null, name || null, now, now).run();
  }

  async reserveGeneration(args: {
    userId: string; email?: string; name?: string; kind: string;
    inputHash: string; cacheKey: string; fresh: boolean;
  }): Promise<Reservation> {
    await this.ensureUser(args.userId, args.email, args.name);
    const periodStart = utcPeriodStart();
    const requestId = crypto.randomUUID();
    const now = Math.floor(Date.now() / 1000);
    const results = await this.db.batch([
      this.db.prepare(
        `INSERT INTO usage_buckets(user_id, period_start, used, max_generations)
         VALUES(?, ?, 0, ?) ON CONFLICT(user_id, period_start) DO NOTHING`,
      ).bind(args.userId, periodStart, DAILY_GENERATION_LIMIT),
      this.db.prepare(
        `INSERT INTO global_usage_buckets(period_start, used, max_generations)
         VALUES(?, 0, ?)
         ON CONFLICT(period_start) DO UPDATE SET max_generations =
           MIN(global_usage_buckets.max_generations, excluded.max_generations)`,
      ).bind(periodStart, this.globalLimit),
      this.db.prepare(
        `INSERT INTO generation_requests(
           id, user_id, period_start, kind, input_hash, cache_key, fresh,
           status, prompt_version, created_at)
         SELECT ?, ?, ?, ?, ?, ?, ?, 'reserved', ?, ?
         WHERE EXISTS (
           SELECT 1 FROM usage_buckets WHERE user_id=? AND period_start=?
           AND used < max_generations
           AND EXISTS (
             SELECT 1 FROM global_usage_buckets
             WHERE period_start=? AND used < max_generations
           )
         )`,
      ).bind(requestId, args.userId, periodStart, args.kind, args.inputHash, args.cacheKey,
        args.fresh ? 1 : 0, this.promptVersion, now, args.userId, periodStart, periodStart),
      this.db.prepare(
        `UPDATE usage_buckets SET used=used+1
         WHERE user_id=? AND period_start=? AND used < max_generations
         AND EXISTS (
           SELECT 1 FROM generation_requests
           WHERE id=? AND user_id=? AND period_start=? AND status='reserved'
         )`,
      ).bind(args.userId, periodStart, requestId, args.userId, periodStart),
      this.db.prepare(
        `UPDATE global_usage_buckets SET used=used+1
         WHERE period_start=? AND used < max_generations
         AND EXISTS (
           SELECT 1 FROM generation_requests
           WHERE id=? AND user_id=? AND period_start=? AND status='reserved'
         )`,
      ).bind(periodStart, requestId, args.userId, periodStart),
    ]);
    if (results.length < 5 || changes(results[2]) !== 1 || changes(results[3]) !== 1 || changes(results[4]) !== 1) {
      throw new QuotaExceededError();
    }
    return { requestId, userId: args.userId, periodStart, cacheKey: args.cacheKey, kind: args.kind };
  }

  async recordCacheHit(args: {
    userId: string; email?: string; name?: string; kind: string;
    inputHash: string; cacheKey: string;
  }): Promise<Reservation> {
    await this.ensureUser(args.userId, args.email, args.name);
    const periodStart = utcPeriodStart();
    const requestId = crypto.randomUUID();
    const now = Math.floor(Date.now() / 1000);
    await this.db.prepare(
      `INSERT INTO generation_requests(
         id, user_id, period_start, kind, input_hash, cache_key, status,
         prompt_version, cache_hit, created_at, completed_at)
       VALUES(?, ?, ?, ?, ?, ?, 'cached', ?, 1, ?, ?)`,
    ).bind(requestId, args.userId, periodStart, args.kind, args.inputHash, args.cacheKey,
      this.promptVersion, now, now).run();
    return { requestId, userId: args.userId, periodStart, cacheKey: args.cacheKey, kind: args.kind };
  }

  async completeGeneration(reservation: Reservation): Promise<void> {
    await this.db.prepare(
      "UPDATE generation_requests SET status='succeeded', completed_at=? WHERE id=? AND user_id=?",
    ).bind(Math.floor(Date.now() / 1000), reservation.requestId, reservation.userId).run();
  }

  async failGeneration(reservation: Reservation, code: string): Promise<void> {
    await this.db.prepare(
      "UPDATE generation_requests SET status='failed', completed_at=?, error_code=? WHERE id=? AND user_id=?",
    ).bind(Math.floor(Date.now() / 1000), code.slice(0, 200), reservation.requestId, reservation.userId).run();
  }

  async saveArtifact(reservation: Reservation, result: unknown, input: unknown): Promise<string> {
    const id = crypto.randomUUID();
    const payload = JSON.stringify(result);
    if (payload.length > 1_900_000) throw new StorageConfigurationError("Generated artifact exceeds D1 row budget");
    await this.db.prepare(
      `INSERT INTO generated_artifacts(
         id, user_id, request_id, kind, title, payload_json, input_json, created_at)
       VALUES(?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(id, reservation.userId, reservation.requestId, reservation.kind, titleFor(result),
      payload, JSON.stringify(input), Math.floor(Date.now() / 1000)).run();
    return id;
  }

  async listArtifacts(userId: string, limit: number, offset: number): Promise<Artifact[]> {
    const rows = await this.db.prepare(
      `SELECT id, request_id, user_id, kind, title, payload_json, input_json, created_at
       FROM generated_artifacts WHERE user_id=? AND is_saved=1
       ORDER BY created_at DESC LIMIT ? OFFSET ?`,
    ).bind(userId, Math.max(1, Math.min(limit, 100)), Math.max(0, offset)).all<{
      id: string; request_id: string; user_id: string; kind: string; title: string | null;
      payload_json: string; input_json: string; created_at: number;
    }>();
    return rowResults(rows).map((row) => ({
      id: row.id, requestId: row.request_id, userId: row.user_id, kind: row.kind,
      title: row.title, payload: JSON.parse(row.payload_json), input: JSON.parse(row.input_json), createdAt: row.created_at,
    }));
  }

  async getArtifact(userId: string, artifactId: string): Promise<Artifact | null> {
    const row = await this.db.prepare(
      `SELECT id, request_id, user_id, kind, title, payload_json, input_json, created_at
       FROM generated_artifacts WHERE user_id=? AND id=? AND is_saved=1 LIMIT 1`,
    ).bind(userId, artifactId).first<{
      id: string; request_id: string; user_id: string; kind: string; title: string | null;
      payload_json: string; input_json: string; created_at: number;
    }>();
    if (!row) return null;
    return {
      id: row.id, requestId: row.request_id, userId: row.user_id, kind: row.kind,
      title: row.title, payload: JSON.parse(row.payload_json), input: JSON.parse(row.input_json), createdAt: row.created_at,
    };
  }

  async quota(userId: string): Promise<QuotaSnapshot> {
    const periodStart = utcPeriodStart();
    const row = await this.db.prepare(
      "SELECT used, max_generations FROM usage_buckets WHERE user_id=? AND period_start=?",
    ).bind(userId, periodStart).first<{ used: number; max_generations: number }>();
    const used = row?.used || 0;
    const limit = row?.max_generations || DAILY_GENERATION_LIMIT;
    const global = await this.db.prepare(
      "SELECT used, max_generations FROM global_usage_buckets WHERE period_start=?",
    ).bind(periodStart).first<{ used: number; max_generations: number }>();
    const globalUsed = global?.used || 0;
    const globalLimit = global?.max_generations || this.globalLimit;
    return { periodStart, used, limit, remaining: Math.max(0, limit - used), globalUsed, globalLimit };
  }

  async cacheGet(cacheKey: string): Promise<unknown | null> {
    const now = Math.floor(Date.now() / 1000);
    try {
      const row = await this.db.prepare(
        `SELECT payload_json, expires_at
         FROM generation_cache
         WHERE cache_key=? LIMIT 1`,
      ).bind(cacheKey).first<{ payload_json: string; expires_at: number | null }>();
      if (row) {
        if (row.expires_at !== null && row.expires_at <= now) {
          await this.db.prepare("DELETE FROM generation_cache WHERE cache_key=?").bind(cacheKey).run();
          return null;
        }
        try {
          return JSON.parse(row.payload_json);
        } catch {
          // A malformed row should not poison the key forever.  The next
          // successful generation will replace it.
          await this.db.prepare("DELETE FROM generation_cache WHERE cache_key=?").bind(cacheKey).run();
          return null;
        }
      }
    } catch {
      // Keep deployments that have not applied 0004 usable.  The KV fallback
      // is also useful during a gradual migration from the old 24-hour cache.
    }
    const value = await this.generationCache.get(`gen:v1:${cacheKey}`, "json");
    return value && typeof value === "object" && "result" in value
      ? (value as { result: unknown }).result
      : value;
  }

  async cachePut(cacheKey: string, result: unknown, options: CachePutOptions = {}): Promise<void> {
    const payload = JSON.stringify(result);
    const now = Math.floor(Date.now() / 1000);
    const ttlSeconds = Number.isFinite(options.ttlSeconds) && (options.ttlSeconds || 0) > 0
      ? Math.floor(options.ttlSeconds!)
      : undefined;
    const expiresAt = ttlSeconds ? now + ttlSeconds : null;
    try {
      // D1 is the durable library of generated material.  With no expiry,
      // entries can be recycled across days and across KV evictions; the
      // prompt version remains part of the caller's cache key.
      if (payload.length <= 1_900_000) {
        await this.db.prepare(
          `INSERT INTO generation_cache(cache_key, payload_json, created_at, updated_at, expires_at)
           VALUES(?, ?, ?, ?, ?)
           ON CONFLICT(cache_key) DO UPDATE SET
             payload_json=excluded.payload_json,
             updated_at=excluded.updated_at,
             expires_at=excluded.expires_at`,
        ).bind(cacheKey, payload, now, now, expiresAt).run();
        return;
      }
    } catch {
      // Fall through to KV when the migration is not installed yet or D1's
      // row budget cannot hold an unusual generated payload.
    }
    const kvOptions = ttlSeconds ? { expirationTtl: ttlSeconds } : undefined;
    await this.generationCache.put(
      `gen:v1:${cacheKey}`,
      JSON.stringify({ result, storedAt: Date.now() }),
      kvOptions,
    );
  }
}

/** In-memory store is intentionally exported for unit tests and local APP_ENV=test only. */
export class MemoryGenerationStore implements GenerationStore {
  private readonly users = new Map<string, { email?: string; name?: string }>();
  private readonly usage = new Map<string, number>();
  private readonly requests = new Map<string, Reservation>();
  private readonly artifacts = new Map<string, Artifact>();
  private readonly cache = new Map<string, { result: unknown; expiresAt?: number }>();
  private readonly globalUsage = new Map<string, number>();
  private readonly globalLimit: number;

  constructor(globalLimit = MAX_GLOBAL_DAILY_GENERATION_LIMIT) {
    this.globalLimit = normalizeGlobalLimit(globalLimit);
  }

  async ensureUser(userId: string, email?: string, name?: string): Promise<void> {
    this.users.set(userId, { email, name });
  }

  async reserveGeneration(args: { userId: string; email?: string; name?: string; kind: string; inputHash: string; cacheKey: string; fresh: boolean }): Promise<Reservation> {
    await this.ensureUser(args.userId, args.email, args.name);
    const periodStart = utcPeriodStart();
    const key = `${args.userId}:${periodStart}`;
    const used = this.usage.get(key) || 0;
    if (used >= DAILY_GENERATION_LIMIT) throw new QuotaExceededError();
    const globalUsed = this.globalUsage.get(periodStart) || 0;
    if (globalUsed >= this.globalLimit) throw new QuotaExceededError();
    const requestId = crypto.randomUUID();
    const reservation = { requestId, userId: args.userId, periodStart, cacheKey: args.cacheKey, kind: args.kind };
    this.requests.set(requestId, reservation);
    this.usage.set(key, used + 1);
    this.globalUsage.set(periodStart, globalUsed + 1);
    return reservation;
  }

  async recordCacheHit(args: { userId: string; email?: string; name?: string; kind: string; inputHash: string; cacheKey: string }): Promise<Reservation> {
    await this.ensureUser(args.userId, args.email, args.name);
    const reservation = { requestId: crypto.randomUUID(), userId: args.userId, periodStart: utcPeriodStart(), cacheKey: args.cacheKey, kind: args.kind };
    this.requests.set(reservation.requestId, reservation);
    return reservation;
  }

  async completeGeneration(_reservation: Reservation): Promise<void> {}
  async failGeneration(_reservation: Reservation, _code: string): Promise<void> {}

  async saveArtifact(reservation: Reservation, result: unknown, input: unknown): Promise<string> {
    const id = crypto.randomUUID();
    this.artifacts.set(id, { id, requestId: reservation.requestId, userId: reservation.userId, kind: reservation.kind, title: titleFor(result), payload: result, input, createdAt: Date.now() });
    return id;
  }

  async listArtifacts(userId: string, limit: number, offset: number): Promise<Artifact[]> {
    return [...this.artifacts.values()].filter((item) => item.userId === userId).sort((a, b) => b.createdAt - a.createdAt).slice(offset, offset + Math.max(1, Math.min(limit, 100)));
  }

  async getArtifact(userId: string, artifactId: string): Promise<Artifact | null> {
    const item = this.artifacts.get(artifactId);
    return item?.userId === userId ? item : null;
  }

  async quota(userId: string): Promise<QuotaSnapshot> {
    const periodStart = utcPeriodStart();
    const used = this.usage.get(`${userId}:${periodStart}`) || 0;
    const globalUsed = this.globalUsage.get(periodStart) || 0;
    return {
      periodStart,
      used,
      limit: DAILY_GENERATION_LIMIT,
      remaining: Math.max(0, DAILY_GENERATION_LIMIT - used),
      globalUsed,
      globalLimit: this.globalLimit,
    };
  }

  async cacheGet(cacheKey: string): Promise<unknown | null> {
    const entry = this.cache.get(cacheKey);
    if (!entry) return null;
    if (entry.expiresAt !== undefined && entry.expiresAt <= Date.now()) {
      this.cache.delete(cacheKey);
      return null;
    }
    return entry.result;
  }
  async cachePut(cacheKey: string, result: unknown, options: CachePutOptions = {}): Promise<void> {
    const ttlSeconds = Number.isFinite(options.ttlSeconds) && (options.ttlSeconds || 0) > 0
      ? Math.floor(options.ttlSeconds!)
      : undefined;
    this.cache.set(cacheKey, { result, expiresAt: ttlSeconds ? Date.now() + ttlSeconds * 1000 : undefined });
  }
}

function canonicalValue(value: unknown, depth = 0): unknown {
  if (depth > 8) throw new Error("generation input is too deeply nested");
  if (value === null || typeof value === "boolean" || typeof value === "number") return value;
  if (typeof value === "string") return value.trim().replace(/\s+/g, " ");
  if (Array.isArray(value)) return value.map((item) => canonicalValue(item, depth + 1));
  if (typeof value === "object") {
    return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => [key, canonicalValue(item, depth + 1)]));
  }
  return String(value);
}

export async function canonicalCacheKey(kind: string, input: unknown, promptVersion = DEFAULT_PROMPT_VERSION): Promise<{ key: string; inputHash: string }> {
  const canonical = JSON.stringify({ kind: kind.trim().toLowerCase(), input: canonicalValue(input), promptVersion });
  if (new TextEncoder().encode(canonical).byteLength > 32_000) throw new Error("generation input is too large");
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(canonical));
  const key = [...new Uint8Array(digest)].map((part) => part.toString(16).padStart(2, "0")).join("");
  const inputDigest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(canonicalValue(input))));
  const inputHash = [...new Uint8Array(inputDigest)].map((part) => part.toString(16).padStart(2, "0")).join("");
  return { key, inputHash };
}

function normalizeGlobalLimit(value: number): number {
  if (!Number.isFinite(value)) return MAX_GLOBAL_DAILY_GENERATION_LIMIT;
  return Math.max(1, Math.min(MAX_GLOBAL_DAILY_GENERATION_LIMIT, Math.floor(value)));
}

export function storeForEnv(env: Env): GenerationStore {
  if (!env.KDS_DB || !env.GENERATION_CACHE) throw new StorageConfigurationError("KDS_DB and GENERATION_CACHE bindings are required");
  const configured = env.GLOBAL_DAILY_GENERATION_LIMIT === undefined
    ? MAX_GLOBAL_DAILY_GENERATION_LIMIT
    : Number(env.GLOBAL_DAILY_GENERATION_LIMIT);
  return new D1GenerationStore(env.KDS_DB, env.GENERATION_CACHE, env.PROMPT_VERSION || DEFAULT_PROMPT_VERSION, configured);
}
