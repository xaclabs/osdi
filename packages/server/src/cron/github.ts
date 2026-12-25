import type { OSDIConfig, OSDIEnv } from '../config';
import { createGithubAppJwt } from '../lib/crypto';
import { chunkIngestBatch, fetchGithubSyncBatch, GithubSyncHttpError } from '../lib/github-sync';
import { getSystemValue, setSystemValue } from '../lib/secrets';
import { toMs, toMsOrNull } from '../lib/util';
import { applyIngestBatch } from '../routes/internal';
import { BudgetExhaustedError, type SubrequestBudget } from './budget';

const GITHUB_API = 'https://api.github.com';

interface GithubRateInfo {
  rateLimited: boolean;
  resetAt: number | null;
}

export const GithubHttpError = GithubSyncHttpError;
export type GithubHttpError = GithubSyncHttpError;

function inspectRateLimit(response: Response, now: number): GithubRateInfo {
  const remainingHeader = response.headers.get('x-ratelimit-remaining');
  const resetHeader = response.headers.get('x-ratelimit-reset');
  if (remainingHeader === null) return { rateLimited: false, resetAt: null };
  const remaining = Number(remainingHeader);
  if (!Number.isFinite(remaining) || remaining >= 200) return { rateLimited: false, resetAt: null };
  const resetSeconds = resetHeader !== null ? Number(resetHeader) : NaN;
  const resetAt =
    Number.isFinite(resetSeconds) && resetSeconds > 0 ? resetSeconds * 1000 : now + 10 * 60 * 1000;
  return { rateLimited: true, resetAt };
}

function githubHeaders(
  authToken: string,
  extra: Record<string, string> = {},
): Record<string, string> {
  return {
    Authorization: `Bearer ${authToken}`,
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'osdi-server',
    ...extra,
  };
}

export async function getGithubAppCredentials(
  env: OSDIEnv,
): Promise<{ appId: string; privateKeyPem: string } | null> {
  const appId = await getSystemValue(env, 'github_app_id');
  const privateKeyPem = await getSystemValue(env, 'github_app_private_key');
  if (!appId || !privateKeyPem) return null;
  return { appId, privateKeyPem };
}

export async function createGithubAppJwtForEnv(env: OSDIEnv, now: number): Promise<string | null> {
  const creds = await getGithubAppCredentials(env);
  if (!creds) return null;
  return createGithubAppJwt(creds.appId, creds.privateKeyPem, now);
}

export interface GithubInstallationsSyncResult {
  status: 'ok' | 'not_modified' | 'skipped';
  etag: string | null;
  synced: number;
  rateLimited: boolean;
  resetAt: number | null;
}

