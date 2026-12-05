import { TabroomClient, DEFAULT_ALLOWED_HOSTS } from "./client";
import { D1TabroomRepository } from "./repository";
import { TokenCipher, EncryptedTokenStore } from "./token";
import type { AuthenticatedUser, D1Database, SyncQueue } from "./types";
import type { TabroomRouteOptions } from "./routes";

export interface TabroomRuntimeEnv {
  KDS_DB?: D1Database;
  TABROOM_TOKEN_KEY?: string;
  /** Comma-separated immutable extension origins; wildcards are rejected. */
  KDS_EXTENSION_ORIGINS?: string;
  TABROOM_SYNC_QUEUE?: SyncQueue;
  TABROOM_ALLOWED_HOSTS?: string;
}

function origins(raw?: string): Set<string> {
  const result = new Set<string>();
  for (const value of (raw || "").split(",")) {
    const origin = value.trim().replace(/\/$/, "");
    if (!origin || origin.includes("*") || !/^\w[\w+.-]*:\/\/[^/]+$/.test(origin)) continue;
    result.add(origin);
  }
  return result;
}

function hostAllowlist(raw?: string): Set<string> {
  // Configuration can narrow the fixed production set, never expand it into
  // an arbitrary SSRF target.
  const configured = new Set((raw || "").split(",")
    .map((value) => value.trim().toLowerCase().replace(/\.$/, ""))
    .filter((value) => DEFAULT_ALLOWED_HOSTS.has(value)));
  return configured.size ? configured : new Set(DEFAULT_ALLOWED_HOSTS);
}

/**
 * Build production wiring from bindings/secrets. It returns null when the
 * encryption key or exact extension origin is not configured, so a local
 * deployment cannot accidentally expose a token-link endpoint.
 */
export function tabroomOptionsFromEnv(env: TabroomRuntimeEnv): TabroomRouteOptions | null {
  if (!env.KDS_DB || !env.TABROOM_TOKEN_KEY) return null;
  const extensionOrigins = origins(env.KDS_EXTENSION_ORIGINS);
  if (!extensionOrigins.size) return null;
  const repository = new D1TabroomRepository(env.KDS_DB);
  const tokenStore = new EncryptedTokenStore(repository, new TokenCipher(env.TABROOM_TOKEN_KEY));
  const allowedHosts = hostAllowlist(env.TABROOM_ALLOWED_HOSTS);
  return {
    repository,
    tokenStore,
    extensionOrigins,
    queue: env.TABROOM_SYNC_QUEUE,
    clientForToken: (token) => new TabroomClient({ token, allowedHosts }),
    ensureUser: async (user: AuthenticatedUser) => {
      const now = Math.floor(Date.now() / 1000);
      await env.KDS_DB!.prepare(
        `INSERT INTO users(id, email, display_name, created_at, last_seen_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET email=excluded.email,
           display_name=excluded.display_name, last_seen_at=excluded.last_seen_at`,
      ).bind(user.id, user.email || null, user.displayName || null, now, now).run();
    },
  };
}
