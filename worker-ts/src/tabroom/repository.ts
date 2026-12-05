import type {
  D1Database,
  D1PreparedStatement,
  RoundRecord,
  SyncRun,
  TabroomRepository,
} from "./types";

function changes(result: unknown): number {
  const value = result as { changes?: number; meta?: { changes?: number } };
  return Number(value?.changes ?? value?.meta?.changes ?? 0);
}

function rows<T>(result: unknown): T[] {
  return ((result as { results?: T[] })?.results || []).map((row) => ({ ...row }));
}

function safeJson(value: unknown): string {
  const encoded = JSON.stringify(value);
  return typeof encoded === "string" && encoded.length <= 16 * 1024 ? encoded : "[]";
}

export class D1TabroomRepository implements TabroomRepository {
  constructor(private readonly db: D1Database) {}

  private statement(sql: string, ...values: unknown[]): D1PreparedStatement {
    return this.db.prepare(sql).bind(...values);
  }

  async issueLinkChallenge(userId: string, challengeHash: string, expiresAt: number): Promise<void> {
    await this.statement(
      `INSERT INTO tabroom_link_challenges(challenge_hash, user_id, expires_at, created_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(challenge_hash) DO UPDATE SET user_id=excluded.user_id,
         expires_at=excluded.expires_at, created_at=excluded.created_at`,
      challengeHash,
      userId,
      expiresAt,
      Math.floor(Date.now() / 1000),
    ).run();
  }

  async consumeLinkChallenge(userId: string, challengeHash: string, now: number): Promise<boolean> {
    const result = await this.statement(
      `DELETE FROM tabroom_link_challenges
       WHERE challenge_hash=? AND user_id=? AND expires_at>?`,
      challengeHash,
      userId,
      now,
    ).run();
    return changes(result) === 1;
  }

  async saveToken(userId: string, encryptedToken: string, fingerprint: string, now: number): Promise<void> {
    await this.statement(
      `INSERT INTO tabroom_connections
         (user_id, token_ciphertext, token_fingerprint, key_version, status, created_at, updated_at)
       VALUES (?, ?, ?, 'v1', 'linked', ?, ?)
       ON CONFLICT(user_id) DO UPDATE SET token_ciphertext=excluded.token_ciphertext,
         token_fingerprint=excluded.token_fingerprint, key_version=excluded.key_version,
         status='linked', updated_at=excluded.updated_at`,
      userId,
      encryptedToken,
      fingerprint,
      now,
      now,
    ).run();
  }

  async loadToken(userId: string): Promise<string | null> {
    const result = await this.statement(
      `SELECT token_ciphertext FROM tabroom_connections
       WHERE user_id=? AND status='linked'`,
      userId,
    ).all<{ token_ciphertext: string }>();
    return rows<{ token_ciphertext: string }>(result)[0]?.token_ciphertext || null;
  }

  async unlinkToken(userId: string): Promise<void> {
    await this.statement(
      `UPDATE tabroom_connections SET status='unlinked', token_ciphertext=NULL,
         updated_at=? WHERE user_id=?`,
      Math.floor(Date.now() / 1000),
      userId,
    ).run();
  }

  async beginSync(run: SyncRun): Promise<void> {
    await this.updateSync(run);
  }

  async updateSync(run: SyncRun): Promise<void> {
    await this.statement(
      `INSERT INTO tabroom_sync_runs
         (id, user_id, status, total_entries, entries_done, rounds_found,
          rounds_stored, rfds_stored, errors_json, started_at, updated_at, finished_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET status=excluded.status,
         total_entries=excluded.total_entries, entries_done=excluded.entries_done,
         rounds_found=excluded.rounds_found, rounds_stored=excluded.rounds_stored,
         rfds_stored=excluded.rfds_stored, errors_json=excluded.errors_json,
         updated_at=excluded.updated_at, finished_at=excluded.finished_at`,
      run.id,
      run.userId,
      run.status,
      run.totalEntries,
      run.entriesDone,
      run.roundsFound,
      run.roundsStored,
      run.rfdsStored,
      safeJson(run.errors),
      run.startedAt,
      run.updatedAt,
      run.finishedAt ?? null,
    ).run();
  }

