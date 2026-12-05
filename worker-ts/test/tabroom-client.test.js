import { describe, expect, it } from "vitest";
import {
  getTabroomSync,
  summarizeTabroomRounds,
  syncProgress,
  tabroomRequest,
} from "../public/tabroom-client.js";

describe("browser Tabroom client", () => {
  it("uses same-origin credentials and normalizes API errors", async () => {
    let seen;
    const payload = await tabroomRequest("/tabroom/status", {}, async (path, init) => {
      seen = { path, init };
      return new Response(JSON.stringify({ ok: true, linked: true }), { status: 200, headers: { "content-type": "application/json" } });
    });
    expect(payload.linked).toBe(true);
    expect(seen.path).toBe("/tabroom/status");
    expect(seen.init.credentials).toBe("same-origin");
    expect(seen.init.headers.get("Accept")).toBe("application/json");
  });

  it("exposes server errors and rejects unsafe run ids before fetch", async () => {
    await expect(tabroomRequest("/tabroom/status", {}, async () => new Response(JSON.stringify({ error: "Sign in" }), { status: 401 }))).rejects.toMatchObject({ status: 401, message: "Sign in" });
    let calls = 0;
    await expect(getTabroomSync("../../secrets", async () => { calls += 1; return new Response("{}", { status: 200 }); })).rejects.toMatchObject({ status: 400 });
    expect(calls).toBe(0);
  });

  it("keeps progress and rounds summary deterministic", () => {
    expect(syncProgress({ status: "running", totalEntries: 4, entriesDone: 2 })).toMatchObject({ done: 2, total: 4, percent: 50, terminal: false });
    expect(syncProgress({ status: "completed", totalEntries: 0, entriesDone: 0 }).percent).toBe(100);
    expect(summarizeTabroomRounds([{ result: "W", isElim: false }, { result: "L", isElim: true }, { result: "unknown", isElim: true }])).toEqual({ total: 3, wins: 1, losses: 1, unknown: 1, eliminations: 2 });
  });
});
