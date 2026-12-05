import type { RfdRecord, RoundRecord, TournamentEntry } from "./types";

const ENTITY_MAP: Record<string, string> = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", rsquo: "’", ldquo: "“", rdquo: "”",
};

function decodeHtml(value: string): string {
  return value
    .replace(/&#(\d+);/g, (_, code) => String.fromCharCode(Number(code)))
    .replace(/&#x([0-9a-f]+);/gi, (_, code) => String.fromCharCode(parseInt(code, 16)))
    .replace(/&([a-z]+);/gi, (_, entity) => ENTITY_MAP[entity.toLowerCase()] ?? `&${entity};`);
}

export function textContent(value: string): string {
  return decodeHtml(value.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, "").replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, "").replace(/<[^>]+>/g, " "))
    .replace(/\s+/g, " ").trim();
}

function attr(tag: string, name: string): string | null {
  const match = tag.match(new RegExp(`${name}\\s*=\\s*(["'])(.*?)\\1`, "i"));
  return match ? decodeHtml(match[2]) : null;
}

function cells(row: string, tagName: "td" | "th"): string[] {
  return [...row.matchAll(new RegExp(`<${tagName}\\b[^>]*>([\\s\\S]*?)<\\/${tagName}>`, "gi"))].map((match) => match[1]);
}

function absoluteStudentUrl(href: string): string {
  const decoded = decodeHtml(href.trim());
  if (decoded.startsWith("/")) return decoded;
  if (/^https?:\/\//i.test(decoded)) return decoded;
  return `/user/student/${decoded}`;
}

function queryValue(url: string, name: string): string | null {
  try {
    return new URL(url, "https://www.tabroom.com").searchParams.get(name);
  } catch {
    return null;
  }
}

export function parseStudentIndex(html: string): TournamentEntry[] {
  const entries: TournamentEntry[] = [];
  const seen = new Set<string>();
  for (const match of html.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)) {
    const row = match[1];
    const anchor = row.match(/<a\b[^>]*href\s*=\s*(["'])([^"']*history\.mhtml[^"']*)\1[^>]*>/i);
    if (!anchor) continue;
    const resultsUrl = absoluteStudentUrl(anchor[2]);
    if (seen.has(resultsUrl)) continue;
    const tdTags = [...row.matchAll(/<td\b([^>]*)>([\s\S]*?)<\/td>/gi)];
    if (!tdTags.length) continue;
    const values = tdTags.map((td) => textContent(td[2]));
    const tournament = values[0];
    if (!tournament) continue;
    const dateCell = tdTags.find((td) => attr(td[1], "data-text"));
    const sortableDate = dateCell ? attr(dateCell[1], "data-text")?.split(/\s+/, 1)[0] : null;
    entries.push({
      tournament,
      date: sortableDate || values[1] || null,
      code: values[2] || null,
      division: values[3] || null,
      resultsUrl,
      tournamentId: queryValue(resultsUrl, "tourn_id"),
      studentId: queryValue(resultsUrl, "student_id"),
    });
    seen.add(resultsUrl);
  }
  return entries;
}

const ELIM_RE = /\b(?:finals?|semi(?:finals?|s)?|quarter(?:finals?|s)?|oct(?:a|o)(?:finals?|s)?|doubles?|triples?|runoffs?|elim(?:s|ination)?)(?:\b|(?=\d))/i;

export function inferIsElim(label?: string | null): boolean {
  return !!label && ELIM_RE.test(label.trim());
}

export function normalizeSide(side?: string | null): string | null {
  const value = side?.trim().toLowerCase().replace(/\s*(1st|2nd|first|second|prime|member|speaker|\d+)\s*$/, "");
  if (!value) return null;
  if (["aff", "affirmative", "gov", "government", "pro", "proposition"].includes(value)) return "aff";
  if (["neg", "negative", "negation", "opp", "opposition", "con", "contra"].includes(value)) return "neg";
  return value;
}

function ownInitials(name: string): string {
  return name.split(/\s+/).filter(Boolean).map((part) => part[0]).join("").toUpperCase();
}

