PRAGMA foreign_keys = ON;

-- Tabroom credentials are encrypted by the Worker before this table is
-- written.  The fingerprint is for diagnostics only and is not reversible.
CREATE TABLE IF NOT EXISTS tabroom_connections (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  token_ciphertext TEXT,
  token_fingerprint TEXT,
  key_version TEXT NOT NULL DEFAULT 'v1',
  status TEXT NOT NULL DEFAULT 'linked' CHECK (status IN ('linked', 'unlinked', 'expired')),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

-- Only a hash of the five-minute pairing challenge is durable.  Consumption
-- is an atomic conditional DELETE, so a challenge cannot be replayed.
CREATE TABLE IF NOT EXISTS tabroom_link_challenges (
  challenge_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS tabroom_link_challenges_expiry_idx
  ON tabroom_link_challenges(expires_at);

CREATE TABLE IF NOT EXISTS tabroom_sync_runs (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status TEXT NOT NULL CHECK (status IN ('queued', 'running', 'completed', 'partial', 'failed', 'expired')),
  total_entries INTEGER NOT NULL DEFAULT 0,
  entries_done INTEGER NOT NULL DEFAULT 0,
  rounds_found INTEGER NOT NULL DEFAULT 0,
  rounds_stored INTEGER NOT NULL DEFAULT 0,
  rfds_stored INTEGER NOT NULL DEFAULT 0,
  errors_json TEXT NOT NULL DEFAULT '[]',
  started_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  finished_at INTEGER
);
CREATE INDEX IF NOT EXISTS tabroom_sync_runs_user_time_idx
  ON tabroom_sync_runs(user_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS tabroom_rounds (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  source_key TEXT NOT NULL,
  tournament TEXT NOT NULL,
  tournament_id TEXT,
  student_id TEXT,
  date TEXT,
  event TEXT,
  division TEXT,
  round_label TEXT,
  is_elim INTEGER NOT NULL DEFAULT 0 CHECK (is_elim IN (0, 1)),
  side TEXT,
  opponent TEXT,
  result TEXT NOT NULL CHECK (result IN ('W', 'L', 'unknown')),
  panel_split TEXT,
  speaker_points REAL,
  raw_url TEXT,
  synced_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, source_key)
);
CREATE INDEX IF NOT EXISTS tabroom_rounds_user_date_idx
  ON tabroom_rounds(user_id, date, source_key);

CREATE TABLE IF NOT EXISTS tabroom_rfds (
  user_id TEXT NOT NULL,
  round_source_key TEXT NOT NULL,
  judge TEXT NOT NULL,
  points REAL,
  rfd_text TEXT,
  vote TEXT CHECK (vote IN ('W', 'L') OR vote IS NULL),
  PRIMARY KEY (user_id, round_source_key, judge),
  FOREIGN KEY (user_id, round_source_key)
    REFERENCES tabroom_rounds(user_id, source_key) ON DELETE CASCADE
);
