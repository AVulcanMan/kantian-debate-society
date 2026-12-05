import type { CacheLike } from "./types";

/** Stable JSON serialization for cache keys; object insertion order is ignored. */
export function stableJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record)
    .filter((key) => record[key] !== undefined)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${stableJson(record[key])}`)
    .join(",")}}`;
}

async function sha256Hex(input: string): Promise<string> {
  const bytes = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

/** Cache key includes all content inputs, but not max-token ceilings. */
export async function generationCacheKey(input: {
  version?: string;
  provider?: string;
  model: string;
  temperature: number;
  system: string;
  user: string;
  evidence?: unknown;
}): Promise<string> {
  return sha256Hex(stableJson({ version: "kds-generation-v1", ...input }));
}

/** Adapt the Workers Cache API to the module's small cache interface. */
export function cacheApi(cache: Cache, namespace = "kds-generation"): CacheLike {
  const requestFor = (key: string) => new Request(`https://${namespace}.invalid/${key}`);
  return {
    async get(key) {
      const response = await cache.match(requestFor(key));
      return response ? response.text() : null;
    },
    async put(key, value, ttlSeconds) {
      const headers = new Headers({ "content-type": "application/json" });
      if (ttlSeconds && ttlSeconds > 0) headers.set("cache-control", `max-age=${ttlSeconds}`);
      await cache.put(requestFor(key), new Response(value, { headers }));
    },
  };
}

/** Tiny deterministic cache useful for unit tests and local adapters. */
export class MemoryCache implements CacheLike {
  private readonly values = new Map<string, { value: string; expiresAt?: number }>();

  async get(key: string): Promise<string | null> {
    const record = this.values.get(key);
    if (!record) return null;
    if (record.expiresAt !== undefined && record.expiresAt <= Date.now()) {
      this.values.delete(key);
      return null;
    }
    return record.value;
  }

  async put(key: string, value: string, ttlSeconds?: number): Promise<void> {
    this.values.set(key, {
      value,
      expiresAt: ttlSeconds && ttlSeconds > 0 ? Date.now() + ttlSeconds * 1000 : undefined,
    });
  }
}