  async getSync(userId: string, runId: string): Promise<SyncRun | null> {
    const result = await this.statement(
      `SELECT id, user_id, status, total_entries, entries_done, rounds_found,
         rounds_stored, rfds_stored, errors_json, started_at, updated_at, finished_at
       FROM tabroom_sync_runs WHERE user_id=? AND id=?`,
      userId,
      runId,
    ).all<Record<string, unknown>>();
    const row = rows<Record<string, unknown>>(result)[0];
    if (!row) return null;
    let errors: string[] = [];
    try {
      errors = Array.isArray(row.errors_json) ? row.errors_json as string[] : JSON.parse(String(row.errors_json || "[]"));
    } catch { /* malformed status is treated as an empty error list */ }
    return {
      id: String(row.id),
      userId: String(row.user_id),
      status: row.status as SyncRun["status"],
      totalEntries: Number(row.total_entries || 0),
      entriesDone: Number(row.entries_done || 0),
      roundsFound: Number(row.rounds_found || 0),
      roundsStored: Number(row.rounds_stored || 0),
      rfdsStored: Number(row.rfds_stored || 0),
      errors: Array.isArray(errors) ? errors.slice(0, 100).map(String) : [],
      startedAt: Number(row.started_at || 0),
      updatedAt: Number(row.updated_at || 0),
      ...(row.finished_at ? { finishedAt: Number(row.finished_at) } : {}),
    };
  }

  async saveRounds(userId: string, rounds: RoundRecord[]): Promise<{ roundsStored: number; rfdsStored: number }> {
    if (!rounds.length) return { roundsStored: 0, rfdsStored: 0 };
    const statements: D1PreparedStatement[] = [];
    for (const round of rounds.slice(0, 500)) {
      statements.push(this.statement(
        `INSERT INTO tabroom_rounds
           (user_id, source_key, tournament, tournament_id, student_id, date, event,
            division, round_label, is_elim, side, opponent, result, panel_split,
            speaker_points, raw_url, synced_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(user_id, source_key) DO UPDATE SET tournament=excluded.tournament,
           tournament_id=excluded.tournament_id, student_id=excluded.student_id,
           date=excluded.date, event=excluded.event, division=excluded.division,
           round_label=excluded.round_label, is_elim=excluded.is_elim, side=excluded.side,
           opponent=excluded.opponent, result=excluded.result, panel_split=excluded.panel_split,
           speaker_points=excluded.speaker_points, raw_url=excluded.raw_url,
           synced_at=excluded.synced_at`,
        userId,
        round.sourceKey,
        round.tournament,
        round.tournamentId ?? null,
        round.studentId ?? null,
        round.date ?? null,
        round.event ?? null,
        round.division ?? null,
        round.roundLabel ?? null,
        round.isElim ? 1 : 0,
        round.side ?? null,
        round.opponent ?? null,
        round.result,
        round.panelSplit ?? null,
        round.speakerPoints ?? null,
        round.rawUrl ?? null,
        Math.floor(Date.now() / 1000),
      ));
      for (const rfd of round.rfds.slice(0, 20)) {
        statements.push(this.statement(
          `INSERT INTO tabroom_rfds(user_id, round_source_key, judge, points, rfd_text, vote)
           VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT(user_id, round_source_key, judge) DO UPDATE SET points=excluded.points,
             rfd_text=excluded.rfd_text, vote=excluded.vote`,
          userId,
          round.sourceKey,
          rfd.judge,
          rfd.points ?? null,
          rfd.rfdText ?? null,
          rfd.vote ?? null,
        ));
      }
    }
    await this.db.batch(statements);
    return {
      roundsStored: Math.min(rounds.length, 500),
      rfdsStored: rounds.slice(0, 500).reduce((sum, round) => sum + Math.min(round.rfds.length, 20), 0),
    };
  }

