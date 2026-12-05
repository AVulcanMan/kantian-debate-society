import { parseHistoryPage, parseStudentIndex } from "./parser";
import { TabroomAuthExpired } from "./client";
import type { EncryptedTokenStore } from "./token";
import type { AuthenticatedUser, SyncQueueMessage, SyncRun, TabroomFetcher, TabroomRepository } from "./types";

function newRun(userId: string, id = crypto.randomUUID() as SyncRun["id"]): SyncRun {
  const now = Math.floor(Date.now() / 1000);
  return {
    id,
    userId,
    status: "queued",
    totalEntries: 0,
    entriesDone: 0,
    roundsFound: 0,
    roundsStored: 0,
    rfdsStored: 0,
    errors: [],
    startedAt: now,
    updatedAt: now,
  };
}

export interface SyncOptions {
  user: AuthenticatedUser;
  fetcher: TabroomFetcher;
  repository: TabroomRepository;
  runId?: string;
}

/** Request-bounded sync engine. Queue consumers can call this repeatedly and
 * use the persisted run row to resume/inspect partial progress. */
export async function runTabroomSync(options: SyncOptions): Promise<SyncRun> {
  const run = newRun(options.user.id, options.runId);
  run.status = "running";
  await options.repository.beginSync(run);
  try {
    const indexHtml = await options.fetcher.getStudentIndex();
    const entries = parseStudentIndex(indexHtml);
    run.totalEntries = entries.length;
    await options.repository.updateSync(run);
    for (const entry of entries) {
      try {
        const html = await options.fetcher.getPage(entry.resultsUrl);
        const parsed = parseHistoryPage(html, {
          userId: options.user.id,
          tournament: entry.tournament,
          tournamentId: entry.tournamentId,
          studentId: entry.studentId,
          date: entry.date,
          division: entry.division,
          rawUrl: entry.resultsUrl,
        });
        run.roundsFound += parsed.rounds.length;
        run.errors.push(...parsed.skipped);
        const stored = await options.repository.saveRounds(options.user.id, parsed.rounds);
        run.roundsStored += stored.roundsStored;
        run.rfdsStored += stored.rfdsStored;
      } catch (error) {
        if (error instanceof TabroomAuthExpired) {
          run.status = "expired";
          run.errors.push("Tabroom session expired");
          break;
        }
        run.errors.push(`${entry.tournament}: sync failed`);
      }
      run.entriesDone += 1;
      run.updatedAt = Math.floor(Date.now() / 1000);
      await options.repository.updateSync(run);
      if ((run.status as string) === "expired") break;
    }
    if (run.status !== "expired") run.status = run.errors.length ? "partial" : "completed";
  } catch (error) {
    run.status = error instanceof TabroomAuthExpired ? "expired" : "failed";
    run.errors.push(error instanceof TabroomAuthExpired ? "Tabroom session expired" : "Tabroom sync failed");
  }
  run.updatedAt = Math.floor(Date.now() / 1000);
  run.finishedAt = run.updatedAt;
  await options.repository.updateSync(run);
  return run;
}

export function queuedSyncRun(userId: string, runId = crypto.randomUUID()): SyncRun {
  return newRun(userId, runId);
}

export interface SyncConsumerOptions {
  repository: TabroomRepository;
  tokenStore: Pick<EncryptedTokenStore, "load">;
  clientForToken: (token: string) => TabroomFetcher;
}

/** Queue-ready consumer entrypoint. The queue message carries only a user and
 * run id; the encrypted token is decrypted just for this request and is never
 * placed in the queue payload. */
export async function consumeTabroomSyncMessage(
  message: SyncQueueMessage,
  options: SyncConsumerOptions,
): Promise<SyncRun | null> {
  if (message.type !== "tabroom.sync" || !message.userId || !message.runId) return null;
  const existing = await options.repository.getSync(message.userId, message.runId);
  if (!existing) return null;
  const token = await options.tokenStore.load(message.userId);
  if (!token) {
    const now = Math.floor(Date.now() / 1000);
    const failed: SyncRun = { ...existing, status: "expired", errors: [...existing.errors, "Tabroom account is not linked"].slice(-100), updatedAt: now, finishedAt: now };
    await options.repository.updateSync(failed);
    return failed;
  }
  return runTabroomSync({ user: { id: message.userId }, fetcher: options.clientForToken(token), repository: options.repository, runId: message.runId });
}
