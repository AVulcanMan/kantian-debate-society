import { issuePairingChallenge, consumePairingChallenge } from "./pairing";
import { queuedSyncRun } from "./sync";
import type {
  AuthenticatedUser,
  SyncQueue,
  TabroomFetcher,
  TabroomRepository,
  SyncQueueMessage,
} from "./types";
import { EncryptedTokenStore } from "./token";

/** Maximum body accepted by the browser pairing endpoint.  Tokens are small;
 * keeping this bounded also prevents a request from becoming a memory sink. */
export const MAX_PAIRING_BODY_BYTES = 8 * 1024;

export interface TabroomRouteDependencies {
  repository: TabroomRepository;
  tokenStore: EncryptedTokenStore;
  /** Construct a client per request so no token is retained in global state. */
  clientForToken: (token: string) => TabroomFetcher;
  queue?: SyncQueue;
  extensionOrigins: ReadonlySet<string>;
  /** D1 FK users must exist before challenges/tokens are inserted. */
  ensureUser?: (user: AuthenticatedUser) => Promise<void>;
  now?: () => number;
}

export interface TabroomRouteOptions extends TabroomRouteDependencies {
  /** Queue is the production path. Inline execution is opt-in for local dev. */
  inlineSync?: boolean;
}

const JSON_HEADERS = { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" };

function json(body: unknown, status = 200, origin?: string): Response {
  const headers = new Headers(JSON_HEADERS);
  if (origin) {
    headers.set("access-control-allow-origin", origin);
    headers.set("access-control-allow-credentials", "true");
    headers.set("vary", "Origin");
  }
  return new Response(JSON.stringify(body), { status, headers });
}

function allowedOrigin(request: Request, origins: ReadonlySet<string>): string | undefined {
  const value = request.headers.get("origin")?.trim();
  return value && origins.has(value) ? value : undefined;
}

function corsOptions(origin?: string): Response {
  if (!origin) return new Response(null, { status: 403 });
  const headers = new Headers({
    "access-control-allow-origin": origin,
    "access-control-allow-credentials": "true",
    "access-control-allow-methods": "GET,POST,OPTIONS",
    "access-control-allow-headers": "content-type",
    "access-control-max-age": "300",
    vary: "Origin",
  });
  return new Response(null, { status: 204, headers });
}

function unauthorized(origin?: string): Response {
  return json({ ok: false, error: "Authentication required" }, 401, origin);
}

async function boundedJson(request: Request): Promise<Record<string, unknown> | null> {
  const length = Number(request.headers.get("content-length") || "0");
  if (Number.isFinite(length) && length > MAX_PAIRING_BODY_BYTES) return null;
  const bytes = new Uint8Array(await request.arrayBuffer());
  if (bytes.byteLength > MAX_PAIRING_BODY_BYTES) return null;
  try {
    const value: unknown = JSON.parse(new TextDecoder().decode(bytes));
    return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
  } catch {
    return null;
  }
}

function pathOf(request: Request): string {
  return new URL(request.url).pathname.replace(/\/+$/, "") || "/";
}

function routeError(error: unknown, origin?: string): Response {
  // Never serialize upstream URLs, tokens, encryption errors, or exception
  // messages: they can contain credentials or implementation details.
  void error;
  return json({ ok: false, error: "Tabroom request failed" }, 502, origin);
}

async function enqueueSync(
  deps: TabroomRouteOptions,
  user: AuthenticatedUser,
  runId: string,
): Promise<boolean> {
  if (!deps.queue) return false;
  const message: SyncQueueMessage = { type: "tabroom.sync", runId, userId: user.id };
  await deps.queue.send(message);
  return true;
}

/**
 * Handle the Worker-side JSON endpoints.  The host runtime must resolve the
 * user with its trusted auth abstraction and pass that identity here; this
 * module intentionally never trusts a user id supplied by the request body.
 */
export async function handleTabroomRequest(
  request: Request,
  deps: TabroomRouteOptions,
  user: AuthenticatedUser | null,
): Promise<Response | null> {
  const path = pathOf(request);
  const isTabroomRoute = path === "/tabroom/status" || path === "/tabroom/sync" ||
    path === "/tabroom/unlink" || path === "/tabroom/rounds" || path === "/tabroom/link/start" ||
    path === "/tabroom/extension-link" || path.startsWith("/tabroom/sync/");
  if (!isTabroomRoute) return null;
  const origin = allowedOrigin(request, deps.extensionOrigins);
  if (request.method === "OPTIONS") return corsOptions(origin);
  if (!user) return unauthorized(origin);
  if (request.method !== "GET" && request.method !== "POST") return json({ ok: false, error: "Method not allowed" }, 405, origin);
  if ((path === "/tabroom/link/start" || path === "/tabroom/extension-link") && request.headers.has("origin") && !origin) {
    return json({ ok: false, error: "Origin not allowed" }, 403);
  }

  const now = deps.now || (() => Math.floor(Date.now() / 1000));
  try {
    await deps.ensureUser?.(user);
    if (path === "/tabroom/link/start" && request.method === "POST") {
      const challenge = await issuePairingChallenge(deps.repository, user.id, now());
      return json({ ok: true, ...challenge }, 200, origin);
    }

    if (path === "/tabroom/extension-link" && request.method === "POST") {
      // Cross-origin browser pairing is accepted only from an exact, configured
      // extension origin. Same-origin server calls may omit Origin.
      const body = await boundedJson(request);
      const challenge = typeof body?.challenge === "string" ? body.challenge : "";
      const token = typeof body?.token === "string" ? body.token.trim() : "";
      if (!challenge || !token || token.length > 4096) return json({ ok: false, error: "Invalid pairing payload" }, 400, origin);
      if (!await consumePairingChallenge(deps.repository, user.id, challenge, now())) {
        return json({ ok: false, error: "Missing or expired pairing challenge" }, 400, origin);
      }
      const client = deps.clientForToken(token);
      // Validate through the request-scoped client.  This keeps the route
      // independent of a concrete client implementation and ensures the
      // cookie is never persisted before Tabroom accepts it.
      try { await client.getStudentIndex(); }
      catch {
        return json({ ok: false, error: "Tabroom session is invalid or expired" }, 400, origin);
      }
      await deps.tokenStore.save(user.id, token, now());
      const run = queuedSyncRun(user.id);
      await deps.repository.beginSync(run);
      let queued = false;
      try { queued = await enqueueSync(deps, user, run.id); }
      catch { await deps.repository.updateSync({ ...run, status: "failed", errors: ["Sync queue unavailable"], updatedAt: now(), finishedAt: now() }); }
      return json({ ok: true, linked: true, runId: run.id, queued }, 202, origin);
    }

    if (path === "/tabroom/status" && request.method === "GET") {
      const linked = !!await deps.repository.loadToken(user.id);
      return json({ ok: true, linked }, 200, origin);
    }

    if (path === "/tabroom/rounds" && request.method === "GET") {
      const rawLimit = new URL(request.url).searchParams.get("limit") || "100";
      if (!/^\d+$/.test(rawLimit) || Number(rawLimit) < 1 || Number(rawLimit) > 5000) {
        return json({ ok: false, error: "limit must be an integer between 1 and 5000" }, 400, origin);
      }
      const rounds = await deps.repository.listRounds(user.id, Number(rawLimit));
      const wins = rounds.filter((round) => round.result === "W").length;
      const losses = rounds.filter((round) => round.result === "L").length;
      return json({ ok: true, rounds, summary: { total: rounds.length, wins, losses, unknown: rounds.length - wins - losses, eliminations: rounds.filter((round) => round.isElim).length } }, 200, origin);
    }

    if (path === "/tabroom/unlink" && request.method === "POST") {
      await deps.tokenStore.unlink(user.id);
      return json({ ok: true, linked: false }, 200, origin);
    }

    if (path === "/tabroom/sync" && request.method === "POST") {
      const token = await deps.tokenStore.load(user.id);
      if (!token) return json({ ok: false, error: "Tabroom account is not linked" }, 409, origin);
      const run = queuedSyncRun(user.id);
      await deps.repository.beginSync(run);
      if (deps.queue) {
        try {
          await enqueueSync(deps, user, run.id);
          return json({ ok: true, runId: run.id, queued: true }, 202, origin);
        } catch {
          await deps.repository.updateSync({ ...run, status: "failed", errors: ["Sync queue unavailable"], updatedAt: now(), finishedAt: now() });
          return json({ ok: false, error: "Sync queue unavailable", runId: run.id }, 503, origin);
        }
      }
      if (!deps.inlineSync) return json({ ok: false, error: "Sync queue is not configured", runId: run.id }, 503, origin);
      // Local development can explicitly opt in to a request-bounded run.
      const { runTabroomSync } = await import("./sync");
      const completed = await runTabroomSync({ user, fetcher: deps.clientForToken(token), repository: deps.repository, runId: run.id });
      return json({ ok: true, run: completed, queued: false }, 200, origin);
    }

    const syncPrefix = "/tabroom/sync/";
    if (path.startsWith(syncPrefix) && request.method === "GET") {
      const runId = path.slice(syncPrefix.length);
      if (!runId || runId.length > 128) return json({ ok: false, error: "Invalid sync id" }, 400, origin);
      const run = await deps.repository.getSync(user.id, runId);
      return run ? json({ ok: true, run }, 200, origin) : json({ ok: false, error: "Sync run not found" }, 404, origin);
    }
    return json({ ok: false, error: "Method not allowed" }, 405, origin);
  } catch (error) {
    return routeError(error, origin);
  }
}
