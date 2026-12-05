import type { TabroomFetcher } from "./types";

export const TABROOM_BASE_URL = "https://www.tabroom.com";
export const STUDENT_INDEX_PATH = "/user/student/index.mhtml";
export const MAX_HTML_BYTES = 4 * 1024 * 1024;
export const MAX_BINARY_BYTES = 20 * 1024 * 1024;
export const MAX_RETRIES = 2;
export const MAX_REDIRECTS = 3;
export const RETRYABLE_STATUS = new Set([429, 500, 502, 503, 504]);
export const DEFAULT_ALLOWED_HOSTS = new Set([
  "tabroom.com",
  "www.tabroom.com",
  "static.tabroom.com",
]);

export class TabroomError extends Error {}
export class TabroomAuthExpired extends TabroomError {}

type Fetcher = typeof fetch;
type Sleeper = (milliseconds: number) => Promise<void>;

function safeNumber(value: string | null): number | null {
  if (!value) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

export function safeTabroomUrl(
  pathOrUrl: string,
  allowedHosts: ReadonlySet<string> = DEFAULT_ALLOWED_HOSTS,
): URL {
  const raw = String(pathOrUrl || "").trim();
  if (!raw) throw new TabroomError("Tabroom URL must not be empty");
  const url = raw.startsWith("/") ? new URL(raw, TABROOM_BASE_URL) : new URL(raw);
  const host = url.hostname.toLowerCase().replace(/\.$/, "");
  if (
    url.protocol !== "https:" ||
    !allowedHosts.has(host) ||
    url.username ||
    url.password ||
    url.port
  ) {
    throw new TabroomError("Refusing to fetch a non-Tabroom URL");
  }
  return url;
}

function looksLikeLoginPage(html: string): boolean {
  const lower = html.toLowerCase();
  if (lower.includes("logout.mhtml") || lower.includes("history.mhtml")) return false;
  return lower.includes("login_save.mhtml") || /<input[^>]+(?:type=["']password|name=["']password)/i.test(html);
}

async function readBounded(response: Response, limit: number): Promise<Uint8Array> {
  const declared = safeNumber(response.headers.get("content-length"));
  if (declared !== null && declared > limit) throw new TabroomError("Tabroom response exceeded its size limit");
  if (!response.body) {
    const value = new Uint8Array(await response.arrayBuffer());
    if (value.byteLength > limit) throw new TabroomError("Tabroom response exceeded its size limit");
    return value;
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      total += chunk.value.byteLength;
      if (total > limit) {
        await reader.cancel("response too large");
        throw new TabroomError("Tabroom response exceeded its size limit");
      }
      chunks.push(chunk.value);
    }
  } finally {
    reader.releaseLock();
  }
  const output = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    output.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return output;
}

function retryDelay(response: Response | null, attempt: number): number {
  const retryAfter = response?.headers.get("retry-after");
  const seconds = retryAfter ? Number(retryAfter) : NaN;
  if (Number.isFinite(seconds)) return Math.min(4000, Math.max(0, seconds * 1000));
  return Math.min(4000, 250 * 2 ** attempt + Math.floor(Math.random() * 100));
}

function defaultSleep(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

export interface TabroomClientOptions {
  token: string;
  fetcher?: Fetcher;
  sleeper?: Sleeper;
  allowedHosts?: ReadonlySet<string>;
  maxRetries?: number;
  maxRedirects?: number;
  maxHtmlBytes?: number;
  maxBinaryBytes?: number;
  minRequestIntervalMs?: number;
  now?: () => number;
}

export class TabroomClient implements TabroomFetcher {
  private readonly fetcher: Fetcher;
  private readonly sleeper: Sleeper;
  private readonly allowedHosts: ReadonlySet<string>;
  private readonly maxRetries: number;
  private readonly maxRedirects: number;
  private readonly maxHtmlBytes: number;
  private readonly maxBinaryBytes: number;
  private readonly minRequestIntervalMs: number;
  private readonly now: () => number;
  private lastRequestAt = 0;

  constructor(private readonly options: TabroomClientOptions) {
    if (!options.token?.trim() || options.token.length > 4096) throw new TabroomError("Tabroom token is invalid");
    this.fetcher = options.fetcher || fetch;
    this.sleeper = options.sleeper || defaultSleep;
    this.allowedHosts = options.allowedHosts || DEFAULT_ALLOWED_HOSTS;
    this.maxRetries = Math.max(0, Math.min(5, options.maxRetries ?? MAX_RETRIES));
    this.maxRedirects = Math.max(0, Math.min(5, options.maxRedirects ?? MAX_REDIRECTS));
    this.maxHtmlBytes = Math.max(1, options.maxHtmlBytes ?? MAX_HTML_BYTES);
    this.maxBinaryBytes = Math.max(1, options.maxBinaryBytes ?? MAX_BINARY_BYTES);
    this.minRequestIntervalMs = Math.max(0, Math.min(10000, options.minRequestIntervalMs ?? 1000));
    this.now = options.now || (() => Date.now());
  }

  private async throttle(): Promise<void> {
    const wait = this.minRequestIntervalMs - (this.now() - this.lastRequestAt);
    if (wait > 0) await this.sleeper(wait);
    this.lastRequestAt = this.now();
  }

  private async request(url: URL, timeoutMs = 30000): Promise<Response> {
    let current = url;
    for (let redirect = 0; redirect <= this.maxRedirects; redirect += 1) {
      for (let attempt = 0; attempt <= this.maxRetries; attempt += 1) {
        await this.throttle();
        let response: Response;
        try {
          response = await this.fetcher(current.toString(), {
            method: "GET",
            redirect: "manual",
            headers: {
              "User-Agent": "KDS-tabroom-sync/2.0 (+https://kantian-debate-society.goldenbaychess.workers.dev)",
              Cookie: `TabroomToken=${encodeURIComponent(this.options.token)}`,
            },
            signal: AbortSignal.timeout(timeoutMs),
          });
        } catch (error) {
          if (attempt >= this.maxRetries) throw new TabroomError("Tabroom request failed after retries");
          await this.sleeper(retryDelay(null, attempt));
          continue;
        }
        if (response.status >= 300 && response.status < 400) {
          const location = response.headers.get("location");
          if (!location || redirect >= this.maxRedirects) throw new TabroomError("Tabroom redirect limit exceeded");
          current = safeTabroomUrl(new URL(location, current).toString(), this.allowedHosts);
          break;
        }
        if (RETRYABLE_STATUS.has(response.status) && attempt < this.maxRetries) {
          await this.sleeper(retryDelay(response, attempt));
          continue;
        }
        return response;
      }
      // A redirect assigns `current` and starts the next redirect iteration.
      if (current.toString() === url.toString() || redirect === this.maxRedirects) break;
    }
    throw new TabroomError("Tabroom request failed after redirects");
  }

  private async getBytes(pathOrUrl: string, limit: number, mime: ReadonlySet<string>): Promise<{ response: Response; bytes: Uint8Array }> {
    const response = await this.request(safeTabroomUrl(pathOrUrl, this.allowedHosts));
    if (response.status >= 400) throw new TabroomError(`Tabroom returned HTTP ${response.status}`);
    const contentType = (response.headers.get("content-type") || "").split(";", 1)[0].trim().toLowerCase();
    if (contentType && !mime.has(contentType)) throw new TabroomError("Unexpected Tabroom response type");
    return { response, bytes: await readBounded(response, limit) };
  }

  async getStudentIndex(): Promise<string> {
    const { bytes } = await this.getBytes(STUDENT_INDEX_PATH, this.maxHtmlBytes, new Set(["text/html", "application/xhtml+xml"]));
    const html = new TextDecoder().decode(bytes);
    if (looksLikeLoginPage(html)) throw new TabroomAuthExpired("Tabroom session expired");
    return html;
  }

  async getPage(url: string): Promise<string> {
    const { bytes } = await this.getBytes(url, this.maxHtmlBytes, new Set(["text/html", "application/xhtml+xml"]));
    const html = new TextDecoder().decode(bytes);
    if (looksLikeLoginPage(html)) throw new TabroomAuthExpired("Tabroom session expired");
    return html;
  }

  async fetchBinary(url: string): Promise<Uint8Array> {
    const { bytes } = await this.getBytes(
      url,
      this.maxBinaryBytes,
      new Set([
        "application/pdf",
        "application/msword",
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "application/octet-stream",
        "binary/octet-stream",
      ]),
    );
    return bytes;
  }
}

export async function validateTabroomToken(token: string, options: Omit<TabroomClientOptions, "token"> = {}): Promise<boolean> {
  try {
    await new TabroomClient({ ...options, token, minRequestIntervalMs: options.minRequestIntervalMs ?? 0 }).getStudentIndex();
    return true;
  } catch {
    return false;
  }
}