function parseFloatOrNull(value: string): number | null {
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function parseJudges(html: string, initials: string): RfdRecord[] {
  const output: RfdRecord[] = [];
  const blocks = [...html.matchAll(/<div\b[^>]*class\s*=\s*(["'])[^"']*flexrow[^"']*\1[^>]*>([\s\S]*?)<\/div>/gi)];
  const candidates = blocks.length ? blocks.map((match) => match[2]) : [html];
  for (const block of candidates) {
    const names = [...block.matchAll(/<span\b[^>]*title\s*=\s*(["'])(.*?)\1[^>]*>/gi)]
      .map((match) => textContent(match[2]))
      .filter((name) => name && name.toLowerCase() !== "paradigm");
    const name = names[0];
    if (!name) continue;
    const voteMatch = block.match(/<span\b[^>]*class\s*=\s*(["'])[^"']*semibold[^"']*centeralign[^"']*\1[^>]*>([\s\S]*?)<\/span>/i);
    const voteText = textContent(voteMatch?.[2] || "").toUpperCase();
    const vote = voteText === "W" || voteText === "L" ? voteText : null;
    let points: number | null = null;
    for (const pair of block.matchAll(/<span\b[^>]*class\s*=\s*(["'])[^"']*full[^"']*\1[^>]*>([\s\S]*?)<\/span>/gi)) {
      const parts = textContent(pair[2]).split(/\s+/);
      if (parts.length >= 2 && parts[0].toUpperCase() === initials) {
        points = parseFloatOrNull(parts[1]);
        break;
      }
    }
    output.push({ judge: name, vote, points, rfdText: null });
  }
  return output;
}

function parseFeedback(html: string): Map<string, string> {
  const feedback = new Map<string, string>();
  for (const match of html.matchAll(/<h5\b[^>]*>([\s\S]*?)<\/h5>([\s\S]*?)(?=<h5\b|<\/tr>)/gi)) {
    const judge = textContent(match[1]);
    const body = textContent(match[2]);
    if (judge && body) feedback.set(judge, body);
  }
  return feedback;
}

export interface HistoryParseOptions {
  userId: string;
  tournament: string;
  tournamentId?: string | null;
  studentId?: string | null;
  date?: string | null;
  division?: string | null;
  rawUrl?: string | null;
}

export function parseHistoryPage(html: string, options: HistoryParseOptions): { rounds: RoundRecord[]; skipped: string[] } {
  const skipped: string[] = [];
  const headingName = textContent(html.match(/<div\b[^>]*blueborderbottom[^>]*>[\s\S]*?<h4\b[^>]*>([\s\S]*?)<\/h4>/i)?.[1] || "");
  const initials = ownInitials(headingName);
  const rounds: RoundRecord[] = [];
  for (const rowMatch of html.matchAll(/<tr\b[^>]*class\s*=\s*(["'])[^"']*\brow\b[^"']*\1[^>]*>([\s\S]*?)<\/tr>/gi)) {
    const row = rowMatch[2];
    const td = cells(row, "td");
    if (!td.length) {
      skipped.push(`${options.tournament}: round row with no cells`);
      continue;
    }
    const label = textContent(td[0]);
    if (!label) {
      skipped.push(`${options.tournament}: round row with no label`);
      continue;
    }
    const judgesCell = td[td.length - 1];
    const judges = parseJudges(judgesCell, initials);
    if (!judges.length) {
      skipped.push(`${options.tournament} ${label}: no judges/results`);
      continue;
    }
    const rowEnd = (rowMatch.index || 0) + rowMatch[0].length;
    const feedbackRow = html.slice(rowEnd).match(/^\s*<tr\b[^>]*class\s*=\s*(["'])[^"']*feedback[^"']*\1[^>]*>([\s\S]*?)<\/tr>/i);
    const feedback = parseFeedback(feedbackRow?.[2] || "");
    for (const judge of judges) judge.rfdText = feedback.get(judge.judge) || null;
    const wins = judges.filter((judge) => judge.vote === "W").length;
    const losses = judges.filter((judge) => judge.vote === "L").length;
    const result = wins > losses ? "W" : losses > wins ? "L" : "unknown";
    const ownPoints = judges.map((judge) => judge.points).filter((point): point is number => point !== null);
    const opponent = textContent(td.length > 2 ? td[td.length - 2] : "") || null;
    const sourceKey = [options.tournamentId || options.tournament, options.studentId || "", options.date || "", label, opponent || ""].join("|");
    rounds.push({
      userId: options.userId,
      sourceKey,
      tournament: options.tournament,
      tournamentId: options.tournamentId,
      studentId: options.studentId,
      date: options.date,
      division: options.division,
      roundLabel: label,
      isElim: inferIsElim(label),
      side: normalizeSide(td.length > 1 ? textContent(td[1]) : null),
      opponent,
      result,
      panelSplit: judges.length > 1 && (wins || losses) ? `${Math.max(wins, losses)}-${Math.min(wins, losses)}` : null,
      speakerPoints: ownPoints.length ? Math.round((ownPoints.reduce((sum, point) => sum + point, 0) / ownPoints.length) * 100) / 100 : null,
      rawUrl: options.rawUrl,
      rfds: judges,
      event: null,
    });
  }
  rounds.reverse();
  return { rounds, skipped };
}