  async listRounds(userId: string, limit = 5000): Promise<RoundRecord[]> {
    const capped = Math.max(1, Math.min(5000, limit));
    const roundResult = await this.statement(
      `SELECT user_id, source_key, tournament, tournament_id, student_id, date, event,
         division, round_label, is_elim, side, opponent, result, panel_split,
         speaker_points, raw_url FROM tabroom_rounds
       WHERE user_id=? ORDER BY date, source_key LIMIT ?`,
      userId,
      capped,
    ).all<Record<string, unknown>>();
    const roundRows = rows<Record<string, unknown>>(roundResult);
    if (!roundRows.length) return [];
    const keys = roundRows.map((row) => String(row.source_key));
    const rfdResult = await this.statement(
      `SELECT round_source_key, judge, points, rfd_text, vote FROM tabroom_rfds
       WHERE user_id=? ORDER BY round_source_key, judge`,
      userId,
    ).all<Record<string, unknown>>();
    const rfds = new Map<string, { judge: string; points: number | null; rfdText: string | null; vote: "W" | "L" | null }[]>();
    for (const row of rows<Record<string, unknown>>(rfdResult)) {
      const key = String(row.round_source_key);
      if (!keys.includes(key)) continue;
      const list = rfds.get(key) || [];
      list.push({ judge: String(row.judge || "Unknown judge"), points: row.points == null ? null : Number(row.points), rfdText: row.rfd_text == null ? null : String(row.rfd_text), vote: row.vote === "W" || row.vote === "L" ? row.vote : null });
      rfds.set(key, list);
    }
    return roundRows.map((row) => ({
      userId,
      sourceKey: String(row.source_key),
      tournament: String(row.tournament || "Unknown tournament"),
      tournamentId: row.tournament_id == null ? null : String(row.tournament_id),
      studentId: row.student_id == null ? null : String(row.student_id),
      date: row.date == null ? null : String(row.date),
      event: row.event == null ? null : String(row.event),
      division: row.division == null ? null : String(row.division),
      roundLabel: row.round_label == null ? null : String(row.round_label),
      isElim: row.is_elim === 1 || row.is_elim === "1" || row.is_elim === true,
      side: row.side == null ? null : String(row.side),
      opponent: row.opponent == null ? null : String(row.opponent),
      result: row.result === "W" || row.result === "L" ? row.result : "unknown",
      panelSplit: row.panel_split == null ? null : String(row.panel_split),
      speakerPoints: row.speaker_points == null ? null : Number(row.speaker_points),
      rawUrl: row.raw_url == null ? null : String(row.raw_url),
      rfds: rfds.get(String(row.source_key)) || [],
    }));
  }
}

/** Small deterministic repository used by unit tests and local adapters. */
export class MemoryTabroomRepository implements TabroomRepository {
  readonly challenges = new Map<string, { userId: string; expiresAt: number }>();
  readonly tokens = new Map<string, string>();
  readonly runs = new Map<string, SyncRun>();
  readonly rounds = new Map<string, RoundRecord>();

  async issueLinkChallenge(userId: string, challengeHash: string, expiresAt: number): Promise<void> { this.challenges.set(challengeHash, { userId, expiresAt }); }
  async consumeLinkChallenge(userId: string, challengeHash: string, now: number): Promise<boolean> {
    const row = this.challenges.get(challengeHash);
    if (!row || row.userId !== userId || row.expiresAt <= now) return false;
    this.challenges.delete(challengeHash);
    return true;
  }
  async saveToken(userId: string, encryptedToken: string): Promise<void> { this.tokens.set(userId, encryptedToken); }
  async loadToken(userId: string): Promise<string | null> { return this.tokens.get(userId) || null; }
  async unlinkToken(userId: string): Promise<void> { this.tokens.delete(userId); }
  async beginSync(run: SyncRun): Promise<void> { this.runs.set(run.id, structuredClone(run)); }
  async updateSync(run: SyncRun): Promise<void> { this.runs.set(run.id, structuredClone(run)); }
  async getSync(userId: string, runId: string): Promise<SyncRun | null> { const run = this.runs.get(runId); return run?.userId === userId ? structuredClone(run) : null; }
  async saveRounds(userId: string, rounds: RoundRecord[]): Promise<{ roundsStored: number; rfdsStored: number }> {
    let rfdsStored = 0;
    for (const round of rounds) { this.rounds.set(`${userId}:${round.sourceKey}`, structuredClone({ ...round, userId })); rfdsStored += round.rfds.length; }
    return { roundsStored: rounds.length, rfdsStored };
  }
  async listRounds(userId: string): Promise<RoundRecord[]> { return [...this.rounds.values()].filter((round) => round.userId === userId).map((round) => structuredClone(round)); }
}
