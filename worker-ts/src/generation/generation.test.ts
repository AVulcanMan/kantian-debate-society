import { strict as assert } from "node:assert";
import { it } from "vitest";

import { generationCacheKey, MemoryCache, stableJson } from "./cache";
import { parseBillList } from "./contracts";
import {
  createDefaultEvidenceSearch,
  evidenceContext,
  GoogleNewsRssEvidenceSearch,
  NewsApiEvidenceSearch,
  normalizeEvidence,
} from "./evidence";
import { createGenerationServiceFromEnv, GenerationService } from "./index";
import { validateGeneratedPayload } from "./quality";

it("stable JSON and generation keys ignore object insertion order", async () => {
  assert.equal(stableJson({ b: 2, a: 1 }), stableJson({ a: 1, b: 2 }));
  const first = await generationCacheKey({ model: "m", temperature: 0.5, system: "s", user: "u" });
  const second = await generationCacheKey({ model: "m", temperature: 0.5, system: "s", user: "u", evidence: [] });
  assert.notEqual(first, second);
});

it("evidence normalization deduplicates and preserves sourceable context", () => {
  const articles = normalizeEvidence([
    { title: "Headline", source: "Reuters", url: "https://example.test/story?utm_source=x", publishedAt: "2026-08-30", description: "A lead." },
    { title: "Duplicate", url: "https://example.test/story" },
    { title: "Second", url: "https://example.test/second" },
  ]);
  assert.equal(articles.length, 2);
  assert.deepEqual(articles.map((article) => article.id), ["N1", "N2"]);
  assert.match(evidenceContext(articles), /\[N1\].*Headline/);
  assert.match(evidenceContext(articles), /URL: https:\/\/example\.test\/story/);
});

it("generation uses one provider call and then the deterministic cache", async () => {
  const cache = new MemoryCache();
  let calls = 0;
  const fetcher: typeof fetch = async (_input, init) => {
    calls++;
    const body = JSON.parse(String(init?.body));
    assert.equal(body.response_format.type, "json_object");
    assert.equal(body.temperature, 0.5);
    return new Response(JSON.stringify({
      choices: [{ message: { content: JSON.stringify({ motions: [{ motion: "The EPA shall ban targeted ads in 2027", motion_type: "policy", source_refs: ["N1"] }] }) } }],
    }), { status: 200, headers: { "content-type": "application/json" } });
  };
  const service = new GenerationService({
    openai: { apiKey: "test", model: "test-model" },
    cache,
    fetcher,
    evidence: { async search() { return normalizeEvidence([{ title: "Ads policy", source: "Reuters", url: "https://example.test/a" }]); } },
  });
  const first = await service.generateMotion("policy", { n: 1, useEvidence: true });
  const second = await service.generateMotion("policy", { n: 1, useEvidence: true });
  assert.equal(first.motions[0].source_refs?.[0], "N1");
  assert.deepEqual(first, second);
  assert.equal(calls, 1);
});

it("quality rejects unsupported provenance and contracts reject mixed legislation shape", () => {
  const report = validateGeneratedPayload(
    { motions: [{ motion: "The EPA shall ban targeted ads", source_refs: ["N9"] }] },
    { profile: "policy", expectedCount: 1, sourceIds: new Set(["N1"]) },
  );
  assert.equal(report.hardFail, true);
  assert.throws(() => parseBillList({ bills: [{ title: "x", bill_type: "bill", sections: [], whereas_clauses: [], resolved_clause: null }] }, "bill", 1));
});

it("Google News RSS strictly encodes the query and preserves normalized provenance", async () => {
  let requested = "";
  const xml = `<?xml version="1.0"?><rss><channel>
    <item><title>AI &amp; labor - Reuters</title><link>https://example.test/story?utm_source=rss</link><pubDate>Mon, 30 Aug 2026 10:00:00 GMT</pubDate><description><![CDATA[<p>A short lead.</p>]]></description></item>
    <item><title>Duplicate story</title><source>Reuters</source><link>https://example.test/story</link></item>
    <item><title>Second story</title><source>BBC</source><link>https://example.test/second</link></item>
  </channel></rss>`;
  const search = new GoogleNewsRssEvidenceSearch({
    endpoint: "https://news.google.test/rss/search",
    fetcher: async (input) => {
      requested = String(input);
      return new Response(xml, { status: 200, headers: { "content-type": "application/rss+xml" } });
    },
    maxBytes: 4096,
  });
  const articles = await search.search("AI & labor + policy", 2);
  const parsed = new URL(requested);
  assert.equal(parsed.searchParams.get("q"), "AI & labor + policy");
  assert.match(requested, /%26/);
  assert.equal(articles.length, 2);
  assert.equal(articles[0].id, "N1");
  assert.equal(articles[0].title, "AI & labor");
  assert.equal(articles[0].snippet, "A short lead.");
  assert.equal(articles[0].url, "https://example.test/story");
  assert.equal(articles[1].id, "N2");
});

it("Google News RSS rejects an oversized body before parsing", async () => {
  const search = new GoogleNewsRssEvidenceSearch({
    endpoint: "https://news.google.test/rss/search",
    maxBytes: 1024,
    fetcher: async () => new Response("x".repeat(2048), { status: 200 }),
  });
  await assert.rejects(() => search.search("bounded", 1), /size limit/);
});

it("Google News RSS aborts a request that exceeds its time budget", async () => {
  const search = new GoogleNewsRssEvidenceSearch({
    endpoint: "https://news.google.test/rss/search",
    timeoutMs: 25,
    fetcher: async (_input, init) => await new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
    }),
  });
  await assert.rejects(() => search.search("timeout", 1), /aborted/);
});

it("Workers AI is the native provider path and supports object-mode JSON", async () => {
  const cache = new MemoryCache();
  let calls = 0;
  const service = new GenerationService({
    workersAI: {
      binding: {
        async run(model, input) {
          calls++;
          assert.equal(model, "@cf/zai-org/glm-4.7-flash");
          assert.equal(input.response_format?.type, "json_object");
          return { response: { motions: [{ motion: "The EPA shall ban targeted ads in 2027", motion_type: "policy" }] } };
        },
      },
    },
    cache,
    evidence: { async search() { return []; } },
  });
  const first = await service.generateMotion("policy", { n: 1, useEvidence: false });
  const second = await service.generateMotion("policy", { n: 1, useEvidence: false });
  assert.deepEqual(first, second);
  assert.equal(calls, 1);
});

it("default evidence uses open RSS without NEWSAPI_KEY and NewsAPI when configured", () => {
  assert.ok(createDefaultEvidenceSearch() instanceof GoogleNewsRssEvidenceSearch);
  assert.ok(createDefaultEvidenceSearch({ newsApiKey: "configured" }) instanceof NewsApiEvidenceSearch);
});

it("env hook prefers a native Workers AI binding and remains OpenAI-optional", async () => {
  let calls = 0;
  const service = createGenerationServiceFromEnv(
    {
      AI: {
        async run(model, input) {
          calls++;
          assert.equal(model, "@cf/zai-org/glm-4.7-flash");
          assert.equal(input.response_format?.type, "json_object");
          return { response: { motions: [{ motion: "The EPA shall ban targeted ads in 2027", motion_type: "policy" }] } };
        },
      },
    },
  );
  const result = await service.generateMotion("policy", { n: 1, useEvidence: false, useCache: false });
  assert.equal(result.motions.length, 1);
  assert.equal(calls, 1);
});
