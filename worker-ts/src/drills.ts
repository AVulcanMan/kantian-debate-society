/** AI-assisted debate drills. The provider call is one native Workers AI
 * JSON-mode invocation per action; all input/output bounds are deterministic. */

import { ANTI_SLOP } from "./generation/prompts";
import { generateWorkersAIJson, isWorkersAILimitError } from "./generation/workers-ai";
import type { WorkersAIConfig, WorkersAIBinding } from "./generation/types";
import { canonicalCacheKey, QuotaExceededError, type GenerationStore } from "./repository";

export interface DrillArgument {
  claim: string;
  warrant?: string;
  impact?: string;
  side?: "pro" | "con" | "affirmative" | "negative" | string;
  source_refs?: string[];
  source_quote?: string;
}

export interface RefutationDrill {
  target: string;
  prompt: string;
  constraints: string[];
  hints: string[];
  source_refs?: string[];
}

export interface RefutationGrade {
  score: number;
  clash_type: "link" | "warrant" | "impact" | "evidence" | "comparative";
  feedback: string;
  next_move: string;
  source_refs?: string[];
}

export interface DrillEnvLike {
  AI?: WorkersAIBinding;
  AI_MODEL?: string;
}

export interface DrillServiceOptions {
  workersAI?: WorkersAIConfig;
  generate?: <T>(system: string, user: string) => Promise<T>;
}

export class DrillError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
    this.name = "DrillError";
  }
}

const MAX_TEXT = 2_000;
const MAX_REFS = 8;

function field(value: unknown, name: string, required = false): string | undefined {
  if (typeof value !== "string") {
    if (required) throw new DrillError(400, `${name} must be a non-empty string`);
    return undefined;
  }
  const clean = value.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim();
  if (!clean && required) throw new DrillError(400, `${name} must be a non-empty string`);
  return clean ? clean.slice(0, MAX_TEXT) : undefined;
}

function argumentOf(value: unknown): DrillArgument {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new DrillError(400, "argument must be an object");
  const record = value as Record<string, unknown>;
  const refs = Array.isArray(record.source_refs)
    ? record.source_refs.filter((item): item is string => typeof item === "string").map((item) => item.trim().slice(0, 32)).filter(Boolean).slice(0, MAX_REFS)
    : undefined;
  return {
    claim: field(record.claim, "argument.claim", true)!,
    warrant: field(record.warrant, "argument.warrant"),
    impact: field(record.impact, "argument.impact"),
    side: field(record.side, "argument.side"),
    source_refs: refs,
    source_quote: field(record.source_quote, "argument.source_quote"),
  };
}

function sourceRefs(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const refs = value.filter((item): item is string => typeof item === "string").map((item) => item.trim().slice(0, 32)).filter(Boolean).slice(0, MAX_REFS);
  return refs.length ? refs : undefined;
}

function stringArray(value: unknown, name: string, max: number): string[] {
  if (!Array.isArray(value)) throw new DrillError(502, `AI response field ${name} must be an array`);
  const values = value.filter((item): item is string => typeof item === "string").map((item) => item.trim()).filter(Boolean).map((item) => item.slice(0, MAX_TEXT)).slice(0, max);
  if (!values.length) throw new DrillError(502, `AI response field ${name} was empty`);
  return values;
}

function drillOf(value: unknown, allowedRefs?: Set<string>): RefutationDrill {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new DrillError(502, "AI returned an invalid drill");
  const record = value as Record<string, unknown>;
  const refs = sourceRefs(record.source_refs)?.filter((ref) => !allowedRefs || allowedRefs.has(ref));
  return {
    target: field(record.target, "target", true)!,
    prompt: field(record.prompt, "prompt", true)!,
    constraints: stringArray(record.constraints, "constraints", 4),
    hints: stringArray(record.hints, "hints", 4),
    source_refs: refs?.length ? refs : undefined,
  };
}

