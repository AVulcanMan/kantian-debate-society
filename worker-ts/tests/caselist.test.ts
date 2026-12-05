import { describe, expect, it } from "vitest";
import { handleCaseListRequest, normalizeCaseListResults, OpenCaseListError, OpenCaseListSearch } from "../src/caselist";

describe("OpenCaseList adapter", () => {
  it("fails explicitly with 503 when the optional token is absent", async () => {
    const search = new OpenCaseListSearch({ fetcher: async () => { throw new Error("must not fetch"); } });
    await expect(search.search("privacy")).rejects.toMatchObject({ status: 503 });
    const response = await handleCaseListRequest(new Request("https://kds.test/api/caselist/search?q=privacy"), search);
    expect(response.status).toBe(503);
  });

  it("encodes the query, sends bearer auth, and deduplicates upstream records", async () => {
    let requested = "";
    let authorization = "";
    const search = new OpenCaseListSearch({
      endpoint: "https://cases.test/search?source=kds",
      token: "secret",
      fetcher: async (input, init) => {
        requested = String(input); authorization = String(new Headers(init?.headers).get("authorization"));
        return new Response(JSON.stringify({ results: [
          { id: "A", title: "AI case", school: "North" },
          { id: "A", title: "duplicate" },
          { _id: "B", _source: { title: "Water case", team: "Blue" } },
        ] }));
      },
    });
    const result = await search.search("AI & water + policy", 100);
    const url = new URL(requested);
    expect(url.searchParams.get("q")).toBe("AI & water + policy");
    expect(requested).toContain("%26");
    expect(authorization).toBe("Bearer secret");
    expect(result.limit).toBe(50);
    expect(result.results).toHaveLength(2);
    expect(result.results[1]).toMatchObject({ id: "B", team: "Blue" });
  });

  it("rejects an oversized upstream body before normalizing it", async () => {
    const search = new OpenCaseListSearch({ token: "secret", maxBytes: 1024, fetcher: async () => new Response("x".repeat(2_048)) });
    await expect(search.search("bounded", 1)).rejects.toMatchObject({ status: 502 });
    await expect(search.search("bounded", 1)).rejects.toBeInstanceOf(OpenCaseListError);
  });

  it("drops unsafe result links and refuses to send credentials over HTTP", async () => {
    expect(normalizeCaseListResults({ results: [{ id: "bad", title: "Unsafe", url: "javascript:alert(1)" }] })[0].url).toBeUndefined();
    const search = new OpenCaseListSearch({ endpoint: "http://cases.test/search", token: "secret", fetcher: async () => { throw new Error("must not fetch"); } });
    await expect(search.search("privacy")).rejects.toMatchObject({ status: 503, message: "OpenCaseList endpoint must use HTTPS" });
  });
});
