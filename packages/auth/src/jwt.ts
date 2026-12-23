// ES256 token checks with Web Crypto, against an app's published keys.

import { AuthError } from "./errors";

export type Jwk = JsonWebKey & { kid?: string };

export interface Claims {
  /** The user id, e.g. `user_0193…`. */
  sub: string;
  /** The session the token belongs to. */
  sid: string;
  iss: string;
  aud: string;
  iat: number;
  exp: number;
  nbf?: number;
  /** The organization they're working in, when your app has those. */
  org?: ActiveOrganization;
  /** Set while one of your own people is signed in as this user. `sub` says who. */
  act?: { sub: string };
  [claim: string]: unknown;
}

/** Where someone is working now, and what they can do there. */
export interface ActiveOrganization {
  id: string;
  slug: string;
  /** `admin`, `member` or one of your own. */
  role: string;
  permissions: string[];
  /** The short names of the teams they're in, when your app has teams on. */
  teams?: string[];
}

/** What to ask of someone, in the organization they're working in. */
export interface Needs {
  role?: string;
  permission?: string;
  /** The short name of a team they have to be in. */
  team?: string;
}

/**
 * Whether someone may do a thing, by the organization in their token:
 *
 *   if (!allows(session.claims, { permission: "invoices:write" })) return forbidden();
 *
 * Nobody passes without an organization.
 */
export function allows(claims: { org?: unknown } | null | undefined, needs: Needs): boolean {
  const org = claims?.org as ActiveOrganization | undefined;
  if (!org) return false;
  return (
    (needs.role === undefined || org.role === needs.role) &&
    (needs.permission === undefined || !!org.permissions?.includes(needs.permission)) &&
    (needs.team === undefined || !!org.teams?.includes(needs.team))
  );
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export function base64UrlDecode(value: string): Uint8Array<ArrayBuffer> {
  const base64 = value
    .replace(/-/g, "+")
    .replace(/_/g, "/")
    .padEnd(Math.ceil(value.length / 4) * 4, "=");
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

export function base64UrlEncode(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function decodeJwt(token: string): {
  header: Record<string, unknown>;
  claims: Record<string, unknown>;
} {
  const [header, claims] = token.split(".");
  if (!header || !claims) throw new AuthError("invalid_token", "Malformed token.");
  try {
    return {
      header: JSON.parse(decoder.decode(base64UrlDecode(header))),
      claims: JSON.parse(decoder.decode(base64UrlDecode(claims))),
    };
  } catch {
    throw new AuthError("invalid_token", "Malformed token.");
  }
}

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

interface CachedKeys {
  keys: Map<string, CryptoKey>;
  fetchedAt: number;
}

const KEYS_TTL_MS = 5 * 60 * 1000;
/** After an unknown key id, wait this long before asking again. */
const REFETCH_COOLDOWN_MS = 10 * 1000;

/** Keeps each issuer's public keys in memory and refreshes them on rotation. */
export class KeyStore {
  private cache = new Map<string, CachedKeys>();
  private pending = new Map<string, Promise<CachedKeys>>();

  constructor(private readonly fetcher: FetchLike) {}

  private async load(issuer: string): Promise<CachedKeys> {
    const inFlight = this.pending.get(issuer);
    if (inFlight) return inFlight;
    const request = (async () => {
      const response = await this.fetcher(`${issuer}/.well-known/jwks.json`, {
        headers: { accept: "application/json" },
      });
      if (!response.ok)
        throw new AuthError(
          "jwks_unavailable",
          `Could not load signing keys (${response.status}).`,
        );
      const body = (await response.json()) as { keys?: Jwk[] };
      const keys = new Map<string, CryptoKey>();
      for (const jwk of body.keys ?? []) {
        if (!jwk.kid || jwk.kty !== "EC" || jwk.crv !== "P-256") continue;
        const { kid, x, y, kty, crv } = jwk;
        keys.set(
          kid,
          await crypto.subtle.importKey(
            "jwk",
            { kty, crv, x, y },
            { name: "ECDSA", namedCurve: "P-256" },
            false,
            ["verify"],
          ),
        );
      }
      const entry = { keys, fetchedAt: Date.now() };
      this.cache.set(issuer, entry);
      return entry;
    })();
    this.pending.set(issuer, request);
    try {
      return await request;
    } finally {
      this.pending.delete(issuer);
    }
  }

  async key(issuer: string, kid: string): Promise<CryptoKey | undefined> {
    let entry = this.cache.get(issuer);
    if (!entry || Date.now() - entry.fetchedAt > KEYS_TTL_MS) entry = await this.load(issuer);
    const found = entry.keys.get(kid);
    if (found) return found;
    // A key we have not seen: the app may have rotated. Ask again, but not too often.
    if (Date.now() - entry.fetchedAt > REFETCH_COOLDOWN_MS)
      return (await this.load(issuer)).keys.get(kid);
    return undefined;
  }
}

/**
 * Check a token's signature, issuer, audience and lifetime. Returns its claims.
 * `leewaySeconds` allows for small clock differences between servers.
 */
export async function verifyJwt(
  token: string,
  options: { keys: KeyStore; issuer: string; audience: string; leewaySeconds?: number },
): Promise<Claims> {
  const parts = token.split(".");
  if (parts.length !== 3) throw new AuthError("invalid_token", "Malformed token.");
  const [headerPart, claimsPart, signaturePart] = parts as [string, string, string];
  const { header, claims } = decodeJwt(token);
  if (header.alg !== "ES256" || typeof header.kid !== "string")
    throw new AuthError("invalid_token", "Unexpected token type.");
  const key = await options.keys.key(options.issuer, header.kid);
  if (!key) throw new AuthError("invalid_token", "Token was signed with an unknown key.");
  const valid = await crypto.subtle.verify(
    { name: "ECDSA", hash: "SHA-256" },
    key,
    base64UrlDecode(signaturePart),
    encoder.encode(`${headerPart}.${claimsPart}`),
  );
  if (!valid) throw new AuthError("invalid_token", "Token signature does not match.");

  const now = Math.floor(Date.now() / 1000);
  const leeway = options.leewaySeconds ?? 5;
  if (claims.iss !== options.issuer)
    throw new AuthError("invalid_token", "Token is from a different issuer.");
  if (claims.aud !== options.audience)
    throw new AuthError("invalid_token", "Token is for a different app.");
  if (typeof claims.exp !== "number" || claims.exp + leeway <= now)
    throw new AuthError("token_expired", "Token has expired.");
  if (typeof claims.nbf === "number" && claims.nbf - leeway > now)
    throw new AuthError("invalid_token", "Token is not valid yet.");
  if (typeof claims.sub !== "string" || typeof claims.sid !== "string")
    throw new AuthError("invalid_token", "Token has no subject.");
  return claims as Claims;
}
