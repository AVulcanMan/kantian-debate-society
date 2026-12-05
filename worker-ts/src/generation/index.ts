import { cacheApi, generationCacheKey } from "./cache";
import { parseBillList, parseLDFrameworkSet, parseMotionList, parsePFBrief, parseRoundSet } from "./contracts";
import { createDefaultEvidenceSearch, evidenceContext, sourceIds } from "./evidence";
import { generateJson } from "./openai";
import { billPrompt, ldFrameworkPrompt, motionPrompt, pfBriefPrompt, roundSetPrompt } from "./prompts";
import { motionProfile, validateGeneratedPayload } from "./quality";
import type { QualityOptions } from "./quality";
import { DEFAULT_WORKERS_AI_MODEL, generateWorkersAIJson } from "./workers-ai";
import type {
  BillList,
  BillType,
  CacheLike,
  EvidenceArticle,
  EvidenceSearch,
  GenerateOptions,
  GenerationDependencies,
  LDFrameworkSet,
  MotionList,
  MotionType,
  OpenAIConfig,
  PFBrief,
  RoundSet,
  WorkersAIConfig,
  WorkersAIBinding,
} from "./types";

export * from "./cache";
export * from "./contracts";
export * from "./evidence";
export * from "./openai";
export * from "./prompts";
export * from "./quality";
export * from "./types";
export * from "./workers-ai";

interface PreparedEvidence {
  articles: EvidenceArticle[];
  context: string;
  ids: Set<string>;
}

export class GenerationService {
  private readonly workersAI?: WorkersAIConfig;
  private readonly openai?: OpenAIConfig;
  private readonly evidence: EvidenceSearch;
  private readonly cache?: CacheLike;
  private readonly fetcher: typeof fetch;

  constructor(dependencies: GenerationDependencies) {
    this.workersAI = dependencies.workersAI;
    this.openai = dependencies.openai;
    this.cache = dependencies.cache;
    this.fetcher = dependencies.fetcher || fetch;
    this.evidence = dependencies.evidence || createDefaultEvidenceSearch({
      newsApiKey: dependencies.newsApiKey,
      newsApiEndpoint: dependencies.newsApiEndpoint,
      endpoint: dependencies.googleNewsRssEndpoint,
      fetcher: this.fetcher,
    });
  }

  /** Hook signature for a Workers Cache binding: pass cacheApi(caches.default). */
  static withWorkerCache(
    openai: OpenAIConfig | undefined,
    evidence?: EvidenceSearch,
    cache?: Cache,
    fetcher: typeof fetch = fetch,
    workersAI?: WorkersAIConfig,
  ): GenerationService {
    return new GenerationService({
      openai,
      workersAI,
      evidence,
      cache: cache ? cacheApi(cache) : undefined,
      fetcher,
    });
  }

  async generateMotion(
    type: MotionType,
    options: GenerateOptions & { format?: string } = {},
  ): Promise<MotionList> {
    const n = options.n ?? 5;
    const prepared = await this.prepareEvidence(options.theme, options, false);
    const system = motionPrompt(type, options.format, prepared.context);
    const user = `Write exactly ${n} ${type} motions${options.format ? ` for ${options.format}` : ""}${options.theme ? ` on ${options.theme}` : ""}.`;
    return this.run(
      "motion",
      system,
      user,
      prepared,
      options,
      (raw) => parseMotionList(raw, n, type),
      { profile: motionProfile(type), expectedCount: n },
    );
  }

  async generateRoundSet(
    format: string,
    options: GenerateOptions = {},
  ): Promise<RoundSet> {
    const n = options.n ?? 5;
    const prepared = await this.prepareEvidence(options.theme, options, false);
    const system = roundSetPrompt(format, prepared.context);
    const user = `Build exactly ${n} motions for a ${format} practice set${options.theme ? ` on ${options.theme}` : ""}.`;
    const result = await this.run(
      "round_set",
      system,
      user,
      prepared,
      options,
      (raw) => parseRoundSet(raw, n),
      { profile: "round_set", expectedCount: n },
    );
    if (options.theme && !result.theme) result.theme = options.theme;
    return result;
  }

  async generateLDFrameworks(options: GenerateOptions = {}): Promise<LDFrameworkSet> {
    const n = options.n ?? 3;
    const prepared = await this.prepareEvidence(options.theme || options.resolution, options, false);
    const system = ldFrameworkPrompt(options.resolution, prepared.context);
    const user = `Build exactly ${n} LD value/criterion frameworks.`;
    const result = await this.run(
      "ld_framework",
      system,
      user,
      prepared,
      options,
      (raw) => parseLDFrameworkSet(raw, n),
      { profile: "ld_framework", expectedCount: n },
    );
    if (options.resolution && !result.resolution) result.resolution = options.resolution;
    return result;
  }

  async generatePFBrief(options: GenerateOptions = {}): Promise<PFBrief> {
    const n = options.n ?? 3;
    const prepared = await this.prepareEvidence(options.theme || options.resolution, options, true);
    const system = pfBriefPrompt(options.resolution, prepared.context);
    const user = `Build exactly ${n} PF framework/framing briefs.`;
    const result = await this.run(
      "pf_brief",
      system,
      user,
      prepared,
      options,
      (raw) => parsePFBrief(raw, n),
      { profile: "pf_brief", expectedCount: n },
    );
    if (options.resolution && !result.resolution) result.resolution = options.resolution;
    return result;
  }