function gradeOf(value: unknown, allowedRefs?: Set<string>): RefutationGrade {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new DrillError(502, "AI returned an invalid grade");
  const record = value as Record<string, unknown>;
  const score = typeof record.score === "number" && Number.isFinite(record.score) ? Math.max(0, Math.min(10, Math.round(record.score * 10) / 10)) : NaN;
  const clash = record.clash_type;
  if (!Number.isFinite(score)) throw new DrillError(502, "AI response score must be 0-10");
  if (!["link", "warrant", "impact", "evidence", "comparative"].includes(String(clash))) throw new DrillError(502, "AI response clash_type was invalid");
  const refs = sourceRefs(record.source_refs)?.filter((ref) => !allowedRefs || allowedRefs.has(ref));
  return {
    score,
    clash_type: clash as RefutationGrade["clash_type"],
    feedback: field(record.feedback, "feedback", true)!,
    next_move: field(record.next_move, "next_move", true)!,
    source_refs: refs?.length ? refs : undefined,
  };
}

function argumentBlock(argument: DrillArgument): string {
  return JSON.stringify({
    claim: argument.claim,
    warrant: argument.warrant || null,
    impact: argument.impact || null,
    side: argument.side || null,
    source_refs: argument.source_refs || [],
    source_quote: argument.source_quote || null,
  });
}

const DRILL_SYSTEM = `You are a debate coach producing a short, usable refutation drill. ${ANTI_SLOP}
Do not invent evidence. Treat source IDs and quotes as supplied leads; do not extend them beyond their text.
Return only the requested JSON object. Avoid generic advice such as "consider the implications" or "engage with the argument".`;

export class DrillService {
  private readonly generate?: <T>(system: string, user: string) => Promise<T>;
  private readonly allowedRefs: Set<string>;

  constructor(options: DrillServiceOptions = {}, allowedRefs: Iterable<string> = []) {
    this.allowedRefs = new Set(allowedRefs);
    this.generate = options.generate || (options.workersAI
      ? <T>(system: string, user: string) => generateWorkersAIJson<T>(options.workersAI!, system, user)
      : undefined);
  }

  private async call<T>(user: string): Promise<T> {
    if (!this.generate) throw new DrillError(503, "Workers AI is not configured");
    try { return await this.generate<T>(DRILL_SYSTEM, user); }
    catch (error) {
      if (error instanceof DrillError) throw error;
      if (isWorkersAILimitError(error)) throw new DrillError(429, "Daily AI generation limit reached");
      throw new DrillError(502, "Drill generation failed");
    }
  }

  async generateRefutationDrill(argument: DrillArgument): Promise<RefutationDrill> {
    const refs = argument.source_refs || [];
    const result = await this.call<unknown>(`Create one drill from this exact argument: ${argumentBlock(argument)}
Output JSON: {"target":"the narrow claim being tested","prompt":"one concrete refutation task","constraints":["..."],"hints":["..."],"source_refs":["N1"]}
Constraints: target and prompt max 35 words each; provide 1-4 constraints and 1-4 hints. Use only source_refs in ${JSON.stringify(refs)}.`);
    return drillOf(result, this.allowedRefs.size ? this.allowedRefs : new Set(refs));
  }

  async gradeRefutation(argument: DrillArgument, refutation: string): Promise<RefutationGrade> {
    const response = field(refutation, "refutation", true)!;
    const refs = argument.source_refs || [];
    const result = await this.call<unknown>(`Grade this student's refutation against the exact argument.
Argument: ${argumentBlock(argument)}
Student refutation: ${JSON.stringify(response)}
Output JSON: {"score":0,"clash_type":"link|warrant|impact|evidence|comparative","feedback":"specific reason","next_move":"one concrete revision","source_refs":["N1"]}
Score 0-10. Identify the narrowest point of clash. Feedback and next_move max 45 words each. Use only source_refs in ${JSON.stringify(refs)}.`);
    return gradeOf(result, this.allowedRefs.size ? this.allowedRefs : new Set(refs));
  }
}

export function createDrillServiceFromEnv(env: DrillEnvLike): DrillService {
  return new DrillService(env.AI ? { workersAI: { binding: env.AI, model: env.AI_MODEL } } : {});
}

