import {
  createGenerationServiceFromEnv,
  DEFAULT_WORKERS_AI_MODEL,
  generateWorkersAIJson,
  type GenerationEnvLike,
} from "./index";
import { generateJson } from "./openai";
import type { GenerateOptions, MotionType, WorkersAIBinding } from "./types";

export interface GenerationRequest {
  kind: string;
  input: Record<string, unknown>;
  requestId: string;
}

export type GenerationHandler = (request: GenerationRequest, env: unknown) => Promise<unknown>;

export class GenerationUnavailableError extends Error {
  constructor() {
    super("Generation provider is not configured");
    this.name = "GenerationUnavailableError";
  }
}

/** Cost-efficient default provider; OpenAI-compatible providers remain an injectable fallback. */
export const workersAiGenerationHandler: GenerationHandler = async (request, env) => {
  const runtime = env as { AI?: WorkersAIBinding; AI_MODEL?: string };
  if (!runtime.AI) throw new GenerationUnavailableError();
  return generateWorkersAIJson<Record<string, unknown>>(
    { binding: runtime.AI, model: runtime.AI_MODEL || DEFAULT_WORKERS_AI_MODEL },
    "You are a concise debate coach. Return only valid JSON and never invent citations or links.",
    `Artifact kind: ${request.kind}\nInput: ${JSON.stringify(request.input)}`,
  );
};

export const openAiGenerationHandler: GenerationHandler = async (request, env) => {
  const runtime = env as { OPENAI_API_KEY?: string; OPENAI_MODEL?: string };
  if (!runtime.OPENAI_API_KEY) throw new GenerationUnavailableError();
  return generateJson<Record<string, unknown>>(
    {
      apiKey: runtime.OPENAI_API_KEY,
      model: runtime.OPENAI_MODEL || "gpt-4o-mini",
      temperature: 0.5,
      maxTokens: 768,
      timeoutMs: 20_000,
    },
    {
      system: "You are a concise debate coach. Return only valid JSON and never invent citations or links.",
      user: `Artifact kind: ${request.kind}\nInput: ${JSON.stringify(request.input)}`,
    },
  );
};

function stringInput(input: Record<string, unknown>, key: string): string | undefined {
  const value = input[key];
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

/** Keep provider options narrow; arbitrary request fields must not become an
 * unbounded prompt or generation request. */
function serviceOptions(input: Record<string, unknown>): GenerateOptions {
  const options: GenerateOptions = { useCache: false };
  if (typeof input.n === "number" && Number.isInteger(input.n)) options.n = input.n;
  for (const key of ["theme", "resolution"] as const) {
    const value = stringInput(input, key);
    if (value) options[key] = value;
  }
  if (typeof input.useEvidence === "boolean") options.useEvidence = input.useEvidence;
  if (typeof input.evidenceLimit === "number" && Number.isInteger(input.evidenceLimit)) {
    options.evidenceLimit = input.evidenceLimit;
  }
  return options;
}

/** Dispatch through the validated, evidence-aware generation module. Native
 * Workers AI wins whenever AI is bound; OpenAI is only an explicit fallback. */
export const serviceGenerationHandler: GenerationHandler = async (request, env) => {
  const original = env as GenerationEnvLike & { NEWSAPI_API_KEY?: string; DISABLE_PAID_PROVIDERS?: string };
  const runtime = original.DISABLE_PAID_PROVIDERS === "true"
    ? { ...original, AI_MODEL: DEFAULT_WORKERS_AI_MODEL, OPENAI_API_KEY: undefined, NEWSAPI_API_KEY: undefined, NEWSAPI_KEY: undefined }
    : original;
  if (!runtime.AI && !runtime.OPENAI_API_KEY) throw new GenerationUnavailableError();
  const service = createGenerationServiceFromEnv({
    ...runtime,
    NEWSAPI_KEY: runtime.NEWSAPI_API_KEY || runtime.NEWSAPI_KEY,
  });
  const options = serviceOptions(request.input);
  switch (request.kind) {
    case "motion": {
      const type = (stringInput(request.input, "type") || "policy") as MotionType;
      if (type !== "policy" && type !== "value" && type !== "fact") {
        throw new Error("motion type must be policy, value, or fact");
      }
      return service.generateMotion(type, { ...options, format: stringInput(request.input, "format") });
    }
    case "round_set":
      return service.generateRoundSet(stringInput(request.input, "format") || "general debate", options);
    case "ld_framework":
      return service.generateLDFrameworks(options);
    case "pf_brief":
      return service.generatePFBrief(options);
    case "bill":
      return service.generateBills("bill", options);
    case "resolution":
      return service.generateBills("resolution", options);
    default:
      throw new Error(`Unsupported generation kind: ${request.kind}`);
  }
};

/** Workers AI is the default cost path; OpenAI is an explicit secret-backed fallback. */
export const defaultGenerationHandler: GenerationHandler = async (request, env) => {
  return serviceGenerationHandler(request, env);
};
