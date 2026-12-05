import type { D1Database, TabroomRepository } from "./types";

export const PAIRING_TTL_SECONDS = 5 * 60;
export const MAX_CHALLENGE_BYTES = 256;

const encoder = new TextEncoder();

function toBase64(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function fromBase64(value: string): Uint8Array {
  const binary = atob(value);
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

export async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", encoder.encode(value));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

export interface PairingChallenge {
  challenge: string;
  expiresAt: number;
  expiresIn: number;
}

export async function issuePairingChallenge(
  repository: Pick<TabroomRepository, "issueLinkChallenge">,
  userId: string,
  now = Math.floor(Date.now() / 1000),
): Promise<PairingChallenge> {
  const random = new Uint8Array(32);
  crypto.getRandomValues(random);
  const challenge = toBase64(random).replace(/=+$/g, "").replace(/\+/g, "-").replace(/\//g, "_");
  const expiresAt = now + PAIRING_TTL_SECONDS;
  await repository.issueLinkChallenge(userId, await sha256Hex(challenge), expiresAt);
  return { challenge, expiresAt, expiresIn: PAIRING_TTL_SECONDS };
}

export async function consumePairingChallenge(
  repository: Pick<TabroomRepository, "consumeLinkChallenge">,
  userId: string,
  challenge: string,
  now = Math.floor(Date.now() / 1000),
): Promise<boolean> {
  const normalized = String(challenge || "").trim();
  if (!normalized || new TextEncoder().encode(normalized).byteLength > MAX_CHALLENGE_BYTES) return false;
  return repository.consumeLinkChallenge(userId, await sha256Hex(normalized), now);
}

/**
 * D1 implementation. `DELETE ... RETURNING` is not assumed because D1's
 * supported SQLite surface varies; checking `meta.changes` after DELETE gives
 * a one-statement, single-use consume operation.
 */
export class D1PairingStore implements Pick<TabroomRepository, "issueLinkChallenge" | "consumeLinkChallenge"> {
  constructor(private readonly db: D1Database) {}

  async issueLinkChallenge(userId: string, challengeHash: string, expiresAt: number): Promise<void> {
    await this.db.prepare(
      `INSERT INTO tabroom_link_challenges
         (challenge_hash, user_id, expires_at, created_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(challenge_hash) DO UPDATE SET
         user_id=excluded.user_id, expires_at=excluded.expires_at, created_at=excluded.created_at`,
    ).bind(challengeHash, userId, expiresAt, Math.floor(Date.now() / 1000)).run();
  }

  async consumeLinkChallenge(userId: string, challengeHash: string, now: number): Promise<boolean> {
    const result = await this.db.prepare(
      `DELETE FROM tabroom_link_challenges
       WHERE challenge_hash = ? AND user_id = ? AND expires_at > ?`,
    ).bind(challengeHash, userId, now).run();
    const meta = (result as { meta?: { changes?: number }; changes?: number })?.meta ?? result;
    return Number((meta as { changes?: number }).changes ?? 0) === 1;
  }
}

/** Test-only/local adapter; never use this as production Worker state. */
export class MemoryPairingStore implements Pick<TabroomRepository, "issueLinkChallenge" | "consumeLinkChallenge"> {
  private readonly rows = new Map<string, { userId: string; expiresAt: number }>();

  async issueLinkChallenge(userId: string, challengeHash: string, expiresAt: number): Promise<void> {
    this.rows.set(challengeHash, { userId, expiresAt });
  }

  async consumeLinkChallenge(userId: string, challengeHash: string, now: number): Promise<boolean> {
    const row = this.rows.get(challengeHash);
    if (!row || row.userId !== userId || row.expiresAt <= now) return false;
    this.rows.delete(challengeHash);
    return true;
  }
}

export function base64ToBytes(value: string): Uint8Array {
  return fromBase64(value);
}
