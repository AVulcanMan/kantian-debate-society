import { describe, expect, it, vi } from "vitest";
import { TabroomClient, TabroomError, safeTabroomUrl } from "../src/tabroom/client";
import { MemoryPairingStore, consumePairingChallenge, issuePairingChallenge } from "../src/tabroom/pairing";
import { inferIsElim, parseHistoryPage, parseStudentIndex } from "../src/tabroom/parser";
import { MemoryTabroomRepository } from "../src/tabroom/repository";
import { consumeTabroomSyncMessage, runTabroomSync } from "../src/tabroom/sync";
import { EncryptedTokenStore, TokenCipher } from "../src/tabroom/token";
import { handleTabroomRequest } from "../src/tabroom/routes";
import type { AuthenticatedUser, TabroomFetcher } from "../src/tabroom/types";

const USER: AuthenticatedUser = { id: "user-1", email: "debater@example.test" };
const EXTENSION_ORIGIN = "chrome-extension://kds-test";

describe("Tabroom pairing and encrypted token storage", () => {
  it("is per-user, short-lived, and single-use", async () => {
    const pairing = new MemoryPairingStore();
    const issued = await issuePairingChallenge(pairing, USER.id, 100);
    expect(await consumePairingChallenge(pairing, "other-user", issued.challenge, 101)).toBe(false);
    expect(await consumePairingChallenge(pairing, USER.id, issued.challenge, 101)).toBe(true);
    expect(await consumePairingChallenge(pairing, USER.id, issued.challenge, 101)).toBe(false);
    const expired = await issuePairingChallenge(pairing, USER.id, 100);
    expect(await consumePairingChallenge(pairing, USER.id, expired.challenge, 400)).toBe(false);
  });

  it("encrypts tokens with authenticated-user binding", async () => {
    const cipher = new TokenCipher("x".repeat(32));
    const envelope = await cipher.encrypt(USER.id, "secret-cookie");
    expect(envelope).not.toContain("secret-cookie");
    await expect(cipher.decrypt("other-user", envelope)).rejects.toThrow();
    expect(await cipher.decrypt(USER.id, envelope)).toBe("secret-cookie");
  });
});

describe("Tabroom URL safety and bounded fetches", () => {
  it("allows only exact HTTPS Tabroom hosts", () => {
    expect(safeTabroomUrl("/user/student/index.mhtml").hostname).toBe("www.tabroom.com");
    expect(() => safeTabroomUrl("https://evil.example/steal")).toThrow(TabroomError);
    expect(() => safeTabroomUrl("https://www.tabroom.com.evil.example/steal")).toThrow(TabroomError);
    expect(() => safeTabroomUrl("http://www.tabroom.com/unsafe")).toThrow(TabroomError);
  });

  it("retries 503 and rejects oversized HTML", async () => {
    let calls = 0;
    const sleeper = vi.fn(async () => undefined);
    const client = new TabroomClient({
      token: "cookie",
      minRequestIntervalMs: 0,
      sleeper,
      fetcher: async () => {
        calls += 1;
        if (calls === 1) return new Response("busy", { status: 503 });
        return new Response("<html>ok</html>", { status: 200, headers: { "content-type": "text/html", "content-length": "16" } });
      },
    });
    expect(await client.getStudentIndex()).toContain("ok");
    expect(calls).toBe(2);
    expect(sleeper).toHaveBeenCalled();
    const oversized = new TabroomClient({
      token: "cookie",
      minRequestIntervalMs: 0,
      maxHtmlBytes: 4,
      fetcher: async () => new Response("12345", { status: 200, headers: { "content-type": "text/html" } }),
    });
    await expect(oversized.getStudentIndex()).rejects.toThrow("size limit");
  });
});

describe("Tabroom parser and sync", () => {
  const history = `<div class="blueborderbottom"><h4>Jane Doe</h4></div>
    <table><tr class="row"><td>Prelim 1</td><td>Aff</td><td>Alex Roe</td>
      <td><div class="flexrow"><span title="Judge One">Judge One</span><span class="semibold centeralign">W</span><span class="full">JD 28</span></div></td></tr>
    <tr class="row"><td>Octafinals</td><td>Neg</td><td>Sam Lee</td>
      <td><div class="flexrow"><span title="Judge Two">Judge Two</span><span class="semibold centeralign">L</span><span class="full">JD 27</span></div></td></tr></table>`;

  it("does not classify Prelim as elimination", () => {
    expect(inferIsElim("Prelim 1")).toBe(false);
    expect(inferIsElim("Octafinals")).toBe(true);
    const parsed = parseHistoryPage(history, { userId: USER.id, tournament: "Test Tournament", date: "2026-08-29", rawUrl: "/history" });
    expect(parsed.rounds).toHaveLength(2);
    expect(parsed.rounds.find((round) => round.roundLabel === "Prelim 1")?.isElim).toBe(false);
    expect(parsed.rounds.find((round) => round.roundLabel === "Octafinals")?.isElim).toBe(true);
  });

  it("syncs entries incrementally and scopes stored rounds by user", async () => {
    const repository = new MemoryTabroomRepository();
    const index = `<table><tr><td>Test Tournament</td><td>2026-08-29</td><td>LD</td><td><a href="/user/student/history.mhtml?tourn_id=1&student_id=2">history</a></td></tr></table>`;
    const fetcher: TabroomFetcher = {
      getStudentIndex: async () => index,
      getPage: async () => history,
      fetchBinary: async () => new Uint8Array(),
    };
    const run = await runTabroomSync({ user: USER, fetcher, repository });
    expect(run.status).toBe("completed");
    expect(run.roundsStored).toBe(2);
    expect((await repository.listRounds(USER.id))).toHaveLength(2);
    expect(await repository.listRounds("other-user")).toHaveLength(0);
  });

  it("consumes queue records without putting plaintext credentials in the message", async () => {
    const repository = new MemoryTabroomRepository();
    const store = new EncryptedTokenStore(repository, new TokenCipher("x".repeat(32)));
    await store.save(USER.id, "cookie");
    const queued = { id: "run-1", userId: USER.id, status: "queued" as const, totalEntries: 0, entriesDone: 0, roundsFound: 0, roundsStored: 0, rfdsStored: 0, errors: [], startedAt: 1, updatedAt: 1 };
    await repository.beginSync(queued);
    const seen: string[] = [];
    const fetcher: TabroomFetcher = { getStudentIndex: async () => { seen.push("cookie"); return ""; }, getPage: async () => "", fetchBinary: async () => new Uint8Array() };
    const result = await consumeTabroomSyncMessage({ type: "tabroom.sync", runId: queued.id, userId: USER.id }, { repository, tokenStore: store, clientForToken: (token) => { expect(token).toBe("cookie"); return fetcher; } });
    expect(result?.status).toBe("completed");
    expect(seen).toEqual(["cookie"]);
  });
});