export async function syncGithubInstallations(params: {
  env: OSDIEnv;
  config: OSDIConfig;
  jwt: string;
  etag?: string | null;
  budget: SubrequestBudget;
  now: number;
}): Promise<GithubInstallationsSyncResult> {
  const { env, config, jwt, etag, budget, now } = params;
  const list: Array<Record<string, any>> = [];
  let url: string | null = `${GITHUB_API}/app/installations?per_page=100`;
  let firstRequest = true;
  let responseEtag: string | null = etag ?? null;
  let rateLimited = false;
  let resetAt: number | null = null;

  while (url) {
    const headers = firstRequest
      ? githubHeaders(jwt, etag ? { 'If-None-Match': etag } : {})
      : githubHeaders(jwt);
    let response: Response;
    try {
      response = await budget.fetch(url, { method: 'GET', headers });
    } catch (error) {
      if (error instanceof BudgetExhaustedError) {
        return {
          status: 'skipped',
          etag: etag ?? null,
          synced: 0,
          rateLimited: false,
          resetAt: null,
        };
      }
      throw error;
    }
    const rate = inspectRateLimit(response, now);
    if (rate.rateLimited) {
      rateLimited = true;
      resetAt = rate.resetAt;
    }
    if (firstRequest && response.status === 304) {
      return {
        status: 'not_modified',
        etag: response.headers.get('etag') ?? etag ?? null,
        synced: 0,
        rateLimited: rate.rateLimited,
        resetAt: rate.resetAt,
      };
    }
    if (!response.ok) {
      throw new GithubHttpError(
        `GitHub installations request failed: HTTP ${response.status}`,
        response.status,
        rate.resetAt,
      );
    }
    if (firstRequest) {
      responseEtag = response.headers.get('etag') ?? etag ?? null;
    }
    const page = (await response.json()) as Array<Record<string, any>>;
    if (Array.isArray(page)) list.push(...page);
    const link = response.headers.get('link') ?? '';
    const nextMatch = /<([^>]+)>\s*;\s*rel="?next"?/i.exec(link);
    url = nextMatch ? nextMatch[1] : null;
    firstRequest = false;
  }

  const allowedOrgSet = new Set(config.orgs);
  const presentOrgs = new Set<string>();
  const statements: D1PreparedStatement[] = [];
  for (const installation of list) {
    if (installation?.account?.type !== 'Organization') continue;
    const org = String(installation.account.login ?? '').toLowerCase();
    if (!org || !allowedOrgSet.has(org)) continue;
    presentOrgs.add(org);
    statements.push(
      env.DB.prepare(
        `INSERT INTO github_installations
           (github_org, installation_id, account_id, suspended_at, installed_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(github_org) DO UPDATE SET
           installation_id = excluded.installation_id,
           account_id = excluded.account_id,
           suspended_at = excluded.suspended_at,
           installed_at = MIN(github_installations.installed_at, excluded.installed_at),
           updated_at = excluded.updated_at`,
      ).bind(
        org,
        Number(installation.id),
        Number(installation.account?.id ?? 0),
        toMsOrNull(installation.suspended_at),
        toMs(installation.created_at, now),
        now,
      ),
    );
  }
  // Only prune stale installations after every paginated page has been fetched.
  for (const org of config.orgs) {
    if (!presentOrgs.has(org)) {
      statements.push(
        env.DB.prepare('DELETE FROM github_installations WHERE github_org = ?').bind(org),
      );
    }
  }
  if (statements.length > 0) await env.DB.batch(statements);
  if (!env.GITHUB_APP_SLUG?.trim()) {
    try {
      const cachedSlug = await getSystemValue(env, 'github_app_slug');
      if (!cachedSlug && budget.canSpend(1)) {
        const response = await budget.fetch(`${GITHUB_API}/app`, {
          method: 'GET',
          headers: githubHeaders(jwt),
        });
        if (response.ok) {
          const body = (await response.json()) as { slug?: unknown };
          const slug = typeof body.slug === 'string' ? body.slug.trim() : '';
          if (slug) await setSystemValue(env, 'github_app_slug', slug, now);
        }
      }
    } catch {
      // Best-effort public metadata cache; installation sync must never fail on this lookup.
    }
  }
  return {
    status: 'ok',
    etag: responseEtag ?? etag ?? null,
    synced: presentOrgs.size,
    rateLimited,
    resetAt,
  };
}

export interface GithubReconcileResult {
  status: 'ok' | 'not_modified' | 'skipped' | 'rate_limited';
  etag: string | null;
  cursor: string | null;
  processed: number;
  rateLimited: boolean;
  resetAt: number | null;
}

