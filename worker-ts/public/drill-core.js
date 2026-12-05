/* Pure, browser-safe routines used by the practice page.
 * No network, clock, storage, or AI calls happen here.  That makes the same
 * routines safe to use for local-first practice and easy to test in Vitest. */

import { DRILLS, DRILL_INDEX } from "./drill-data.js";

const DEFAULT_LADDER = Object.freeze([50, 25, 15]);
const MAX_HISTORY = 200;
const MAX_SCORE = 10;

function cleanText(value) {
  return typeof value === "string" ? value.normalize("NFC").trim() : "";
}

/** Count spoken words without splitting emoji or non-Latin scripts into junk.
 * Intl.Segmenter is available in modern browsers; the fallback keeps the
 * familiar debate convention of whitespace-delimited tokens. */
export function countWords(value) {
  const text = cleanText(value);
  if (!text) return 0;
  try {
    if (typeof Intl !== "undefined" && typeof Intl.Segmenter === "function") {
      const segmenter = new Intl.Segmenter(undefined, { granularity: "word" });
      let count = 0;
      for (const segment of segmenter.segment(text)) {
        if (segment.isWordLike) count += 1;
      }
      return count;
    }
  } catch (_) {
    // An exotic locale should still get the deterministic fallback.
  }
  return text.split(/\s+/u).filter(Boolean).length;
}

export function normalizeWordTargets(targets = DEFAULT_LADDER) {
  const values = Array.from(new Set((Array.isArray(targets) ? targets : DEFAULT_LADDER)
    .map((value) => Number(value))
    .filter((value) => Number.isFinite(value) && value > 0 && value <= 1000)
    .map((value) => Math.round(value))))
    .sort((a, b) => b - a);
  return values.length ? values : [...DEFAULT_LADDER];
}

export function wordEconomyResult(text, target) {
  const limit = Math.max(1, Math.round(Number(target) || DEFAULT_LADDER.at(-1)));
  const words = countWords(text);
  const overBy = Math.max(0, words - limit);
  return Object.freeze({
    words,
    target: limit,
    withinLimit: words <= limit,
    overBy,
    utilization: limit ? Math.min(1, words / limit) : 1,
  });
}

export function economyLadder(text, targets = DEFAULT_LADDER) {
  return Object.freeze(normalizeWordTargets(targets).map((target) => wordEconomyResult(text, target)));
}

function hash(value) {
  let result = 2166136261;
  for (const character of String(value)) {
    result ^= character.codePointAt(0);
    result = Math.imul(result, 16777619);
  }
  return result >>> 0;
}

function stableDate(value = new Date()) {
  if (typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/u.test(value)) return value;
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return "1970-01-01";
  return date.toISOString().slice(0, 10);
}

function asArray(items = DRILLS) {
  return Array.isArray(items) ? items.filter((item) => item && typeof item.id === "string") : [];
}

export function chooseDeterministic(items, seed = "0") {
  const pool = asArray(items);
  if (!pool.length) return undefined;
  return pool[hash(seed) % pool.length];
}

export function dailyDrill(date = new Date(), items = DRILLS) {
  const day = stableDate(date);
  return chooseDeterministic(items, `kds:${day}`);
}

export function getDrill(id, items = DRILLS) {
  if (typeof id !== "string") return undefined;
  const list = asArray(items);
  if (items === DRILLS && DRILL_INDEX[id]) return DRILL_INDEX[id];
  return list.find((item) => item.id === id);
}

export function filterDrills({ format, skill, skillGroup, difficulty, tag } = {}, items = DRILLS) {
  const wantedFormat = cleanText(format).toLowerCase();
  const wantedSkill = cleanText(skill).toLowerCase();
  const wantedGroup = cleanText(skillGroup).toLowerCase();
  const wantedDifficulty = cleanText(difficulty).toLowerCase();
  const wantedTag = cleanText(tag).toLowerCase();
  return asArray(items).filter((item) => (
    (!wantedFormat || item.formats?.some((value) => String(value).toLowerCase() === wantedFormat))
    && (!wantedSkill || String(item.skill).toLowerCase() === wantedSkill)
    && (!wantedGroup || String(item.skillGroup).toLowerCase() === wantedGroup)
    && (!wantedDifficulty || String(item.difficulty).toLowerCase() === wantedDifficulty)
    && (!wantedTag || item.tags?.some((value) => String(value).toLowerCase() === wantedTag))
  ));
}

