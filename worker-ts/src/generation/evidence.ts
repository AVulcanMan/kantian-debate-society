import type {
  EvidenceArticle,
  EvidenceSearch,
  EvidenceSearchResult,
} from "./types";

function text(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const cleaned = value.replace(/\s+/g, " ").trim();
  return cleaned || undefined;
}

function canonicalUrl(value: string | undefined): string | undefined {
  if (!value) return undefined;
  try {
    const url = new URL(value);
    // Tracking parameters are not evidence identity and make cache keys drift.
    const params: Array<[string, string]> = [];
    url.searchParams.forEach((value, key) => {
      if (!/^(utm_|fbclid$|gclid$|ocid$)/i.test(key)) params.push([key, value]);
    });
    params.sort(([keyA, valueA], [keyB, valueB]) =>
      `${keyA}\u0000${valueA}`.localeCompare(`${keyB}\u0000${valueB}`),
    );
    url.search = new URLSearchParams(params).toString();
    url.hash = "";
    return url.toString();
  } catch {
    return value;
  }
}

function decodeXml(value: string): string {
  return value
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/<[^>]+>/g, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_, code: string) => String.fromCodePoint(Number(code)))
    .replace(/&#x([\da-f]+);/gi, (_, code: string) => String.fromCodePoint(parseInt(code, 16)))
    .replace(/<[^>]+>/g, " ");
}