export async function syncGithubReconcile(params: {
  env: OSDIEnv;
  config: OSDIConfig;
  jwt?: string | null;
  org: string;
  repoFullName: string;
  cursor?: string | null;
  etag?: string | null;
  budget: SubrequestBudget;
  now: number;
  tokenCache?: Map<string, string>;
}): Promise<GithubReconcileResult> {
  const { env, jwt, org, repoFullName, cursor, etag, budget, now, tokenCache } = params;
  const repo = repoFullName.toLowerCase();
  const orgKey = org.toLowerCase();
  const skipped = (): GithubReconcileResult => ({
    status: 'skipped',
    etag: etag ?? null,
    cursor: cursor ?? null,
    processed: 0,
    rateLimited: false,
    resetAt: null,
  });

  let cachedToken = tokenCache?.get(orgKey) ?? '';
  if (!cachedToken && env.OSDI_GET_GITHUB_TOKEN) {
    try {
      const provided = await env.OSDI_GET_GITHUB_TOKEN(orgKey);
      if (typeof provided === 'string' && provided.trim().length > 0) {
        cachedToken = provided.trim();
        tokenCache?.set(orgKey, cachedToken);
      }
    } catch {
      // Fall back to the standard GitHub App installation token path.
    }
  }

  if (!cachedToken && !budget.canSpend(2)) return skipped();
  if (cachedToken && !budget.canSpend(1)) return skipped();

  let accessToken = cachedToken;
  if (!cachedToken) {
    if (!jwt) return skipped();
    const installation = await env.DB.prepare(
      'SELECT installation_id FROM github_installations WHERE github_org = ? AND suspended_at IS NULL',
    )
      .bind(orgKey)
      .first<{ installation_id: number }>();
    if (!installation) return skipped();

    let tokenResponse: Response;
    try {
      tokenResponse = await budget.fetch(
        `${GITHUB_API}/app/installations/${installation.installation_id}/access_tokens`,
        { method: 'POST', headers: githubHeaders(jwt) },
      );
    } catch (error) {
      if (error instanceof BudgetExhaustedError) {
        return skipped();
      }
      throw error;
    }
    const rate = inspectRateLimit(tokenResponse, now);
    if (!tokenResponse.ok) {
      throw new GithubHttpError(
        `GitHub installation token request failed: HTTP ${tokenResponse.status}`,
        tokenResponse.status,
        rate.resetAt,
      );
    }
    const tokenBody = (await tokenResponse.json()) as { token?: string };
    if (!tokenBody.token) {
      throw new GithubHttpError('GitHub installation token response missing token', 502);
    }
    accessToken = tokenBody.token;
    tokenCache?.set(orgKey, accessToken);
    if (rate.rateLimited) {
      return {
        status: 'rate_limited',
        etag: etag ?? null,
        cursor: cursor ?? null,
        processed: 0,
        rateLimited: true,
        resetAt: rate.resetAt,
      };
    }
  }

  const budgetFetch = ((input: RequestInfo | URL, init?: RequestInit) =>
    budget.fetch(input, init)) as typeof fetch;

  const synced = await fetchGithubSyncBatch({
    org: orgKey,
    repoFullName: repo,
    since: cursor ?? null,
    token: accessToken,
    fetchImpl: budgetFetch,
    maxPages: 2,
    pageSize: 25,
    includeDiscussions: false,
    userAgent: 'osdi-server',
    now,
  });

  if (synced.threads.length > 0 || synced.comments.length > 0) {
    const batches = chunkIngestBatch({
      org: orgKey,
      threads: synced.threads,
      comments: synced.comments,
    });
    for (const batch of batches) {
      const applied = await applyIngestBatch(env, batch, {
        config: params.config,
        scopedOrgs: [orgKey],
        now,
      });
      if (applied.status !== 200) {
        throw new Error(`Reconcile ingest batch failed: HTTP ${applied.status}`);
      }
    }
  }

  if (synced.rateLimited) {
    return {
      status: 'rate_limited',
      etag: etag ?? null,
      cursor: cursor ?? null,
      processed: synced.threads.length,
      rateLimited: true,
      resetAt: synced.resetAt,
    };
  }

  if (synced.budgetExhausted) {
    return {
      status: 'skipped',
      etag: etag ?? null,
      cursor: cursor ?? null,
      processed: synced.threads.length,
      rateLimited: false,
      resetAt: null,
    };
  }

  return {
    status: 'ok',
    etag: etag ?? null,
    cursor: new Date(now).toISOString(),
    processed: synced.threads.length,
    rateLimited: false,
    resetAt: null,
  };
}
