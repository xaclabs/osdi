import { defaultFetch } from '../cron/budget';
import { base64UrlToBytes } from './crypto';

const GITHUB_OIDC_ISSUER = 'https://token.actions.githubusercontent.com';
const DEFAULT_JWKS_URL = `${GITHUB_OIDC_ISSUER}/.well-known/jwks`;
const JWKS_TTL_MS = 10 * 60 * 1000;
const DEFAULT_CLOCK_SKEW_SECONDS = 60;

const textDecoder = new TextDecoder('utf-8');
const textEncoder = new TextEncoder();

export interface VerifiedGithubOidc {
  org: string;
  repo: string;
  ref: string;
  sub: string;
  actor: string;
  workflow: string;
}

export interface VerifyGithubOidcOptions {
  expectedAudience: string;
  allowedOrgs: string[];
  requiredRef?: string;
  allowAnyOrgRepo?: boolean;
  jwksUrl?: string;
  fetchImpl?: typeof fetch;
  now?: number;
  clockSkewSeconds?: number;
}

interface JwksCacheEntry {
  fetchedAt: number;
  keys: Map<string, JsonWebKey>;
}

const jwksCache = new Map<string, JwksCacheEntry>();

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function asBufferSource(bytes: Uint8Array): BufferSource {
  return bytes as unknown as BufferSource;
}

function normalizeAudience(value: string): string {
  return value.trim().replace(/\/+$/, '');
}

function decodeJsonSegment(segment: string): Record<string, unknown> | null {
  try {
    const decoded = textDecoder.decode(base64UrlToBytes(segment));
    const parsed: unknown = JSON.parse(decoded);
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

async function fetchJwks(
  url: string,
  fetchImpl: typeof fetch,
  now: number,
): Promise<JwksCacheEntry | null> {
  try {
    const response = await fetchImpl(url, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        'User-Agent': 'osdi-server',
      },
    });
    if (!response.ok) return null;
    const body = (await response.json()) as { keys?: unknown };
    if (!Array.isArray(body.keys)) return null;
    const keys = new Map<string, JsonWebKey>();
    for (const raw of body.keys) {
      if (!isRecord(raw)) continue;
      const kid = typeof raw.kid === 'string' ? raw.kid.trim() : '';
      if (!kid) continue;
      if (raw.kty !== 'RSA') continue;
      if (typeof raw.n !== 'string' || typeof raw.e !== 'string') continue;
      keys.set(kid, raw as unknown as JsonWebKey);
    }
    const entry: JwksCacheEntry = { fetchedAt: now, keys };
    jwksCache.set(url, entry);
    return entry;
  } catch {
    return null;
  }
}

async function resolveJwk(
  url: string,
  kid: string,
  fetchImpl: typeof fetch,
  now: number,
): Promise<JsonWebKey | null> {
  let entry = jwksCache.get(url);
  let refreshed = false;
  if (!entry || now - entry.fetchedAt >= JWKS_TTL_MS) {
    entry = (await fetchJwks(url, fetchImpl, now)) ?? undefined;
    refreshed = true;
    if (!entry) return null;
  }
  let jwk = entry.keys.get(kid);
  // Unknown kid may be due to key rotation: refresh JWKS once and retry.
  if (!jwk && !refreshed) {
    const fresh = await fetchJwks(url, fetchImpl, now);
    if (fresh) {
      entry = fresh;
      jwk = entry.keys.get(kid);
    }
  }
  return jwk ?? null;
}

function audienceMatches(aud: unknown, expectedAudience: string): boolean {
  const expected = normalizeAudience(expectedAudience);
  if (!expected) return false;
  const candidates =
    typeof aud === 'string'
      ? [aud]
      : Array.isArray(aud)
        ? aud.filter((v) => typeof v === 'string')
        : [];
  return candidates.some((candidate) => normalizeAudience(candidate) === expected);
}

/**
 * Verifies a GitHub Actions OIDC ID token using only standard WebCrypto.
 * Returns null on any malformed token, signature failure, or claim mismatch.
 */
export async function verifyGithubActionsOidcToken(
  token: string,
  options: VerifyGithubOidcOptions,
): Promise<VerifiedGithubOidc | null> {
  try {
    if (typeof token !== 'string') return null;
    const parts = token.split('.');
    if (parts.length !== 3 || parts.some((part) => part.length === 0)) return null;
    const [headerSegment, payloadSegment, signatureSegment] = parts;

    const header = decodeJsonSegment(headerSegment);
    if (!header) return null;
    if (header.alg !== 'RS256') return null;
    const kid = typeof header.kid === 'string' ? header.kid.trim() : '';
    if (!kid) return null;

    const claims = decodeJsonSegment(payloadSegment);
    if (!claims) return null;

    const now = options.now ?? Date.now();
    const skewMs = (options.clockSkewSeconds ?? DEFAULT_CLOCK_SKEW_SECONDS) * 1000;

    if (claims.iss !== GITHUB_OIDC_ISSUER) return null;

    if (typeof claims.exp !== 'number' || !Number.isFinite(claims.exp)) return null;
    if (claims.exp * 1000 < now - skewMs) return null;

    if (claims.nbf !== undefined) {
      if (typeof claims.nbf !== 'number' || !Number.isFinite(claims.nbf)) return null;
      if (claims.nbf * 1000 > now + skewMs) return null;
    }

    if (!audienceMatches(claims.aud, options.expectedAudience)) return null;

    const allowedOrgs = new Set(
      options.allowedOrgs.map((org) => org.trim().toLowerCase()).filter(Boolean),
    );
    const org =
      typeof claims.repository_owner === 'string'
        ? claims.repository_owner.trim().toLowerCase()
        : '';
    if (!org || !allowedOrgs.has(org)) return null;

    const repo =
      typeof claims.repository === 'string' ? claims.repository.trim().toLowerCase() : '';
    if (!repo) return null;
    if (!options.allowAnyOrgRepo && repo !== `${org}/.osdi`) return null;

    const requiredRef = options.requiredRef ?? 'refs/heads/main';
    if (typeof claims.ref !== 'string' || claims.ref !== requiredRef) return null;

    const sub = typeof claims.sub === 'string' ? claims.sub : '';
    if (!sub) return null;
    const actor = typeof claims.actor === 'string' ? claims.actor : '';
    const workflow = typeof claims.workflow === 'string' ? claims.workflow : '';

    const jwksUrl = options.jwksUrl ?? DEFAULT_JWKS_URL;
    const fetchImpl = options.fetchImpl ?? defaultFetch;
    const jwk = await resolveJwk(jwksUrl, kid, fetchImpl, now);
    if (!jwk) return null;

    const key = await crypto.subtle.importKey(
      'jwk',
      jwk,
      { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
      false,
      ['verify'],
    );
    const signature = base64UrlToBytes(signatureSegment);
    const signingInput = textEncoder.encode(`${headerSegment}.${payloadSegment}`);
    const verified = await crypto.subtle.verify(
      'RSASSA-PKCS1-v1_5',
      key,
      asBufferSource(signature),
      asBufferSource(signingInput),
    );
    if (!verified) return null;

    return {
      org,
      repo,
      ref: claims.ref,
      sub,
      actor,
      workflow,
    };
  } catch {
    return null;
  }
}
