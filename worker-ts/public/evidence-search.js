const CATEGORIES = new Set(["Affirmative", "Blocks", "Counterplan", "Disadvantage", "Evidence", "Kritik", "Negative", "Topicality"]);

function clean(value, max = 160) {
  return String(value || "").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
}

export function normalizeEvidenceSearch(input = {}) {
  const year = /^20\d{2}$/.test(String(input.year || "")) ? String(input.year) : "";
  const category = CATEGORIES.has(String(input.category || "")) ? String(input.category) : "";
  return Object.freeze({
    q: clean(input.q),
    year,
    organization: clean(input.organization, 60),
    category,
  });
}

export function buildKutCardsUrl(input = {}) {
  const values = normalizeEvidenceSearch(input);
  const url = new URL("https://www.kut.cards/archive");
  url.searchParams.set("page", "1");
  url.searchParams.set("q", values.q);
  url.searchParams.set("organization", values.organization);
  url.searchParams.set("category", values.category);
  url.searchParams.set("year", values.year);
  return url.href;
}

export function evidenceQueryAdvice(input = {}) {
  const values = normalizeEvidenceSearch(input);
  if (!values.q) return "Add the argument and its job: link, solvency, impact, answer, or comparison.";
  const words = values.q.toLowerCase().match(/[a-z0-9]+/g) || [];
  const jobs = ["uniqueness", "link", "solvency", "impact", "answer", "at", "turn", "framework", "topicality", "definition", "evidence"];
  const hasJob = jobs.some((job) => words.includes(job));
  const notes = [];
  if (words.length < 3) notes.push("Add an actor, mechanism, or exact phrase.");
  if (!hasJob) notes.push("Add a round job: link, solvency, answer, turn, or impact.");
  if (!/[\"“”]/.test(values.q) && words.length > 6) notes.push("Quote the distinctive phrase.");
  notes.push("Verify the original article.");
  return notes.join(" ");
}

export const EVIDENCE_CATEGORIES = Object.freeze([...CATEGORIES]);
