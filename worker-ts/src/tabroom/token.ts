import type { TabroomRepository } from "./types";
import { sha256Hex } from "./pairing";

const encoder = new TextEncoder();
const TOKEN_FORMAT = "v1";

function toBase64(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function fromBase64(value: string): Uint8Array {
  const binary = atob(value);
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

function timingSafeEqual(left: Uint8Array, right: Uint8Array): boolean {
  if (left.length !== right.length) return false;
  let difference = 0;
  for (let index = 0; index < left.length; index += 1) difference |= left[index] ^ right[index];
  return difference === 0;
}

/** AES-GCM token envelope. No plaintext token or key is written to D1. */
export class TokenCipher {
  private keyPromise: Promise<CryptoKey>;

  constructor(secret: string) {
    if (!secret || new TextEncoder().encode(secret).byteLength < 32) {
      throw new Error("TABROOM_TOKEN_KEY must be at least 32 bytes");
    }
    this.keyPromise = crypto.subtle.digest("SHA-256", encoder.encode(secret)).then((digest) =>
      crypto.subtle.importKey("raw", digest, { name: "AES-GCM" }, false, ["encrypt", "decrypt"]),
    );
  }

  async encrypt(userId: string, token: string): Promise<string> {
    const normalized = token.trim();
    if (!normalized || normalized.length > 4096) throw new Error("Tabroom token is invalid");
    const iv = new Uint8Array(12);
    crypto.getRandomValues(iv);
    const ciphertext = await crypto.subtle.encrypt(
      { name: "AES-GCM", iv, additionalData: encoder.encode(userId) },
      await this.keyPromise,
      encoder.encode(normalized),
    );
    return `${TOKEN_FORMAT}.${toBase64(iv)}.${toBase64(new Uint8Array(ciphertext))}`;
  }

  async decrypt(userId: string, envelope: string): Promise<string> {
    const parts = envelope.split(".");
    if (parts.length !== 3 || parts[0] !== TOKEN_FORMAT) throw new Error("Invalid token envelope");
    try {
      const plaintext = await crypto.subtle.decrypt(
        { name: "AES-GCM", iv: new Uint8Array(fromBase64(parts[1])).buffer as ArrayBuffer, additionalData: encoder.encode(userId) },
        await this.keyPromise,
        new Uint8Array(fromBase64(parts[2])).buffer as ArrayBuffer,
      );
      return new TextDecoder().decode(plaintext);
    } catch {
      throw new Error("Unable to decrypt Tabroom token");
    }
  }
}

export async function tokenFingerprint(token: string): Promise<string> {
  return (await sha256Hex(token.trim())).slice(0, 32);
}

export class EncryptedTokenStore {
  constructor(
    private readonly repository: Pick<TabroomRepository, "saveToken" | "loadToken" | "unlinkToken">,
    private readonly cipher: TokenCipher,
  ) {}

  async save(userId: string, token: string, now = Math.floor(Date.now() / 1000)): Promise<void> {
    const encrypted = await this.cipher.encrypt(userId, token);
    await this.repository.saveToken(userId, encrypted, await tokenFingerprint(token), now);
  }

  async load(userId: string): Promise<string | null> {
    const envelope = await this.repository.loadToken(userId);
    return envelope ? this.cipher.decrypt(userId, envelope) : null;
  }

  unlink(userId: string): Promise<void> {
    return this.repository.unlinkToken(userId);
  }
}

export function constantTimeStringEquals(left: string, right: string): boolean {
  return timingSafeEqual(encoder.encode(left), encoder.encode(right));
}
