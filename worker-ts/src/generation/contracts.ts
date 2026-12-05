import type {
  Bill,
  BillList,
  BillSection,
  BillType,
  LDFrameworkSet,
  MotionList,
  MotionType,
  PFBrief,
  RoundSet,
  SideLean,
  ValueCriterion,
  WhereasClause,
} from "./types";

function record(value: unknown, path: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`${path} must be an object`);
  return value as Record<string, unknown>;
}

function list(value: unknown, path: string): unknown[] {
  if (!Array.isArray(value)) throw new Error(`${path} must be an array`);
  return value;
}

function requiredString(value: unknown, path: string): string {
  if (typeof value !== "string" || !value.trim()) throw new Error(`${path} must be a non-empty string`);
  return value.trim();
}

function optionalString(value: unknown, path: string): string | undefined {
  if (value === undefined || value === null) return undefined;
  return requiredString(value, path);
}

function refs(value: unknown, path: string): string[] {
  if (value === undefined || value === null) return [];
  return [...new Set(list(value, path).map((item, index) => requiredString(item, `${path}[${index}]`).toUpperCase()))];
}

function count(items: unknown[], expectedCount: number | undefined, path: string): void {
  if (expectedCount !== undefined && items.length !== expectedCount) {
    throw new Error(`${path} must contain exactly ${expectedCount} items (got ${items.length})`);
  }
}

const MOTION_TYPES = new Set<MotionType>(["policy", "value", "fact"]);
const LEANS = new Set<SideLean>(["prop", "opp", "balanced"]);

export function parseMotionList(value: unknown, expectedCount?: number, requestedType?: MotionType): MotionList {
  const root = record(value, "motion output");
  const items = list(root.motions, "motions");
  count(items, expectedCount, "motions");
  return {
    motions: items.map((raw, index) => {
      const item = record(raw, `motions[${index}]`);
      const motionType = requiredString(item.motion_type, `motions[${index}].motion_type`) as MotionType;
      if (!MOTION_TYPES.has(motionType) || (requestedType && motionType !== requestedType)) {
        throw new Error(`motions[${index}].motion_type is not ${requestedType || "a valid type"}`);
      }
      return {
        motion: requiredString(item.motion, `motions[${index}].motion`),
        motion_type: motionType,
        rationale: optionalString(item.rationale, `motions[${index}].rationale`),
        debatability_note: optionalString(item.debatability_note, `motions[${index}].debatability_note`),
        source_refs: refs(item.source_refs, `motions[${index}].source_refs`),
      };
    }),
  };
}

export function parseRoundSet(value: unknown, expectedCount?: number): RoundSet {
  const root = record(value, "round-set output");
  const items = list(root.motions, "motions");
  count(items, expectedCount, "motions");
  return {
    theme: optionalString(root.theme, "theme"),
    focus: optionalString(root.focus, "focus"),
    motions: items.map((raw, index) => {
      const item = record(raw, `motions[${index}]`);
      const motionType = requiredString(item.motion_type, `motions[${index}].motion_type`) as MotionType;
      const lean = requiredString(item.lean, `motions[${index}].lean`) as SideLean;
      if (!MOTION_TYPES.has(motionType) || !LEANS.has(lean)) throw new Error(`invalid motion type or lean at motions[${index}]`);
      return {
        motion: requiredString(item.motion, `motions[${index}].motion`),
        motion_type: motionType,
        lean,
        prop_burden: optionalString(item.prop_burden, `motions[${index}].prop_burden`),
        opp_burden: optionalString(item.opp_burden, `motions[${index}].opp_burden`),
        note: optionalString(item.note, `motions[${index}].note`),
        source_refs: refs(item.source_refs, `motions[${index}].source_refs`),
      };
    }),
  };
}

