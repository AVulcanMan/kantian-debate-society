PRAGMA foreign_keys = ON;

-- Access's stable subject (`sub`) is the user key.  Do not use an email address
-- as the primary key: users can change their email and it is not an identity
-- claim with the same stability guarantees.
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  email TEXT,
  display_name TEXT,
  created_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS users_email_idx ON users(email);

-- A bucket is deliberately separate from users so the product can move from a
-- daily allowance to another period without changing the user record.  The
-- conditional reservation in storage.py is the hard-cap authority.
CREATE TABLE IF NOT EXISTS usage_buckets (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  period_start TEXT NOT NULL,
  used INTEGER NOT NULL DEFAULT 0 CHECK (used >= 0),
  max_generations INTEGER NOT NULL DEFAULT 10 CHECK (max_generations > 0),
  PRIMARY KEY (user_id, period_start)
);

CREATE INDEX IF NOT EXISTS usage_buckets_user_idx
  ON usage_buckets(user_id, period_start DESC);

CREATE TABLE IF NOT EXISTS generation_requests (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  period_start TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (
    kind IN ('motion', 'round_set', 'ld_framework', 'pf_brief', 'bill',
             'resolution', 'drill', 'caselist_rerank')
  ),
  input_hash TEXT NOT NULL,
  cache_key TEXT NOT NULL,
  fresh INTEGER NOT NULL DEFAULT 0 CHECK (fresh IN (0, 1)),
  status TEXT NOT NULL DEFAULT 'reserved' CHECK (
    status IN ('reserved', 'succeeded', 'failed', 'cached')
  ),
  provider TEXT,
  model TEXT,
  prompt_version TEXT NOT NULL,
  cache_hit INTEGER NOT NULL DEFAULT 0 CHECK (cache_hit IN (0, 1)),
  created_at INTEGER NOT NULL,
  completed_at INTEGER,
  error_code TEXT,
  token_input INTEGER,
  token_output INTEGER
);

CREATE INDEX IF NOT EXISTS generation_requests_user_time_idx
  ON generation_requests(user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS generation_requests_cache_idx
  ON generation_requests(cache_key, status);

CREATE INDEX IF NOT EXISTS generation_requests_user_period_idx
  ON generation_requests(user_id, period_start, status);

CREATE TABLE IF NOT EXISTS generated_artifacts (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  request_id TEXT NOT NULL REFERENCES generation_requests(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (
    kind IN ('motion', 'round_set', 'ld_framework', 'pf_brief', 'bill',
             'resolution', 'drill')
  ),
  title TEXT,
  payload_json TEXT,
  payload_r2_key TEXT,
  input_json TEXT NOT NULL,
  evidence_json TEXT,
  created_at INTEGER NOT NULL,
  is_saved INTEGER NOT NULL DEFAULT 1 CHECK (is_saved IN (0, 1)),
  CHECK (payload_json IS NOT NULL OR payload_r2_key IS NOT NULL)
);

CREATE INDEX IF NOT EXISTS generated_artifacts_user_time_idx
  ON generated_artifacts(user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS generated_artifacts_kind_time_idx
  ON generated_artifacts(kind, created_at DESC);

CREATE TABLE IF NOT EXISTS evidence_sources (
  id TEXT PRIMARY KEY,
  url TEXT NOT NULL UNIQUE,
  source_name TEXT,
  title TEXT NOT NULL,
  snippet TEXT,
  published_at TEXT,
  fetched_at INTEGER NOT NULL,
  content_hash TEXT,
  cache_key TEXT
);

CREATE INDEX IF NOT EXISTS evidence_sources_published_idx
  ON evidence_sources(published_at DESC);

CREATE TABLE IF NOT EXISTS news_searches (
  cache_key TEXT PRIMARY KEY,
  query TEXT,
  source TEXT NOT NULL,
  results_json TEXT NOT NULL,
  fetched_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);

-- Library data imported from the existing CSV/SQLite corpus.  The FTS indexes
-- are built after the import; the content tables remain the source of truth.
CREATE TABLE IF NOT EXISTS resolutions (
  id INTEGER PRIMARY KEY,
  text TEXT NOT NULL,
  class TEXT NOT NULL,
  confidence TEXT NOT NULL,
  season TEXT,
  tournament TEXT,
  region TEXT,
  start_date TEXT,
  end_date TEXT,
  tags TEXT,
  dedup_key TEXT UNIQUE,
  needs_review INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS resolutions_class_idx ON resolutions(class);
CREATE INDEX IF NOT EXISTS resolutions_confidence_idx ON resolutions(confidence);
CREATE INDEX IF NOT EXISTS resolutions_start_date_idx ON resolutions(start_date);

CREATE TABLE IF NOT EXISTS topics (
  id INTEGER PRIMARY KEY,
  text TEXT NOT NULL,
  format TEXT NOT NULL,
  year TEXT,
  season TEXT,
  class TEXT,
  confidence TEXT,
  tags TEXT,
  source TEXT,
  dedup_key TEXT UNIQUE
);

CREATE INDEX IF NOT EXISTS topics_format_idx ON topics(format);
CREATE INDEX IF NOT EXISTS topics_year_idx ON topics(year);

CREATE VIRTUAL TABLE IF NOT EXISTS resolutions_fts USING fts5(
  text,
  content='resolutions',
  content_rowid='id'
);

CREATE VIRTUAL TABLE IF NOT EXISTS topics_fts USING fts5(
  text,
  content='topics',
  content_rowid='id'
);
