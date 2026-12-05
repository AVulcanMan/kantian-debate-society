import { describe, expect, it } from "vitest";
import { DRILLS } from "../public/drill-data.js";
import {
  chooseScenario,
  countWords,
  dailyDrill,
  economyLadder,
  emptyProgress,
  filterDrills,
  normalizeWordTargets,
  practicePrompt,
  progressSummary,
  recordProgress,
  wordEconomyResult,
} from "../public/drill-core.js";

describe("KDS reusable drill data", () => {
  it("ships a diverse, reusable bank with multiple original scenarios", () => {
    expect(DRILLS.length).toBeGreaterThanOrEqual(38);
    expect(new Set(DRILLS.map((item) => item.skillGroup)).size).toBeGreaterThanOrEqual(8);
    expect(DRILLS.every((item) => item.scenarios.length >= 2)).toBe(true);
    expect(new Set(DRILLS.flatMap((item) => item.formats)).size).toBeGreaterThanOrEqual(5);
    expect(DRILLS.some((item) => item.id === "word-economy-ladder")).toBe(true);
    expect(DRILLS.some((item) => item.id === "kritik-link-specificity")).toBe(true);
    expect(DRILLS.some((item) => item.id === "theory-shell-construction")).toBe(true);
    expect(DRILLS.some((item) => item.id === "theory-story-to-shell")).toBe(true);
    expect(DRILLS.some((item) => item.id === "theory-response-workbench")).toBe(true);
    expect(DRILLS.some((item) => item.id === "theory-paradigmatic-issues")).toBe(true);
  });

  it("covers theory construction, response, and paradigmatic issues with realistic violations", () => {
    const theory = DRILLS.filter((item) => item.skillGroup === "theory");
    const scenarios = theory.flatMap((item) => item.scenarios);
    expect(theory.length).toBeGreaterThanOrEqual(7);
    expect(scenarios.some((item) => item.id === "refuses-every-poi")).toBe(true);
    expect(scenarios.some((item) => item.id === "tiny-pic-carveout")).toBe(true);
    expect(scenarios.some((item) => item.id === "answer-pics-bad")).toBe(true);
    expect(scenarios.some((item) => item.id === "friv-shell-rvi")).toBe(true);
    const newModules = theory.filter((item) => ["theory-story-to-shell", "theory-response-workbench", "theory-paradigmatic-issues"].includes(item.id));
    expect(newModules).toHaveLength(3);
    expect(newModules.every((item) => item.stages.length >= 3)).toBe(true);
  });

  it("includes articulation reps and traceable real-round situations", () => {
    const articulation = DRILLS.filter((item) => item.id.startsWith("articulation-"));
    expect(articulation).toHaveLength(3);
    expect(articulation.every((item) => item.scenarios.length >= 2)).toBe(true);
    const sourced = DRILLS.flatMap((item) => item.scenarios).filter((scenario) => scenario.source?.url);
    expect(sourced.length).toBeGreaterThanOrEqual(36);
    expect(sourced.some((scenario) => scenario.source.url.includes("youtube.com/watch"))).toBe(true);
    expect(sourced.some((scenario) => scenario.source.url.includes("kut.cards/archive"))).toBe(true);
    expect(new Set(sourced.map((scenario) => scenario.source.url).filter((url) => url.includes("youtube.com/watch"))).size).toBeGreaterThanOrEqual(12);
  });

  it("does not reduce the live-compression curriculum to the old 50/25/15 ladder", () => {
    const compression = DRILLS.find((item) => item.id === "word-economy-ladder");
    expect(compression.stages.map((stage) => stage.wordLimit)).toEqual([90, 65, 34]);
    expect(compression.stages.map((stage) => stage.timeLimitSec)).toEqual([75, 35, 20]);
  });
});

describe("pure drill routines", () => {
  it("counts Unicode words while ignoring punctuation and emoji", () => {
    expect(countWords("  Link—turns, need warrants!  ")).toBe(4);
    expect(countWords("こんにちは 世界 🌎")).toBe(2);
    expect(countWords("\n\t")).toBe(0);
  });

  it("normalizes a word ladder and grades a response against a target", () => {
    expect(normalizeWordTargets([15, 50, 25, 25, -2, "bad"])).toEqual([50, 25, 15]);
    expect(wordEconomyResult("One clear warrant beats three vague claims.", 5)).toMatchObject({ words: 7, target: 5, withinLimit: false, overBy: 2 });
    expect(economyLadder("Keep the link specific.").map((item) => item.target)).toEqual([50, 25, 15]);
  });

  it("selects the same daily drill and scenario for the same seed", () => {
    expect(dailyDrill("2026-09-16").id).toBe(dailyDrill("2026-09-16").id);
    const item = dailyDrill("2026-09-16");
    expect(chooseScenario(item, "round-42").id).toBe(chooseScenario(item, "round-42").id);
    expect(practicePrompt(item, chooseScenario(item, "round-42"))).toContain(item.title);
  });

  it("filters by format and skill without mutating the source bank", () => {
    const before = DRILLS.length;
    const kritik = filterDrills({ skillGroup: "kritiks", format: "LD" });
    expect(kritik.length).toBeGreaterThan(0);
    expect(kritik.every((item) => item.formats.includes("LD"))).toBe(true);
    expect(DRILLS.length).toBe(before);
  });

  it("keeps local progress bounded and computes consecutive-day streaks", () => {
    let progress = emptyProgress();
    progress = recordProgress(progress, DRILLS[0].id, { score: 11, date: "2026-09-15", scenarioId: DRILLS[0].scenarios[0].id });
    progress = recordProgress(progress, DRILLS[1].id, { score: 7.25, date: "2026-09-16" });
    expect(progress.scores[DRILLS[0].id]).toBe(10);
    expect(progress.scores[DRILLS[1].id]).toBe(7.3);
    expect(progress.streak).toBe(2);
    expect(progressSummary(progress)).toMatchObject({ completed: 2, total: DRILLS.length, percent: Math.round((2 / DRILLS.length) * 100), streak: 2 });

    for (let index = 0; index < 230; index += 1) {
      progress = recordProgress(progress, `local-${index}`, { date: "2026-09-20" });
    }
    expect(progress.attempts.length).toBeLessThanOrEqual(200);
    expect(progress.completed.length).toBeLessThanOrEqual(232);
  });
});
