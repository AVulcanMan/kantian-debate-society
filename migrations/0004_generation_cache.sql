PRAGMA foreign_keys = ON;

-- Durable, reusable output cache.  KV is a fast migration fallback, but its
-- former 24-hour expiry made repeatable library inputs pay for generation
-- again.  The prompt version is already included in the application cache key.
-- expires_at remains nullable so static motions and practice sets persist;
-- callers that need freshness can provide a positive TTL to cachePut.
CREATE TABLE IF NOT EXISTS generation_cache (
  cache_key TEXT PRIMARY KEY,
  payload_json TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  expires_at INTEGER,
  CHECK (expires_at IS NULL OR expires_at > 0)
);

CREATE INDEX IF NOT EXISTS generation_cache_expiry_idx
  ON generation_cache(expires_at);
