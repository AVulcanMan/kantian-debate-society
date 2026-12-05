/** Cloudflare-facing contracts for the Tabroom integration.
 *
 * The module intentionally depends on these small interfaces rather than on
 * a particular Worker entrypoint.  A WSGI/Flask adapter, a native Worker, or
 * a Queue consumer can all use the same repository and sync engine.
 */

export interface D1ResultMeta {
  changes?: number;
  rows_read?: number;
  last_row_id?: number;
}

export interface D1Result<T = Record<string, unknown>> {
  results?: T[];
  success?: boolean;
  meta?: D1ResultMeta;
}

export interface D1PreparedStatement {
  bind(...values: unknown[]): D1PreparedStatement;
  all<T = Record<string, unknown>>(): Promise<D1Result<T>>;
  run(): Promise<D1ResultMeta | D1Result<Record<string, unknown>>>;
}

export interface D1Database {
  prepare(sql: string): D1PreparedStatement;
  /** The module does not depend on the result shape of a batch write. */
  batch(statements: D1PreparedStatement[]): Promise<unknown[]>;
}

export interface SyncQueue {
  send(message: SyncQueueMessage): Promise<void>;
}

export interface TabroomEnv {
  KDS_DB: D1Database;
  TABROOM_TOKEN_KEY: string;
  KDS_EXTENSION_ORIGINS?: string;
  TABROOM_SYNC_QUEUE?: SyncQueue;
  TABROOM_ALLOWED_HOSTS?: string;
  [key: string]: unknown;
}

export interface AuthenticatedUser {
  id: string;
  email?: string | null;
  displayName?: string | null;
}

export type SyncStatus = "queued" | "running" | "completed" | "partial" | "failed" | "expired";

export interface SyncQueueMessage {
  type: "tabroom.sync";
  runId: string;
  userId: string;
}

export interface SyncRun {
  id: string;
  userId: string;
  status: SyncStatus;
  totalEntries: number;
  entriesDone: number;
  roundsFound: number;
  roundsStored: number;
  rfdsStored: number;
  errors: string[];
  startedAt: number;
  updatedAt: number;
  finishedAt?: number;
}

export interface TournamentEntry {
  tournament: string;
  date?: string | null;
  code?: string | null;
  division?: string | null;
  resultsUrl: string;
  tournamentId?: string | null;
  studentId?: string | null;
}

export interface RfdRecord {
  judge: string;
  points?: number | null;
  vote?: "W" | "L" | null;
  rfdText?: string | null;
}

export interface RoundRecord {
  userId: string;
  sourceKey: string;
  tournament: string;
  tournamentId?: string | null;
  studentId?: string | null;
  date?: string | null;
  event?: string | null;
  division?: string | null;
  roundLabel?: string | null;
  isElim: boolean;
  side?: string | null;
  opponent?: string | null;
  result: "W" | "L" | "unknown";
  panelSplit?: string | null;
  speakerPoints?: number | null;
  rawUrl?: string | null;
  rfds: RfdRecord[];
}

export interface TabroomRepository {
  issueLinkChallenge(userId: string, challengeHash: string, expiresAt: number): Promise<void>;
  consumeLinkChallenge(userId: string, challengeHash: string, now: number): Promise<boolean>;
  saveToken(userId: string, encryptedToken: string, fingerprint: string, now: number): Promise<void>;
  loadToken(userId: string): Promise<string | null>;
  unlinkToken(userId: string): Promise<void>;
  beginSync(run: SyncRun): Promise<void>;
  updateSync(run: SyncRun): Promise<void>;
  getSync(userId: string, runId: string): Promise<SyncRun | null>;
  saveRounds(userId: string, rounds: RoundRecord[]): Promise<{ roundsStored: number; rfdsStored: number }>;
  listRounds(userId: string, limit?: number): Promise<RoundRecord[]>;
}

export interface TabroomFetcher {
  getStudentIndex(): Promise<string>;
  getPage(url: string): Promise<string>;
  fetchBinary(url: string): Promise<Uint8Array>;
}
