import { describe, expect, it } from "vitest";
import { handleLibraryRequest, searchLibrary, type D1Like } from "../src/library";

function fakeDb(rows: Record<string, unknown>[], seen: { sql?: string; values?: unknown[] } = {}): D1Like {
  return {
    prepare(sql) {
      seen.sql = sql;
      return {
        bind(...values) { seen.values = values; return this; },
        async all<T = Record<string, unknown>>() { return { results: rows as T[] }; },
      };
    },
  };
}

describe("D1 library search", () => {
  it("binds query and type values and normalizes resolution rows", async () => {
    const seen: { sql?: string; values?: unknown[] } = {};
    const result = await searchLibrary(fakeDb([{ id: 4, text: "Should cities tax vacant homes?", type: "policy", confidence: "high", season: "2026" }], seen), {
      q: "  vacant   homes ", type: "policy", limit: 500, offset: -2,
    });
    expect(result.results[0]).toMatchObject({ id: 4, kind: "resolution", type: "policy" });
    expect(result.limit).toBe(50);
    expect(result.offset).toBe(0);
    expect(seen.sql).not.toContain("vacant");
    expect(seen.values).toEqual(["%vacant homes%", "policy", 51, 0]);
    expect(result.hasMore).toBe(false);
  });

  it("searches topics through the allow-listed table", async () => {
    const seen: { sql?: string } = {};
    const result = await searchLibrary(fakeDb([{ id: 1, text: "AI oversight", type: "PF", year: 2026 }], seen), { kind: "topic" });
    expect(result.kind).toBe("topic");
    expect(seen.sql).toContain("FROM topics");
    expect(result.results[0].year).toBe("2026");
  });

  it("filters topic format/year and searches provenance as a bound literal", async () => {
    const seen: { sql?: string; values?: unknown[] } = {};
    const result = await searchLibrary(fakeDb([], seen), {
      kind: "topic",
      q: "  NPDL%   ",
      format: "PF",
      year: "2026",
      sort: "alphabetical",
      limit: 10,
      offset: 3,
    });
    expect(result.sort).toBe("alphabetical");
    expect(result.offset).toBe(3);
    expect(seen.sql).toContain("COALESCE(source, '')");
    expect(seen.sql).toContain("format = ?");
    expect(seen.sql).toContain("year = ?");
    expect(seen.sql).toContain("ORDER BY text COLLATE NOCASE ASC, id ASC");
    expect(seen.values).toEqual(["%NPDL\\%%", "PF", "2026", 11, 3]);
  });

  it("uses limit+1 to trim pages and report hasMore", async () => {
    const rows = [
      { id: 3, text: "Third" },
      { id: 2, text: "Second" },
      { id: 1, text: "First" },
    ];
    const seen: { values?: unknown[] } = {};
    const result = await searchLibrary(fakeDb(rows, seen), { limit: 2 });
    expect(result.results).toHaveLength(2);
    expect(result.results.map((item) => item.id)).toEqual([3, 2]);
    expect(result.hasMore).toBe(true);
    expect(seen.values).toEqual([3, 0]);
  });

  it("returns current-corpus facets without changing the response envelope", async () => {
    const queries: string[] = [];
    const db: D1Like = {
      prepare(sql) {
        queries.push(sql);
        return {
          bind(..._values) { return this; },
          async all<T = Record<string, unknown>>() {
            const value = sql.includes("DISTINCT class") ? "policy"
              : sql.includes("DISTINCT season") ? "2025-26"
                : sql.includes("DISTINCT tournament") ? "NPDL Fall"
                  : sql.includes("DISTINCT region") ? "National" : undefined;
            return { results: value ? [{ value }] as T[] : [] };
          },
        };
      },
    };
    const response = await searchLibrary(db, { facets: true, limit: 5 });
    expect(response).toMatchObject({ kind: "resolution", limit: 5, hasMore: false });
    expect(response.facets).toEqual({
      type: ["policy"], format: [], season: ["2025-26"], tournament: ["NPDL Fall"], region: ["National"], year: [],
    });
    expect(queries.filter((sql) => sql.includes("DISTINCT")).length).toBe(4);
  });

  it("returns a useful 400 for malformed pagination or kind", async () => {
    const db = fakeDb([]);
    const badLimit = await handleLibraryRequest(new Request("https://kds.test/api/library?limit=1.5"), db);
    expect(badLimit.status).toBe(400);
    const badKind = await handleLibraryRequest(new Request("https://kds.test/api/library?kind=unknown"), db);
    expect(badKind.status).toBe(400);
    const badSort = await handleLibraryRequest(new Request("https://kds.test/api/library?sort=rank"), db);
    expect(badSort.status).toBe(400);
  });
  it("stops pagination at the last reachable page instead of offering an empty capped page", async () => {
    const rows = Array.from({ length: 21 }, (_, id) => ({ id, text: `Motion ${id}` }));
    const last = await searchLibrary(fakeDb(rows), { offset: 9980, limit: 20 });
    expect(last.results).toHaveLength(20);
    expect(last.hasMore).toBe(false);
    const beyond = await searchLibrary(fakeDb(rows), { offset: 10050, limit: 20 });
    expect(beyond.results).toEqual([]);
    expect(beyond.hasMore).toBe(false);
  });
});