describe("authenticated route boundary", () => {
  function deps() {
    const repository = new MemoryTabroomRepository();
    const store = new EncryptedTokenStore(repository, new TokenCipher("x".repeat(32)));
    const client: TabroomFetcher = {
      getStudentIndex: async () => "<html>logged in</html>",
      getPage: async () => "",
      fetchBinary: async () => new Uint8Array(),
    };
    return { repository, tokenStore: store, clientForToken: () => client, extensionOrigins: new Set([EXTENSION_ORIGIN]) };
  }

  it("rejects unauthenticated and wrong-origin pairing", async () => {
    const setup = deps();
    const start = await handleTabroomRequest(new Request("https://kds.test/tabroom/link/start", { method: "POST" }), setup, null);
    expect(start?.status).toBe(401);
    const evilStart = await handleTabroomRequest(new Request("https://kds.test/tabroom/link/start", { method: "POST", headers: { Origin: "chrome-extension://evil" } }), setup, USER);
    expect(evilStart?.status).toBe(403);
    const response = await handleTabroomRequest(new Request("https://kds.test/tabroom/link/start", { method: "POST", headers: { Origin: EXTENSION_ORIGIN } }), setup, USER);
    expect(response?.status).toBe(200);
    const challenge = (await response?.json() as { challenge: string }).challenge;
    const wrongOrigin = await handleTabroomRequest(new Request("https://kds.test/tabroom/extension-link", { method: "POST", headers: { Origin: "chrome-extension://evil", "Content-Type": "application/json" }, body: JSON.stringify({ challenge, token: "cookie" }) }), setup, USER);
    expect(wrongOrigin?.status).toBe(403);
    expect(await setup.repository.loadToken(USER.id)).toBeNull();
  });

  it("consumes a challenge and queues a user-scoped sync", async () => {
    const setup = deps();
    const messages: unknown[] = [];
    const withQueue = { ...setup, queue: { send: async (message: unknown) => { messages.push(message); } } };
    const start = await handleTabroomRequest(new Request("https://kds.test/tabroom/link/start", { method: "POST" }), withQueue, USER);
    const challenge = (await start?.json() as { challenge: string }).challenge;
    const linked = await handleTabroomRequest(new Request("https://kds.test/tabroom/extension-link", { method: "POST", headers: { Origin: EXTENSION_ORIGIN, "Content-Type": "application/json" }, body: JSON.stringify({ challenge, token: "cookie" }) }), withQueue, USER);
    expect(linked?.status).toBe(202);
    expect(messages).toHaveLength(1);
    expect(await setup.repository.loadToken(USER.id)).not.toBeNull();
    const reused = await handleTabroomRequest(new Request("https://kds.test/tabroom/extension-link", { method: "POST", headers: { Origin: EXTENSION_ORIGIN, "Content-Type": "application/json" }, body: JSON.stringify({ challenge, token: "cookie" }) }), withQueue, USER);
    expect(reused?.status).toBe(400);
  });

  it("returns a user-scoped rounds summary", async () => {
    const setup = deps();
    await setup.repository.saveRounds(USER.id, [{ userId: USER.id, sourceKey: "r1", tournament: "T", roundLabel: "Prelim 1", isElim: false, result: "W", rfds: [] }, { userId: USER.id, sourceKey: "r2", tournament: "T", roundLabel: "Octafinals", isElim: true, result: "L", rfds: [] }]);
    await setup.repository.saveRounds("other-user", [{ userId: "other-user", sourceKey: "r3", tournament: "T", roundLabel: "Finals", isElim: true, result: "W", rfds: [] }]);
    const response = await handleTabroomRequest(new Request("https://kds.test/tabroom/rounds?limit=50"), setup, USER);
    expect(response?.status).toBe(200);
    const payload = await response?.json() as { summary: { total: number; wins: number; losses: number; eliminations: number }; rounds: unknown[] };
    expect(payload.summary).toEqual({ total: 2, wins: 1, losses: 1, unknown: 0, eliminations: 1 });
    expect(payload.rounds).toHaveLength(2);
  });
});
