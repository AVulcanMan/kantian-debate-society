/** Type contracts for the edge-native KDS generation module. */

export type MotionType = "policy" | "value" | "fact";
export type SideLean = "prop" | "opp" | "balanced";
export type BillType = "bill" | "resolution";

export interface Motion {
  motion: string;
  motion_type: MotionType;
  rationale?: string;
  debatability_note?: string;
  source_refs?: string[];
}

export interface MotionList {
  motions: Motion[];
}

export interface RoundMotion {
  motion: string;
  motion_type: MotionType;
  lean: SideLean;
  prop_burden?: string;
  opp_burden?: string;
  note?: string;
  source_refs?: string[];
}

export interface RoundSet {
  theme?: string;
  focus?: string;
  motions: RoundMotion[];
}

export interface ValueCriterion {
  value: string;
  criterion: string;
  why_it_wins?: string;
  clash?: string;
  resolution_link?: string;
  weighing_test?: string;
}

export interface LDFrameworkSet {
  resolution?: string;
  frameworks: ValueCriterion[];
}

export interface PFFraming {
  framework: string;
  pro_framing: string;
  con_framing: string;
  evidence_hook?: string;
  source_refs?: string[];
}

export interface PFBrief {
  resolution?: string;
  framings: PFFraming[];
}

export interface BillSection {
  number: number;
  heading?: string;
  text: string;
}

export interface WhereasClause {
  order: number;
  text: string;
  source_refs?: string[];
}

export interface Bill {
  title: string;
  bill_type: BillType;
  sections: BillSection[];
  whereas_clauses: WhereasClause[];
  resolved_clause?: string | null;
  sponsor_note?: string;
  rationale?: string;
  source_refs?: string[];
}

export interface BillList {
  bills: Bill[];
}

export interface EvidenceArticle {
  id: string;
  title: string;
  source?: string;
  published?: string;
  url?: string;
  snippet?: string;
}

export interface EvidenceSearchResult {
  title?: unknown;
  source?: unknown;
  published?: unknown;
  url?: unknown;
  snippet?: unknown;
  description?: unknown;
  publishedAt?: unknown;
}

export interface EvidenceSearch {
  search(query: string, limit?: number): Promise<EvidenceArticle[]>;
}

export interface CacheLike {
  get(key: string): Promise<string | null>;
  put(key: string, value: string, ttlSeconds?: number): Promise<void>;
}

export interface OpenAIConfig {
  apiKey: string;
  model: string;
  baseUrl?: string;
  temperature?: number;
  maxTokens?: number;
  timeoutMs?: number;
}

export interface WorkersAIRequest {
  messages: Array<{ role: "system" | "user" | "assistant"; content: string }>;
  response_format?: Record<string, unknown>;
  temperature?: number;
  max_tokens?: number;
  stream?: boolean;
}

/** Narrow shape shared by the native Workers AI binding and test doubles. */
export interface WorkersAIBinding {
  run<T = unknown>(model: string, input: WorkersAIRequest): Promise<T>;
}

export interface WorkersAIConfig {
  binding: WorkersAIBinding;
  /** Override the model as Cloudflare expands/retire models. */
  model?: string;
  temperature?: number;
  maxTokens?: number;
  responseFormat?: Record<string, unknown>;
}

export interface GenerateOptions {
  n?: number;
  theme?: string;
  resolution?: string;
  useEvidence?: boolean;
  evidenceLimit?: number;
  useCache?: boolean;
  /** Set false only for a deliberate user-requested regeneration. */
  cacheTtlSeconds?: number;
}

export interface GenerationDependencies {
  /** Preferred when a native AI binding is present. */
  workersAI?: WorkersAIConfig;
  /** Optional explicit fallback for deployments without an AI binding. */
  openai?: OpenAIConfig;
  evidence?: EvidenceSearch;
  newsApiKey?: string;
  newsApiEndpoint?: string;
  googleNewsRssEndpoint?: string;
  cache?: CacheLike;
  fetcher?: typeof fetch;
}