function xmlField(fragment: string, tag: string): string | undefined {
  const match = fragment.match(new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`, "i"));
  return match ? text(decodeXml(match[1])) : undefined;
}

async function responseTextLimited(
  response: Response,
  maxBytes: number,
): Promise<string> {
  const advertised = Number(response.headers.get("content-length") || 0);
  if (advertised > maxBytes) throw new Error("Evidence RSS response exceeds size limit");
  if (!response.body) {
    const value = await response.text();
    if (new TextEncoder().encode(value).byteLength > maxBytes) {
      throw new Error("Evidence RSS response exceeds size limit");
    }
    return value;
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const next = await reader.read();
      if (next.done) break;
      total += next.value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        throw new Error("Evidence RSS response exceeds size limit");
      }
      chunks.push(next.value);
    }
  } finally {
    reader.releaseLock();
  }
  const joined = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    joined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(joined);
}

function sourceFromUrl(url: string | undefined): string | undefined {
  if (!url) return undefined;
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return undefined;
  }
}

/** Normalize and deduplicate provider results into stable N1, N2, ... records. */
export function normalizeEvidence(
  results: readonly EvidenceSearchResult[],
  limit = 8,
): EvidenceArticle[] {
  const seen = new Set<string>();
  const normalized: Omit<EvidenceArticle, "id">[] = [];
  for (const result of results) {
    const title = text(result.title);
    if (!title) continue;
    const url = canonicalUrl(text(result.url));
    const key = (url || title.toLocaleLowerCase()).trim();
    if (seen.has(key)) continue;
    seen.add(key);
    normalized.push({
      title,
      source: text(result.source) || sourceFromUrl(url),
      published: text(result.published) || text(result.publishedAt),
      url,
      snippet: text(result.snippet) || text(result.description),
    });
    if (normalized.length >= Math.max(0, limit)) break;
  }
  return normalized.map((article, index) => ({ id: `N${index + 1}`, ...article }));
}

/** Render evidence with all provenance needed for a sourceable generation. */
export function evidenceContext(articles: readonly EvidenceArticle[]): string {
  if (!articles.length) return "";
  const lines = [
    "RECENT EVIDENCE CONTEXT (leads only; cite source IDs; do not infer beyond title/snippet):",
  ];
  for (const article of articles) {
    const source = article.source ? ` (${article.source})` : "";
    const date = article.published ? ` — ${article.published}` : "";
    lines.push(`- [${article.id}] ${article.title}${source}${date}`);
    if (article.url) lines.push(`  URL: ${article.url}`);
    if (article.snippet) lines.push(`  Snippet: ${article.snippet}`);
  }
  return lines.join("\n");
}

export function sourceIds(articles: readonly EvidenceArticle[]): Set<string> {
  return new Set(articles.map((article) => article.id.toUpperCase()));
}

export interface NewsApiSearchOptions {
  apiKey: string;
  endpoint?: string;
  fetcher?: typeof fetch;
}

/** A small Workers-safe NewsAPI adapter; provider output is normalized before use. */
export class NewsApiEvidenceSearch implements EvidenceSearch {
  private readonly apiKey: string;
  private readonly endpoint: string;
  private readonly fetcher: typeof fetch;

  constructor(options: NewsApiSearchOptions) {
    this.apiKey = options.apiKey;
    this.endpoint = options.endpoint || "https://newsapi.org/v2/everything";
    this.fetcher = options.fetcher || fetch;
  }

  async search(query: string, limit = 8): Promise<EvidenceArticle[]> {
    const url = new URL(this.endpoint);
    url.searchParams.set("q", query || "world");
    url.searchParams.set("language", "en");
    url.searchParams.set("sortBy", "publishedAt");
    url.searchParams.set("pageSize", String(Math.min(Math.max(limit, 1), 100)));
    const response = await this.fetcher(url.toString(), {
      headers: { Accept: "application/json", "X-Api-Key": this.apiKey },
    });
    if (!response.ok) {
      throw new Error(`Evidence search failed (${response.status})`);
    }
    const payload = (await response.json()) as { articles?: EvidenceSearchResult[] };
    return normalizeEvidence(payload.articles || [], limit);
  }
}

export interface GoogleNewsRssSearchOptions {
  endpoint?: string;
  fetcher?: typeof fetch;
  timeoutMs?: number;
  maxBytes?: number;
}

/**
 * No-credential Google News RSS search for Workers. The query is encoded by
 * URLSearchParams, the response is bounded before XML parsing, and all records
 * go through the same URL/title dedupe and N-ID provenance normalization.
 */
export class GoogleNewsRssEvidenceSearch implements EvidenceSearch {
  private readonly endpoint: string;
  private readonly fetcher: typeof fetch;
  private readonly timeoutMs: number;
  private readonly maxBytes: number;

  constructor(options: GoogleNewsRssSearchOptions = {}) {
    this.endpoint = options.endpoint || "https://news.google.com/rss/search";
    this.fetcher = options.fetcher || fetch;
    this.timeoutMs = Math.min(Math.max(options.timeoutMs ?? 5000, 25), 15000);
    this.maxBytes = Math.min(Math.max(options.maxBytes ?? 256 * 1024, 1024), 1024 * 1024);
  }

  async search(query: string, limit = 8): Promise<EvidenceArticle[]> {
    const boundedLimit = Math.min(Math.max(Math.floor(limit), 1), 50);
    const safeQuery = (query || "world").trim().slice(0, 240) || "world";
    const url = new URL(this.endpoint);
    url.searchParams.set("q", safeQuery);
    url.searchParams.set("hl", "en-US");
    url.searchParams.set("gl", "US");
    url.searchParams.set("ceid", "US:en");

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const response = await this.fetcher(url.toString(), {
        headers: { Accept: "application/rss+xml, application/xml, text/xml" },
        signal: controller.signal,
      });
      if (!response.ok) throw new Error(`Google News RSS failed (${response.status})`);
      const xml = await responseTextLimited(response, this.maxBytes);
      const results: EvidenceSearchResult[] = [];
      for (const match of xml.matchAll(/<item\b[^>]*>([\s\S]*?)<\/item>/gi)) {
        const item = match[1];
        let title = xmlField(item, "title");
        const source = xmlField(item, "source") || undefined;
        if (title && !source && title.includes(" - ")) {
          const split = title.lastIndexOf(" - ");
          title = title.slice(0, split).trim();
        }
        if (!title) continue;
        results.push({
          title,
          source,
          url: xmlField(item, "link") || xmlField(item, "guid"),
          published: xmlField(item, "pubDate"),
          snippet: xmlField(item, "description"),
        });
        if (results.length >= boundedLimit * 3) break;
      }
      return normalizeEvidence(results, boundedLimit);
    } finally {
      clearTimeout(timer);
    }
  }
}

export interface DefaultEvidenceOptions extends GoogleNewsRssSearchOptions {
  newsApiKey?: string;
  newsApiEndpoint?: string;
}

/** Prefer NewsAPI when explicitly configured; otherwise use open Google RSS. */
export function createDefaultEvidenceSearch(options: DefaultEvidenceOptions = {}): EvidenceSearch {
  if (options.newsApiKey) {
    return new NewsApiEvidenceSearch({
      apiKey: options.newsApiKey,
      endpoint: options.newsApiEndpoint,
      fetcher: options.fetcher,
    });
  }
  return new GoogleNewsRssEvidenceSearch(options);
}