export function parseLDFrameworkSet(value: unknown, expectedCount?: number): LDFrameworkSet {
  const root = record(value, "LD framework output");
  const items = list(root.frameworks, "frameworks");
  count(items, expectedCount, "frameworks");
  return {
    resolution: optionalString(root.resolution, "resolution"),
    frameworks: items.map((raw, index) => {
      const item = record(raw, `frameworks[${index}]`);
      return {
        value: requiredString(item.value, `frameworks[${index}].value`),
        criterion: requiredString(item.criterion, `frameworks[${index}].criterion`),
        why_it_wins: optionalString(item.why_it_wins, `frameworks[${index}].why_it_wins`),
        clash: optionalString(item.clash, `frameworks[${index}].clash`),
        resolution_link: optionalString(item.resolution_link, `frameworks[${index}].resolution_link`),
        weighing_test: optionalString(item.weighing_test, `frameworks[${index}].weighing_test`),
      } as ValueCriterion;
    }),
  };
}

export function parsePFBrief(value: unknown, expectedCount?: number): PFBrief {
  const root = record(value, "PF brief output");
  const items = list(root.framings, "framings");
  count(items, expectedCount, "framings");
  return {
    resolution: optionalString(root.resolution, "resolution"),
    framings: items.map((raw, index) => {
      const item = record(raw, `framings[${index}]`);
      return {
        framework: requiredString(item.framework, `framings[${index}].framework`),
        pro_framing: requiredString(item.pro_framing, `framings[${index}].pro_framing`),
        con_framing: requiredString(item.con_framing, `framings[${index}].con_framing`),
        evidence_hook: optionalString(item.evidence_hook, `framings[${index}].evidence_hook`),
        source_refs: refs(item.source_refs, `framings[${index}].source_refs`),
      };
    }),
  };
}

function parseSections(value: unknown, path: string): BillSection[] {
  return list(value, path).map((raw, index) => {
    const item = record(raw, `${path}[${index}]`);
    if (typeof item.number !== "number" || !Number.isInteger(item.number) || item.number < 1) throw new Error(`${path}[${index}].number must be a positive integer`);
    return {
      number: item.number,
      heading: optionalString(item.heading, `${path}[${index}].heading`),
      text: requiredString(item.text, `${path}[${index}].text`),
    };
  });
}

function parseWhereas(value: unknown, path: string): WhereasClause[] {
  return list(value, path).map((raw, index) => {
    const item = record(raw, `${path}[${index}]`);
    if (typeof item.order !== "number" || !Number.isInteger(item.order) || item.order < 1) throw new Error(`${path}[${index}].order must be a positive integer`);
    return {
      order: item.order,
      text: requiredString(item.text, `${path}[${index}].text`),
      source_refs: refs(item.source_refs, `${path}[${index}].source_refs`),
    };
  });
}

export function parseBillList(value: unknown, type: BillType, expectedCount?: number): BillList {
  const root = record(value, "bill output");
  const items = list(root.bills, "bills");
  count(items, expectedCount, "bills");
  return {
    bills: items.map((raw, index) => {
      const item = record(raw, `bills[${index}]`);
      const billType = requiredString(item.bill_type, `bills[${index}].bill_type`) as BillType;
      if (billType !== type) throw new Error(`bills[${index}].bill_type must be ${type}`);
      const sections = parseSections(item.sections, `bills[${index}].sections`);
      const whereasClauses = parseWhereas(item.whereas_clauses, `bills[${index}].whereas_clauses`);
      const resolvedClause = item.resolved_clause === null ? null : optionalString(item.resolved_clause, `bills[${index}].resolved_clause`) ?? null;
      if (type === "bill" && (!sections.length || whereasClauses.length || resolvedClause !== null)) throw new Error(`bills[${index}] must contain sections only`);
      if (type === "resolution" && (sections.length || !whereasClauses.length || !resolvedClause)) throw new Error(`bills[${index}] must contain WHEREAS clauses and one resolved clause`);
      return {
        title: requiredString(item.title, `bills[${index}].title`),
        bill_type: billType,
        sections,
        whereas_clauses: whereasClauses,
        resolved_clause: resolvedClause,
        sponsor_note: optionalString(item.sponsor_note, `bills[${index}].sponsor_note`),
        rationale: optionalString(item.rationale, `bills[${index}].rationale`),
        source_refs: refs(item.source_refs, `bills[${index}].source_refs`),
      } as Bill;
    }),
  };
}

