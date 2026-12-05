import { describe, expect, it } from "vitest";
import { createApp } from "../src/index";
import { MemoryGenerationStore } from "../src/repository";
import { DrillService } from "../src/drills";

const env = { APP_ENV: "test", PROMPT_VERSION: "resources-v1" } as never;
class FakeKV {
  private readonly values = new Map<string, string>();
  async get(key: string, type?: "text" | "json") {
    const value = this.values.get(key);
    if (value === undefined) return null;
    return type === "json" ? JSON.parse(value) : value;
  }
  async put(key: string, value: string) { this.values.set(key, value); }
}
const request = (path: string, init: RequestInit = {}, user = "user-1") => {
  const headers = new Headers(init.headers);
  headers.set("x-kds-test-user", user);
  return new Request(`https://kds.test${path}`, { ...init, headers });
};

describe("TypeScript Worker runtime", () => {
  it("fails closed without an identity", async () => {
    const response = await createApp({ store: new MemoryGenerationStore() }).fetch(
      new Request("https://kds.test/api/quota"), env, {} as never,
    );
    expect(response.status).toBe(401);
  });

  it("uses the native ctx.access identity before JWT or local test headers", async () => {
    const worker = createApp({ store: new MemoryGenerationStore() });
    const context = {
      access: { getIdentity: async () => ({ user_uuid: "access-user", email: "access@example.test", name: "Access User" }) },
    } as never;
    const response = await worker.fetch(
      new Request("https://kds.test/api/auth/me", { headers: { "x-kds-test-user": "wrong-user" } }),
      { APP_ENV: "production" } as never,
      context,
    );
    expect(response.status).toBe(200);
    expect((await response.json() as { user: { id: string } }).user.id).toBe("access-user");
  });

  it("enforces ten uncached generations and saves history", async () => {
    const store = new MemoryGenerationStore();
    const worker = createApp({
      store,
      generate: async ({ kind, input }) => ({ bills: [{ title: `${kind}:${String(input.theme || "")}` }] }),
    });
    for (let index = 0; index < 10; index += 1) {
      const response = await worker.fetch(request("/api/generations", {
        method: "POST", body: JSON.stringify({ kind: "bill", input: { theme: `t-${index}` }, fresh: true }),
      }), env, {} as never);
      expect(response.status).toBe(200);
    }
    const blocked = await worker.fetch(request("/api/generations", {
      method: "POST", body: JSON.stringify({ kind: "bill", input: { theme: "blocked" }, fresh: true }),
    }), env, {} as never);
    expect(blocked.status).toBe(429);
    const history = await worker.fetch(request("/api/history"), env, {} as never);
    expect(history.status).toBe(200);
    expect((await history.json() as { artifacts: unknown[] }).artifacts).toHaveLength(10);
  });

  it("serves a cached response without consuming quota", async () => {
    const store = new MemoryGenerationStore();
    let calls = 0;
    const worker = createApp({
      store,
      generate: async () => { calls += 1; return { bills: [{ title: "Cached" }] }; },
    });
    const input = JSON.stringify({ kind: "bill", input: { theme: "same" } });
    const first = await worker.fetch(request("/api/generations", { method: "POST", body: input }), env, {} as never);
    const second = await worker.fetch(request("/api/generations", { method: "POST", body: input }), env, {} as never);
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect((await second.json() as { cached: boolean }).cached).toBe(true);
    expect(calls).toBe(1);
    const quota = await worker.fetch(request("/api/quota"), env, {} as never);
    expect((await quota.json() as { used: number }).used).toBe(1);
  });

  it("shares a hard global cap across generation and drills while allowing cache hits", async () => {
    const store = new MemoryGenerationStore(2);
    const worker = createApp({
      store,
      generate: async () => ({ bills: [{ title: "Generated" }] }),
      drills: new DrillService({ generate: async <T>() => ({
        target: "The claim",
        prompt: "Find the missing warrant.",
        constraints: ["Use the given claim only"],
        hints: ["Check the link"],
      }) as T }),
    });
    expect((await worker.fetch(request("/api/generations", {
      method: "POST", body: JSON.stringify({ kind: "bill", input: { theme: "global-1" }, fresh: true }),
    }, "user-1"), env, {} as never)).status).toBe(200);
    expect((await worker.fetch(request("/api/drills/refutation", {
      method: "POST", body: JSON.stringify({ argument: { claim: "A claim" } }),
    }, "user-2"), env, {} as never)).status).toBe(200);
    expect((await worker.fetch(request("/api/generations", {
      method: "POST", body: JSON.stringify({ kind: "bill", input: { theme: "global-3" }, fresh: true }),
    }, "user-3"), env, {} as never)).status).toBe(429);
    const cached = await worker.fetch(request("/api/drills/refutation", {
      method: "POST", body: JSON.stringify({ argument: { claim: "A claim" } }),
    }, "user-3"), env, {} as never);
    expect(cached.status).toBe(200);
    expect((await cached.json() as { cached: boolean }).cached).toBe(true);
  });

  it("searches Google evidence with normalized provenance and bounded KV reuse", async () => {
    const originalFetch = globalThis.fetch;
    let providerCalls = 0;
    globalThis.fetch = (async (input) => {
      providerCalls += 1;
      const url = new URL(String(input));
      expect(url.hostname).toBe("news.google.com");
      expect(url.searchParams.get("q")).toBe("AI policy");
      return new Response("<rss><channel><item><title>AI policy - Reuters</title><link>https://example.test/story</link><pubDate>2026-08-30</pubDate><description>One lead</description></item></channel></rss>", { status: 200 });
    }) as typeof fetch;
    try {
      const worker = createApp({ store: new MemoryGenerationStore() });
      const evidenceEnv = { APP_ENV: "test", PROMPT_VERSION: "resources-v1", EVIDENCE_CACHE: new FakeKV() } as never;
      const first = await worker.fetch(request("/api/evidence/search?q=AI%20policy&limit=1"), evidenceEnv, {} as never);
      expect(first.status).toBe(200);
      expect((await first.json() as { results: Array<{ id: string; title: string }>; cached: boolean }).results[0]).toMatchObject({ id: "N1", title: "AI policy" });
      const second = await worker.fetch(request("/api/evidence/search?q=AI%20policy&limit=1"), evidenceEnv, {} as never);
      expect(second.status).toBe(200);
      expect((await second.json() as { cached: boolean }).cached).toBe(true);
      expect(providerCalls).toBe(1);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("uses the native Workers AI default model without an OpenAI secret", async () => {
    let model = "";
    let maxTokens = 0;
    const worker = createApp({ store: new MemoryGenerationStore() });
    const aiEnv = {
      APP_ENV: "test",
      AI: {
        async run<T>(selectedModel: string, input: { max_tokens?: number }) {
          model = selectedModel;
          maxTokens = input.max_tokens || 0;
          return {
            bills: [{
              title: "A bill",
              bill_type: "bill",
              sections: [{ number: 1, text: "The Department shall fund a pilot." }],
              whereas_clauses: [],
              resolved_clause: null,
            }],
          } as T;
        },
      },
    } as never;
    const response = await worker.fetch(request("/api/generations", {
      method: "POST", body: JSON.stringify({ kind: "bill", input: { n: 1, useEvidence: false } }),
    }), aiEnv, {} as never);
    expect(response.status).toBe(200);
    expect(model).toBe("@cf/zai-org/glm-4.7-flash");
    expect(maxTokens).toBe(768);
  });

  it("returns useful validation errors and security headers", async () => {
    const worker = createApp({ store: new MemoryGenerationStore() });
    const response = await worker.fetch(request("/api/generations", {
      method: "POST", body: JSON.stringify({ kind: "unknown", input: {} }),
    }), env, {} as never);
    expect(response.status).toBe(400);
    expect(response.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(response.headers.get("Permissions-Policy")).toBe("camera=(), microphone=(self), geolocation=()");
    const oversizedCount = await worker.fetch(request("/api/generations", {
      method: "POST", body: JSON.stringify({ kind: "bill", input: { n: 11 } }),
    }), env, {} as never);
    expect(oversizedCount.status).toBe(400);
  });
});
