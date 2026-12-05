import type { MotionType } from "./types";

export type QualitySeverity = "warning" | "error";

export interface QualityIssue {
  code: string;
  path: string;
  detail: string;
  severity: QualitySeverity;
}

export interface QualityReport {
  issues: QualityIssue[];
  hardFail: boolean;
}

const FILLER = [
  /\bit is important to note\b/i,
  /\bin conclusion\b/i,
  /\bin today's (?:world|society)\b/i,
  /\bthere are many (?:factors|reasons|ways)\b/i,
  /\bplays? a (?:crucial|key|important|vital) role\b/i,
  /\bdelve(?:s|d)? into\b/i,
  /\bmultifaceted\b/i,
  /\bvarious aspects of\b/i,
];
const SOURCE_REF = /\bN\d+\b/gi;
const ACTOR = /\b(this house|the (?:u\.?s\.?|eu|european union|federal government|government|congress|epa|fcc|hhs)|[A-Z][a-z]+(?:\s+[A-Z][a-z]+){0,3})\b/;
const POLICY_MECHANISM = /\b(ban|mandate|tax|subsid(?:y|ize|ise)|decriminali[sz]e|nationali[sz]e|require|abolish|condition|cap|fund|license|regulate|prohibit|allow|purchase|ration|fine|enforce|withdraw)\b/i;
const FACT_ANCHOR = /(?:\b\d+(?:\.\d+)?\b|\b(?:by|within|over|between|from)\s+\d|\b(?:more|less|higher|lower|increase|decrease|effective|rate|percent|per cent)\b)/i;

export function normalizeGeneratedText(value: string): string {
  return value
    .normalize("NFKC")
    .toLocaleLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function tokenSet(value: string): Set<string> {
  return new Set(normalizeGeneratedText(value).split(" ").filter(Boolean));
}

function jaccard(left: string, right: string): number {
  const a = tokenSet(left);
  const b = tokenSet(right);
  if (!a.size && !b.size) return 1;
  let intersection = 0;
  for (const token of a) if (b.has(token)) intersection++;
  return intersection / (a.size + b.size - intersection);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function textEntries(value: unknown, path = ""): Array<[string, string]> {
  if (typeof value === "string") return [[path || "$", value]];
  if (Array.isArray(value)) {
    return value.flatMap((item, index) => textEntries(item, `${path}[${index}]`));
  }
  if (!isRecord(value)) return [];
  return Object.entries(value).flatMap(([key, item]) =>
    textEntries(item, path ? `${path}.${key}` : key),
  );
}

function principalItems(value: Record<string, unknown>): Array<[string, string]> {
  const candidates: Array<[string, string[]]> = [
    ["motions", ["motion"]],
    ["frameworks", ["value", "criterion"]],
    ["framings", ["framework", "pro_framing", "con_framing"]],
    ["bills", ["title"]],
    ["arguments", ["claim"]],
  ];
  for (const [key, fields] of candidates) {
    const list = value[key];
    if (!Array.isArray(list)) continue;
    return list.flatMap((item, index) => {
      if (!isRecord(item)) return [];
      const text = fields
        .map((field) => item[field])
        .filter((field): field is string => typeof field === "string" && Boolean(field.trim()))
        .join(" ");
      return text ? ([[`${key}[${index}]`, text]] as Array<[string, string]>) : [];
    });
  }
  return [];
}

function issue(
  code: string,
  path: string,
  detail: string,
  severity: QualitySeverity = "warning",
): QualityIssue {
  return { code, path, detail, severity };
}

export interface QualityOptions {
  profile?: "policy" | "fact" | "value" | "round_set" | "ld_framework" | "pf_brief" | "bill" | "drill";
  expectedCount?: number;
  sourceIds?: ReadonlySet<string>;
}

/** Deterministic lint; style observations are warnings, unsafe duplication/provenance are errors. */
export function validateGeneratedPayload(
  value: unknown,
  options: QualityOptions = {},
): QualityReport {
  const issues: QualityIssue[] = [];
  if (!isRecord(value)) {
    return { issues: [issue("shape", "$", "output must be a JSON object", "error")], hardFail: true };
  }

  const items = principalItems(value);
  if (options.expectedCount !== undefined && items.length !== options.expectedCount) {
    const key = Object.keys(value).find((candidate) => Array.isArray(value[candidate])) || "$";
    issues.push(issue("cardinality", key, `expected ${options.expectedCount} items, got ${items.length}`, "error"));
  }

  const exact = new Map<string, string>();
  for (const [path, text] of items) {
    const normalized = normalizeGeneratedText(text);
    const previous = exact.get(normalized);
    if (previous) issues.push(issue("duplicate", path, `duplicates ${previous}`, "error"));
    else exact.set(normalized, path);
    const filler = FILLER.find((pattern) => pattern.test(text));
    if (filler) issues.push(issue("filler", path, `contains generic phrase ${filler}`, "warning"));
  }

  for (let i = 0; i < items.length; i++) {
    for (let j = i + 1; j < items.length; j++) {
      const similarity = jaccard(items[i][1], items[j][1]);
      if (similarity >= 0.9) {
        issues.push(issue("near_duplicate", items[j][0], `${Math.round(similarity * 100)}% similar to ${items[i][0]}`, "error"));
      }
    }
  }

  const leads = new Map<string, string>();
  for (const [path, text] of items) {
    const lead = normalizeGeneratedText(text).split(" ").slice(0, 4).join(" ");
    if (lead.length >= 15 && leads.has(lead)) {
      issues.push(issue("repeated_template", path, `reuses opening from ${leads.get(lead)}`, "warning"));
    } else if (lead) {
      leads.set(lead, path);
    }
  }

  if (options.sourceIds && options.sourceIds.size) {
    for (const [path, text] of textEntries(value)) {
      if (!path.toLocaleLowerCase().includes("source") && !SOURCE_REF.test(text)) continue;
      SOURCE_REF.lastIndex = 0;
      for (const ref of text.matchAll(SOURCE_REF)) {
        const id = ref[0].toUpperCase();
        if (!options.sourceIds.has(id)) {
          issues.push(issue("unknown_source", path, `${id} is absent from supplied evidence`, "error"));
        }
      }
    }
  }

  if (options.profile === "policy" || options.profile === "round_set") {
    for (const [path, text] of items) {
      if (!ACTOR.test(text)) issues.push(issue("missing_actor", path, "no concrete actor detected"));
      if (!POLICY_MECHANISM.test(text)) issues.push(issue("missing_mechanism", path, "no concrete instrument detected"));
    }
  }
  if (options.profile === "fact") {
    for (const [path, text] of items) {
      if (!FACT_ANCHOR.test(text)) issues.push(issue("missing_measurement", path, "no measurable or time anchor detected"));
    }
  }

  const budgets: Record<string, number> = {
    motion: 240,
    rationale: 180,
    debatability_note: 180,
    focus: 180,
    prop_burden: 220,
    opp_burden: 220,
    note: 220,
    why_it_wins: 240,
    clash: 240,
    evidence_hook: 320,
  };
  for (const [path, text] of textEntries(value)) {
    const field = path.split(".").at(-1) || "";
    const budget = budgets[field];
    if (budget !== undefined && text.length > budget) {
      issues.push(issue("verbosity", path, `${text.length} characters exceeds ${budget}`));
    }
  }
  return { issues, hardFail: issues.some((item) => item.severity === "error") };
}

export function motionProfile(type: MotionType): QualityOptions["profile"] {
  return type === "policy" ? "policy" : type === "fact" ? "fact" : "value";
}

