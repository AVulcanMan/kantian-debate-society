PRAGMA foreign_keys = ON;

-- Deployment-wide free-tier guard. Existing databases receive this through
-- the additive migration rather than relying on a modified 0001 migration.
CREATE TABLE IF NOT EXISTS global_usage_buckets (
  period_start TEXT PRIMARY KEY,
  used INTEGER NOT NULL DEFAULT 0 CHECK (used >= 0),
  max_generations INTEGER NOT NULL DEFAULT 10 CHECK (max_generations > 0)
);