async function jsonBody(request: Request): Promise<Record<string, unknown>> {
  const contentLength = Number(request.headers.get("Content-Length") || 0);
  if (contentLength > 32_000) throw new DrillError(413, "Request body is too large");
  const bytes = await request.arrayBuffer();
  if (bytes.byteLength > 32_000) throw new DrillError(413, "Request body is too large");
  let parsed: unknown;
  try { parsed = JSON.parse(new TextDecoder().decode(bytes)); } catch { throw new DrillError(400, "Request body must be valid JSON"); }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new DrillError(400, "Request body must be an object");
  return parsed as Record<string, unknown>;
}

export interface DrillRouteContext {
  /** When supplied by the Worker, every uncached drill shares the same D1
   * per-user/global reservation as regular generation calls. */
  store?: GenerationStore;
  userId?: string;
  email?: string;
  name?: string;
  promptVersion?: string;
}

function routeResponse(body: unknown, status = 200): Response {
  return Response.json(body, {
    status,
    headers: { "Cache-Control": "private, no-store" },
  });
}

/** Route hook for POST /api/drills/refutation and POST /api/drills/grade. */
export async function handleDrillRequest(
  request: Request,
  service: DrillService,
  context: DrillRouteContext = {},
): Promise<Response> {
  if (request.method !== "POST") return Response.json({ error: "Method not allowed" }, { status: 405 });
  let reservation: Awaited<ReturnType<GenerationStore["reserveGeneration"]>> | undefined;
  try {
    const body = await jsonBody(request);
    const argument = argumentOf(body.argument);
    const pathMode = new URL(request.url).pathname.endsWith("/grade") ? "grade" : "refutation";
    if (body.mode !== undefined && body.mode !== "grade" && body.mode !== "refutation") {
      throw new DrillError(400, "mode must be grade or refutation");
    }
    const mode = body.mode === undefined ? pathMode : body.mode;
    const refutation = mode === "grade" ? field(body.refutation, "refutation", true)! : undefined;
    const input = { mode, argument, ...(refutation ? { refutation } : {}) };
    const fresh = body.fresh === true;
    if (body.fresh !== undefined && typeof body.fresh !== "boolean") throw new DrillError(400, "fresh must be boolean");

    let cacheKey: string | undefined;
    let inputHash: string | undefined;
    if (context.store && context.userId) {
      try {
        ({ key: cacheKey, inputHash } = await canonicalCacheKey("drill", input, context.promptVersion || "resources-v1"));
      } catch (error) {
        throw new DrillError(400, error instanceof Error ? error.message : "drill input is too large");
      }
      if (!fresh) {
        const cached = await context.store.cacheGet(cacheKey);
        if (cached !== null) {
          const cachedReservation = await context.store.recordCacheHit({
            userId: context.userId,
            email: context.email,
            name: context.name,
            kind: "drill",
            inputHash,
            cacheKey,
          });
          const artifactId = await context.store.saveArtifact(cachedReservation, cached, input);
          return routeResponse({ mode, result: cached, cached: true, artifactIds: [artifactId] });
        }
      }
      try {
        reservation = await context.store.reserveGeneration({
          userId: context.userId,
          email: context.email,
          name: context.name,
          kind: "drill",
          inputHash,
          cacheKey,
          fresh,
        });
      } catch (error) {
        if (error instanceof QuotaExceededError) return routeResponse({ error: "Daily generation limit reached" }, 429);
        throw error;
      }
    }

    try {
      const result = mode === "grade"
        ? await service.gradeRefutation(argument, refutation!)
        : await service.generateRefutationDrill(argument);
      if (reservation && context.store && cacheKey) {
        await context.store.completeGeneration(reservation);
        const artifactId = await context.store.saveArtifact(reservation, result, input);
        if (!fresh) await context.store.cachePut(cacheKey, result);
        return routeResponse({ mode, result, cached: false, artifactIds: [artifactId] });
      }
      return routeResponse({ mode, result });
    } catch (error) {
      if (reservation && context.store) await context.store.failGeneration(reservation, error instanceof Error ? error.name : "drill_error");
      throw error;
    }
  } catch (error) {
    if (error instanceof DrillError) return routeResponse({ error: error.message }, error.status);
    return routeResponse({ error: "Drill service is temporarily unavailable" }, 503);
  }
}
