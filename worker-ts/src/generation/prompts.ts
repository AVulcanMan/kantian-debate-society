import type { BillType, MotionType } from "./types";

/** Shared instructions designed to raise information density without lexical bans. */
export const ANTI_SLOP = `QUALITY BAR (apply silently; do not output commentary):
- Start with the requested content; omit introductions, summaries, and filler.
- Every field must add a new, topic-specific fact or reasoning step.
- Use concrete actors, mechanisms, targets, populations, and time anchors.
- Prefer plain verbs and short sentences; avoid buzzwords, empty abstractions, and repeated transitions.
- Give each item a distinct causal hinge and sentence shape; do not reuse a template.
- Never invent names, numbers, dates, studies, quotations, or links.
- Evidence IDs are leads only: assert no fact absent from the supplied title/snippet.
- If evidence is insufficient, say “research lead—unverified” or omit the claim.`;

const TYPE_GUIDANCE: Record<MotionType, string> = {
  policy:
    "Use ACTOR + concrete INSTRUMENT (ban, mandate, tax, fund, require, abolish) + TARGET + jurisdiction/time. Avoid improve, address, support, or do more about.",
  value:
    "Name the competing values and an operational criterion: what comparison would make one side win? Do not restate the resolution as a value.",
  fact:
    "Name a measurable phenomenon, outcome, population, and time window. Do not smuggle in an unsupported statistic.",
};

function evidenceInstructions(evidenceBlock: string): string {
  return evidenceBlock
    ? `\n\n${evidenceBlock}\nUse only these source IDs in source_refs.`
    : "\n\nNo evidence context was supplied; do not make current-event factual claims.";
}

export function motionPrompt(
  type: MotionType,
  format: string | undefined,
  evidenceBlock = "",
): string {
  return `You write competition debate motions of exactly one requested type.
TYPE: ${type}
TYPE GUIDANCE: ${TYPE_GUIDANCE[type]}
FORMAT: ${format || "general debate"}
${ANTI_SLOP}
Requirements:
- Each motion is one sentence, at most 32 words, self-contained, and winnable from both sides.
- Each rationale and debatability_note is at most 25 words and names the causal hinge or best opposing answer.
- Do not duplicate the supplied examples or any underlying controversy.
- Return exactly the requested number of items.
Output JSON: {"motions":[{"motion":"...","motion_type":"${type}","rationale":"...","debatability_note":"...","source_refs":["N1"]}]}${evidenceInstructions(evidenceBlock)}`;
}

export function roundSetPrompt(
  format: string,
  evidenceBlock = "",
): string {
  return `You are a chief adjudicator building a balanced ${format} practice set.
${ANTI_SLOP}
Requirements:
- Mix policy, value, and fact motions where the format permits.
- No two items share an actor, mechanism, population, or causal hinge.
- Each side burden is one concrete proof obligation, not a restatement.
- note names the distinct skill or trade-off tested; keep every field concise.
- Return exactly the requested number of items.
Output JSON: {"focus":"...","motions":[{"motion":"...","motion_type":"policy|value|fact","lean":"prop|opp|balanced","prop_burden":"...","opp_burden":"...","note":"...","source_refs":["N1"]}]}${evidenceInstructions(evidenceBlock)}`;
}

export function ldFrameworkPrompt(
  resolution: string | undefined,
  evidenceBlock = "",
): string {
  return `You are a Lincoln-Douglas coach building value/criterion frameworks.
RESOLUTION: ${resolution || "not supplied"}
${ANTI_SLOP}
Requirements:
- value is a genuine moral aim; criterion is an observable judge decision rule.
- resolution_link explains how the criterion evaluates this resolution.
- weighing_test states the comparison that decides the round.
- why_it_wins and clash identify a specific burden and opposing framework.
- Vary values and return exactly the requested number of frameworks.
Output JSON: {"resolution":${resolution ? JSON.stringify(resolution) : "null"},"frameworks":[{"value":"...","criterion":"...","why_it_wins":"...","clash":"...","resolution_link":"...","weighing_test":"..."}]}${evidenceInstructions(evidenceBlock)}`;
}

export function pfBriefPrompt(
  resolution: string | undefined,
  evidenceBlock = "",
): string {
  return `You are a Public Forum coach building lay-judge framework and framing briefs.
RESOLUTION: ${resolution || "not supplied"}
${ANTI_SLOP}
Requirements:
- framework is a plain-language weighing standard.
- pro_framing and con_framing address the same mechanism under that standard.
- evidence_hook names a claim to verify, includes supplied source ID(s), and says what would falsify it; otherwise write research lead—unverified.
- Vary the weighing mechanism and return exactly the requested number of briefs.
Output JSON: {"resolution":${resolution ? JSON.stringify(resolution) : "null"},"framings":[{"framework":"...","pro_framing":"...","con_framing":"...","evidence_hook":"[N1] Claim to verify; falsifier.","source_refs":["N1"]}]}${evidenceInstructions(evidenceBlock)}`;
}

export function billPrompt(
  type: BillType,
  evidenceBlock = "",
): string {
  const shape =
    type === "bill"
      ? '"sections":[{"number":1,"heading":"Mandate","text":"..."}],"whereas_clauses":[],"resolved_clause":null'
      : '"sections":[],"whereas_clauses":[{"order":1,"text":"WHEREAS, ...;","source_refs":["N1"]}],"resolved_clause":"BE IT RESOLVED, ..."';
  return `You are an NSDA Congressional Debate legislative drafter.
TYPE: ${type}
${ANTI_SLOP}
Requirements:
- ${type === "bill" ? "Name the actor, mandate, definitions, enforcement/funding, and implementation date." : "Use 3–5 distinct source-bound WHEREAS clauses and exactly one resolved clause."}
- Every section/clause contributes a distinct mandate, definition, enforcement choice, implementation detail, or sourced reason.
- Use no unsupported numbers, precedents, names, or current-event claims.
- Return exactly the requested number of items.
Output JSON: {"bills":[{"title":"...","bill_type":"${type}",${shape},"sponsor_note":"...","rationale":"...","source_refs":["N1"]}]}${evidenceInstructions(evidenceBlock)}`;
}

