import type { Env } from "./env";

export interface AuthIdentity {
  id: string;
  email?: string;
  name?: string;
}

export class AuthenticationError extends Error {
  constructor(message = "Authentication required") {
    super(message);
    this.name = "AuthenticationError";
  }
}

function decodeBase64Url(value: string): Uint8Array {
  const normalized = value.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - value.length % 4) % 4);
  const binary = atob(normalized);
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

function decodeJson<T>(value: string): T {
  return JSON.parse(new TextDecoder().decode(decodeBase64Url(value))) as T;
}

function arrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return new Uint8Array(bytes).buffer as ArrayBuffer;
}

interface JwtHeader {
  alg?: string;
  kid?: string;
}

interface AccessClaims {
  sub?: string;
  email?: string;
  name?: string;
  iss?: string;
  aud?: string | string[];
  exp?: number;
  nbf?: number;
}

interface AccessRuntimeContext {
  access?: {
    getIdentity(): Promise<Record<string, unknown> | undefined>;
  };
}

async function identityFromContext(context: AccessRuntimeContext): Promise<AuthIdentity | undefined> {
  if (!context.access) return undefined;
  let identity: Record<string, unknown> | undefined;
  try {
    identity = await context.access.getIdentity();
  } catch {
    throw new AuthenticationError("Cloudflare Access identity unavailable");
  }
  if (!identity || typeof identity !== "object") throw new AuthenticationError("Authentication required");
  // user_uuid/sub is required: email alone is mutable and must not become the
  // durable D1 owner key.
  const id = typeof identity.user_uuid === "string"
    ? identity.user_uuid.trim()
    : typeof identity.sub === "string" ? identity.sub.trim() : "";
  if (!id || id.length > 256) throw new AuthenticationError("Access identity has no stable subject");
  const email = typeof identity.email === "string" ? identity.email.trim().slice(0, 320) : undefined;
  const name = typeof identity.name === "string" ? identity.name.trim().slice(0, 320) : undefined;
  return { id, email, name };
}

function cookieValue(request: Request, name: string): string | undefined {
  const cookies = request.headers.get("Cookie") || "";
  for (const item of cookies.split(";")) {
    const [key, ...parts] = item.trim().split("=");
    if (key === name) return parts.join("=");
  }
  return undefined;
}

function audienceMatches(actual: string | string[] | undefined, expected: string): boolean {
  return Array.isArray(actual) ? actual.includes(expected) : actual === expected;
}

async function verifyAccessJwt(token: string, env: Env): Promise<AuthIdentity> {
  const parts = token.split(".");
  if (parts.length !== 3) throw new AuthenticationError("Invalid Access token");
  let header: JwtHeader;
  let claims: AccessClaims;
  try {
    header = decodeJson<JwtHeader>(parts[0]);
    claims = decodeJson<AccessClaims>(parts[1]);
  } catch {
    throw new AuthenticationError("Invalid Access token");
  }
  const domain = (env.ACCESS_TEAM_DOMAIN || "").trim().replace(/\/$/, "");
  const audience = (env.ACCESS_AUDIENCE || "").trim();
  if (!domain || !audience || header.alg !== "RS256" || !header.kid || !claims.sub) {
    throw new AuthenticationError("Access verification is not configured");
  }
  const now = Math.floor(Date.now() / 1000);
  if ((claims.exp !== undefined && claims.exp <= now) || (claims.nbf !== undefined && claims.nbf > now + 30)) {
    throw new AuthenticationError("Access token expired or not active");
  }
  if (claims.iss !== `${domain}/` && claims.iss !== domain) {
    throw new AuthenticationError("Access token issuer mismatch");
  }
  if (!audienceMatches(claims.aud, audience)) {
    throw new AuthenticationError("Access token audience mismatch");
  }

  const certsUrl = `${domain}/cdn-cgi/access/certs`;
  const certResponse = await fetch(certsUrl, { headers: { Accept: "application/json" } });
  if (!certResponse.ok) throw new AuthenticationError("Could not load Access signing keys");
  const certs = (await certResponse.json()) as { keys?: JsonWebKey[] };
  const jwk = certs.keys?.find((key) => (key as JsonWebKey & { kid?: string }).kid === header.kid);
  if (!jwk) throw new AuthenticationError("Access signing key not found");
  const cryptoKey = await crypto.subtle.importKey(
    "jwk",
    jwk,
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["verify"],
  );
  const valid = await crypto.subtle.verify(
    "RSASSA-PKCS1-v1_5",
    cryptoKey,
    arrayBuffer(decodeBase64Url(parts[2])),
    arrayBuffer(new TextEncoder().encode(`${parts[0]}.${parts[1]}`)),
  );
  if (!valid) throw new AuthenticationError("Access token signature invalid");
  return { id: claims.sub, email: claims.email, name: claims.name };
}

/**
 * Resolve a Cloudflare Access identity. The only local bypass is a test-only
 * header when APP_ENV is exactly "test"; production never trusts that header.
 */
export async function authenticate(request: Request, env: Env, context?: AccessRuntimeContext): Promise<AuthIdentity> {
  const contextIdentity = context ? await identityFromContext(context) : undefined;
  if (contextIdentity) return contextIdentity;
  if (env.APP_ENV === "test") {
    const testId = request.headers.get("x-kds-test-user")?.trim();
    if (testId && /^[A-Za-z0-9._:@-]{1,160}$/.test(testId)) {
      return { id: testId, email: request.headers.get("x-kds-test-email") || undefined };
    }
  }
  const token = request.headers.get("Cf-Access-Jwt-Assertion") || cookieValue(request, "CF_Authorization");
  if (!token) throw new AuthenticationError();
  return verifyAccessJwt(token, env);
}