export function chooseScenario(item, seed = "0") {
  const scenarios = Array.isArray(item?.scenarios) ? item.scenarios.filter(Boolean) : [];
  if (!scenarios.length) return undefined;
  return scenarios[hash(`${item.id || "drill"}:${seed}`) % scenarios.length];
}

export function practicePrompt(item, scenario, { target, wordTargets } = {}) {
  const selected = scenario || chooseScenario(item, "0");
  if (!item || !selected) return "";
  const targets = normalizeWordTargets(wordTargets);
  const line = target ? ` Hit a ${Math.max(1, Math.round(Number(target)))}-word ceiling.` : "";
  return `${item.title}: ${selected.task}${line} Targets: ${targets.join(" / ")} words.`;
}

export function emptyProgress() {
  return { version: 1, completed: [], attempts: [], scores: {}, streak: 0, lastDate: null };
}

function boundedDate(value) {
  return stableDate(value);
}

function boundedScore(value) {
  const score = Number(value);
  if (!Number.isFinite(score)) return undefined;
  return Math.max(0, Math.min(MAX_SCORE, Math.round(score * 10) / 10));
}

/** Merge a local completion into a progress object without allowing unbounded
 * history or arbitrary object values from localStorage. */
export function recordProgress(progress, drillId, { score, date = new Date(), scenarioId } = {}) {
  const current = progress && typeof progress === "object" ? progress : emptyProgress();
  const next = emptyProgress();
  const day = boundedDate(date);
  const id = typeof drillId === "string" ? drillId.trim().slice(0, 80) : "";
  next.completed = Array.isArray(current.completed) ? current.completed.filter((value) => typeof value === "string").slice(-MAX_HISTORY) : [];
  next.attempts = Array.isArray(current.attempts) ? current.attempts.filter((value) => value && typeof value === "object").slice(-MAX_HISTORY) : [];
  next.scores = current.scores && typeof current.scores === "object" ? Object.fromEntries(Object.entries(current.scores).slice(-MAX_HISTORY)) : {};
  next.streak = Number.isFinite(Number(current.streak)) ? Math.max(0, Math.min(MAX_HISTORY, Math.floor(Number(current.streak)))) : 0;
  next.lastDate = typeof current.lastDate === "string" ? current.lastDate.slice(0, 10) : null;
  if (!id) return next;

  if (!next.completed.includes(id)) next.completed.push(id);
  const attempt = { drillId: id, date: day };
  if (typeof scenarioId === "string" && scenarioId.trim()) attempt.scenarioId = scenarioId.trim().slice(0, 80);
  const cleanScore = boundedScore(score);
  if (cleanScore !== undefined) {
    attempt.score = cleanScore;
    next.scores[id] = cleanScore;
  }
  next.attempts.push(attempt);
  next.attempts = next.attempts.slice(-MAX_HISTORY);
  if (next.lastDate === day) return next;
  const yesterday = new Date(`${day}T00:00:00.000Z`);
  yesterday.setUTCDate(yesterday.getUTCDate() - 1);
  next.streak = next.lastDate === yesterday.toISOString().slice(0, 10) ? next.streak + 1 : 1;
  next.lastDate = day;
  return next;
}

export function progressSummary(progress, items = DRILLS) {
  const current = progress && typeof progress === "object" ? progress : emptyProgress();
  const completed = Array.isArray(current.completed) ? current.completed.filter((id) => getDrill(id, items)) : [];
  const total = asArray(items).length;
  return Object.freeze({
    completed: completed.length,
    total,
    percent: total ? Math.round((completed.length / total) * 100) : 0,
    streak: Math.max(0, Number(current.streak) || 0),
    lastDate: typeof current.lastDate === "string" ? current.lastDate : null,
  });
}

export const DRILL_CONSTANTS = Object.freeze({ DEFAULT_LADDER, MAX_HISTORY, MAX_SCORE });

if (typeof globalThis !== "undefined") {
  globalThis.KDSDrillCore = Object.freeze({
    countWords,
    normalizeWordTargets,
    wordEconomyResult,
    economyLadder,
    chooseDeterministic,
    dailyDrill,
    getDrill,
    filterDrills,
    chooseScenario,
    practicePrompt,
    emptyProgress,
    recordProgress,
    progressSummary,
    DRILL_CONSTANTS,
  });
}
