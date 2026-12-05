export interface Env {
  KDS_DB: D1Database;
  GENERATION_CACHE: KVNamespace;
  EVIDENCE_CACHE: KVNamespace;
  AI?: Ai;
  ASSETS?: Fetcher;
  ACCESS_TEAM_DOMAIN?: string;
  ACCESS_AUDIENCE?: string;
  NEWSAPI_API_KEY?: string;
  CASELIST_TOKEN?: string;
  CASELIST_API_URL?: string;
  TABROOM_TOKEN_KEY?: string;
  KDS_EXTENSION_ORIGINS?: string;
  TABROOM_ALLOWED_HOSTS?: string;
  TABROOM_SYNC_QUEUE?: { send(message: unknown): Promise<void> };
  OPENAI_API_KEY?: string;
  OPENAI_MODEL?: string;
  APP_ENV?: string;
  /** Prevent automatic fallback to paid external model providers. */
  DISABLE_PAID_PROVIDERS?: string;
  PROMPT_VERSION?: string;
  /** String var so the deployment can lower (never raise above 10) the free-tier cap. */
  GLOBAL_DAILY_GENERATION_LIMIT?: string;
  AI_MODEL?: string;
}