  async generateBills(
    type: BillType,
    options: GenerateOptions = {},
  ): Promise<BillList> {
    const n = options.n ?? 3;
    const prepared = await this.prepareEvidence(options.theme, options, false);
    const system = billPrompt(type, prepared.context);
    const user = `Write exactly ${n} ${type}s for Congressional Debate${options.theme ? ` on ${options.theme}` : ""}.`;
    return this.run(
      "bill",
      system,
      user,
      prepared,
      options,
      (raw) => parseBillList(raw, type, n),
      { profile: "bill", expectedCount: n },
    );
  }

  private async prepareEvidence(
    query: string | undefined,
    options: GenerateOptions,
    defaultOn: boolean,
  ): Promise<PreparedEvidence> {
    const wantEvidence = options.useEvidence ?? defaultOn;
    if (!wantEvidence) return { articles: [], context: "", ids: new Set() };
    const articles = await this.evidence.search(query || "current policy", options.evidenceLimit ?? 8);
    return { articles, context: evidenceContext(articles), ids: sourceIds(articles) };
  }

  private async run<T>(
    generator: string,
    system: string,
    user: string,
    prepared: PreparedEvidence,
    options: GenerateOptions,
    parse: (raw: unknown) => T,
    quality: { profile?: QualityOptions["profile"]; expectedCount?: number },
  ): Promise<T> {
    const useCache = options.useCache ?? true;
    const provider = this.workersAI ? "workers-ai" : "openai";
    const model = this.workersAI?.model || (this.workersAI ? DEFAULT_WORKERS_AI_MODEL : this.openai?.model) || "";
    const temperature = this.workersAI?.temperature ?? this.openai?.temperature ?? 0.5;
    if (!model) throw new Error("No generation provider configured (bind Workers AI or configure OpenAI)");
    const key = this.cache
      ? await generationCacheKey({
          provider,
          model,
          temperature,
          system,
          user,
          evidence: prepared.articles,
        })
      : "";

    if (useCache && this.cache) {
      const cached = await this.cache.get(key);
      if (cached) {
        try {
          const raw = JSON.parse(cached) as unknown;
          const report = validateGeneratedPayload(raw, {
            profile: quality.profile,
            expectedCount: quality.expectedCount,
            sourceIds: prepared.ids,
          });
          if (!report.hardFail) return parse(raw);
        } catch {
          // A stale/malformed cache entry is ignored and replaced below.
        }
      }
    }

    const raw = this.workersAI
      ? await generateWorkersAIJson<Record<string, unknown>>(this.workersAI, system, user)
      : await generateJson<Record<string, unknown>>(
          this.openai!,
          { system, user, evidence: prepared.articles },
          this.fetcher,
        );
    const report = validateGeneratedPayload(raw, {
      profile: quality.profile,
      expectedCount: quality.expectedCount,
      sourceIds: prepared.ids,
    });
    if (report.hardFail) {
      throw new Error(
        `${generator}: generated JSON failed quality validation: ${report.issues
          .map((item) => `${item.code} at ${item.path}`)
          .join(", ")}`,
      );
    }
    const result = parse(raw);
    if (useCache && this.cache) {
      await this.cache.put(key, JSON.stringify(result), options.cacheTtlSeconds);
    }
    return result;
  }
}

export function createGenerationService(dependencies: GenerationDependencies): GenerationService {
  return new GenerationService(dependencies);
}

/** Minimal structural Env hook so the core Worker need not import provider details. */
export interface GenerationEnvLike {
  AI?: WorkersAIBinding;
  AI_MODEL?: string;
  OPENAI_API_KEY?: string;
  OPENAI_MODEL?: string;
  OPENAI_BASE_URL?: string;
  NEWSAPI_KEY?: string;
  NEWSAPI_ENDPOINT?: string;
  GOOGLE_NEWS_RSS_ENDPOINT?: string;
}

export interface GenerationEnvOptions {
  cache?: CacheLike;
  fetcher?: typeof fetch;
  workersAIModel?: string;
}

/**
 * Build a service from a Worker env object: native Workers AI wins when AI is
 * bound; OpenAI is used only when an API key is explicitly present. Evidence
 * defaults to Google News RSS when NEWSAPI_KEY is absent.
 */
export function createGenerationServiceFromEnv(
  env: GenerationEnvLike,
  options: GenerationEnvOptions = {},
): GenerationService {
  const fetcher = options.fetcher || fetch;
  return createGenerationService({
    workersAI: env.AI
      ? { binding: env.AI, model: options.workersAIModel || env.AI_MODEL }
      : undefined,
    openai: env.OPENAI_API_KEY
      ? {
          apiKey: env.OPENAI_API_KEY,
          model: env.OPENAI_MODEL || "gpt-4o-mini",
          baseUrl: env.OPENAI_BASE_URL,
        }
      : undefined,
    newsApiKey: env.NEWSAPI_KEY,
    newsApiEndpoint: env.NEWSAPI_ENDPOINT,
    googleNewsRssEndpoint: env.GOOGLE_NEWS_RSS_ENDPOINT,
    cache: options.cache,
    fetcher,
  });
}
