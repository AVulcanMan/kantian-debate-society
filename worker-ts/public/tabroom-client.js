/**
 * Browser-side, DOM-free Tabroom API client.  It deliberately never accepts
 * or stores a Tabroom token: the extension posts the browser cookie to the
 * one-time pairing endpoint, while this client only handles KDS state.
 */

export class TabroomApiError extends Error {
  constructor(message, status = 0, payload = null) {
    super(message);
    this.name = "TabroomApiError";
    this.status = status;
    this.payload = payload;
  }
}

async function responsePayload(response) {
  try { return await response.json(); } catch { return {}; }
}

export async function tabroomRequest(path, init = {}, fetchImpl = globalThis.fetch) {
  const headers = new Headers(init.headers || {});
  if (!headers.has("Accept")) headers.set("Accept", "application/json");
  const response = await fetchImpl(path, {
    credentials: "same-origin",
    ...init,
    headers,
  });
  const payload = await responsePayload(response);
  if (!response.ok) {
    throw new TabroomApiError(payload.error || `Tabroom request failed (${response.status})`, response.status, payload);
  }
  return payload;
}

export function startTabroomPairing(fetchImpl = globalThis.fetch) {
  return tabroomRequest("/tabroom/link/start", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" }, fetchImpl);
}

export function getTabroomStatus(fetchImpl = globalThis.fetch) {
  return tabroomRequest("/tabroom/status", {}, fetchImpl);
}

export function getTabroomRounds(limit = 100, fetchImpl = globalThis.fetch) {
  const bounded = Math.max(1, Math.min(5000, Number(limit) || 100));
  return tabroomRequest(`/tabroom/rounds?limit=${bounded}`, {}, fetchImpl);
}

export function triggerTabroomSync(fetchImpl = globalThis.fetch) {
  return tabroomRequest("/tabroom/sync", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" }, fetchImpl);
}

export function getTabroomSync(runId, fetchImpl = globalThis.fetch) {
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(String(runId || ""))) {
    return Promise.reject(new TabroomApiError("Invalid sync id", 400));
  }
  return tabroomRequest(`/tabroom/sync/${encodeURIComponent(runId)}`, {}, fetchImpl);
}

export function unlinkTabroom(fetchImpl = globalThis.fetch) {
  return tabroomRequest("/tabroom/unlink", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" }, fetchImpl);
}

export function syncProgress(run) {
  const total = Math.max(0, Number(run?.totalEntries || 0));
  const done = Math.max(0, Math.min(total || Number.MAX_SAFE_INTEGER, Number(run?.entriesDone || 0)));
  const terminal = ["completed", "partial", "failed", "expired"].includes(run?.status);
  const percent = total ? Math.round((done / total) * 100) : (run?.status === "completed" ? 100 : 0);
  return {
    status: String(run?.status || "unknown"),
    done,
    total,
    percent: Math.max(0, Math.min(100, percent)),
    terminal,
    label: total ? `${done} of ${total} tournaments · ${String(run?.status || "queued")}` : String(run?.status || "queued"),
  };
}

export function summarizeTabroomRounds(rounds = []) {
  const safeRounds = Array.isArray(rounds) ? rounds : [];
  let wins = 0;
  let losses = 0;
  let eliminations = 0;
  for (const round of safeRounds) {
    if (round?.result === "W") wins += 1;
    if (round?.result === "L") losses += 1;
    if (round?.isElim) eliminations += 1;
  }
  return { total: safeRounds.length, wins, losses, unknown: safeRounds.length - wins - losses, eliminations };
}

export function formatRoundLabel(round) {
  const parts = [round?.roundLabel || "Round", round?.tournament || "Unknown tournament"];
  if (round?.opponent) parts.push(`vs ${round.opponent}`);
  return parts.join(" · ");
}
