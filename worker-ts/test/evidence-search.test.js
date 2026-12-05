import { describe, expect, it } from "vitest";
import { buildKutCardsUrl, evidenceQueryAdvice, normalizeEvidenceSearch } from "../public/evidence-search.js";

describe("free-first evidence search", () => {
  it("builds the public archive's real filter URL", () => {
    const url = new URL(buildKutCardsUrl({ q: '"carbon leakage" link', year: "2024", organization: "Open Evidence", category: "Disadvantage" }));
    expect(url.origin).toBe("https://www.kut.cards");
    expect(url.pathname).toBe("/archive");
    expect(url.searchParams.get("q")).toBe('"carbon leakage" link');
    expect(url.searchParams.get("organization")).toBe("Open Evidence");
    expect(url.searchParams.get("category")).toBe("Disadvantage");
    expect(url.searchParams.get("year")).toBe("2024");
  });

  it("bounds and validates filters rather than forwarding arbitrary values", () => {
    expect(normalizeEvidenceSearch({ q: "  ai\n  safety ", year: "1999", category: "Anything" })).toEqual({ q: "ai safety", year: "", organization: "", category: "" });
  });

  it("coaches toward a round job and source verification", () => {
    expect(evidenceQueryAdvice({ q: "surveillance" })).toContain("round job");
    expect(evidenceQueryAdvice({ q: "surveillance solvency answer", year: "2024" })).toContain("original article");
  });
});
