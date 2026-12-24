import type { OSDIConfig, OSDIEnv } from '../config';
import { createGithubAppJwt } from '../lib/crypto';
import { buildLinkStatements, buildPrDetailsUpsert, buildThreadUpsert } from '../lib/ingest';
import { extractThreadLinks } from '../lib/links';
import {
  addAvatarHint,
  createTouched,
  recomputeTouched,
  touchPrDetails,
  touchThread,
} from '../lib/recompute';
import { getSystemValue, setSystemValue } from '../lib/secrets';
import { isBotUser, sanitizeLabels, toMs, toMsOrNull } from '../lib/util';
import { BudgetExhaustedError, type SubrequestBudget } from './budget';

const GITHUB_API = 'https://api.github.com';

interface GithubRateInfo {
  rateLimited: boolean;
  resetAt: number | null;
}

export class GithubHttpError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly resetAt: number | null = null,
  ) {
    super(message);
  }
}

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
  jwt: string;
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
  const installation = await env.DB.prepare(
    'SELECT installation_id FROM github_installations WHERE github_org = ? AND suspended_at IS NULL',
  )
    .bind(org.toLowerCase())
    .first<{ installation_id: number }>();
  if (!installation) {
    return {
      status: 'skipped',
      etag: etag ?? null,
      cursor: cursor ?? null,
      processed: 0,
      rateLimited: false,
      resetAt: null,
    };
  }

  const orgKey = org.toLowerCase();
  const cachedToken = tokenCache?.get(orgKey);
  if (!cachedToken && !budget.canSpend(2)) {
    return {
      status: 'skipped',
      etag: etag ?? null,
      cursor: cursor ?? null,
      processed: 0,
      rateLimited: false,
      resetAt: null,
    };
  }
  if (cachedToken && !budget.canSpend(1)) {
    return {
      status: 'skipped',
      etag: etag ?? null,
      cursor: cursor ?? null,
      processed: 0,
      rateLimited: false,
      resetAt: null,
    };
  }

  let accessToken = cachedToken ?? '';
  let tokenRate: { rateLimited: boolean; resetAt: number | null } = {
    rateLimited: false,
    resetAt: null,
  };
  if (!cachedToken) {
    let tokenResponse: Response;
    try {
      tokenResponse = await budget.fetch(
        `${GITHUB_API}/app/installations/${installation.installation_id}/access_tokens`,
        { method: 'POST', headers: githubHeaders(jwt) },
      );
    } catch (error) {
      if (error instanceof BudgetExhaustedError) {
        return {
          status: 'skipped',
          etag: etag ?? null,
          cursor: cursor ?? null,
          processed: 0,
          rateLimited: false,
          resetAt: null,
        };
      }
      throw error;
    }
    tokenRate = inspectRateLimit(tokenResponse, now);
    if (!tokenResponse.ok) {
      throw new GithubHttpError(
        `GitHub installation token request failed: HTTP ${tokenResponse.status}`,
        tokenResponse.status,
        tokenRate.resetAt,
      );
    }
    const tokenBody = (await tokenResponse.json()) as { token?: string };
    if (!tokenBody.token) {
      throw new GithubHttpError('GitHub installation token response missing token', 502);
    }
    accessToken = tokenBody.token;
    tokenCache?.set(orgKey, accessToken);
    if (tokenRate.rateLimited) {
      return {
        status: 'rate_limited',
        etag: etag ?? null,
        cursor: cursor ?? null,
        processed: 0,
        rateLimited: true,
        resetAt: tokenRate.resetAt,
      };
    }
  }

  const query = new URLSearchParams({
    state: 'all',
    sort: 'updated',
    direction: 'desc',
    per_page: '30',
  });
  if (cursor) query.set('since', cursor);
  let response: Response;
  try {
    response = await budget.fetch(`${GITHUB_API}/repos/${repo}/issues?${query.toString()}`, {
      method: 'GET',
      headers: githubHeaders(accessToken, etag ? { 'If-None-Match': etag } : {}),
    });
  } catch (error) {
    if (error instanceof BudgetExhaustedError) {
      return {
        status: 'skipped',
        etag: etag ?? null,
        cursor: cursor ?? null,
        processed: 0,
        rateLimited: false,
        resetAt: null,
      };
    }
    throw error;
  }
  const rate = inspectRateLimit(response, now);
  if (response.status === 304) {
    return {
      status: 'not_modified',
      etag: response.headers.get('etag') ?? etag ?? null,
      cursor: cursor ?? null,
      processed: 0,
      rateLimited: rate.rateLimited,
      resetAt: rate.resetAt,
    };
  }
  if (!response.ok) {
    throw new GithubHttpError(
      `GitHub issues sync failed for ${repo}: HTTP ${response.status}`,
      response.status,
      rate.resetAt,
    );
  }

  const items = (await response.json()) as Array<Record<string, any>>;
  const list = Array.isArray(items) ? items : [];
  const touched = createTouched();
  const statements: D1PreparedStatement[] = [];
  let processed = 0;
  let rateLimited = rate.rateLimited;
  let resetAt = rate.resetAt;
  let budgetExhausted = false;

  for (const issue of list) {
    if (issue?.repository?.private === true) continue;
    if (isBotUser(issue.user)) continue;
    const number = Number(issue.number);
    if (!Number.isFinite(number)) continue;
    const kind = issue.pull_request ? 'pr' : 'issue';
    const uri = `gh:${repo}#${number}`;
    const user = issue.user;
    const login = typeof user?.login === 'string' ? user.login.toLowerCase() : 'ghost';
    const authorHandle = typeof user?.login === 'string' ? user.login : 'ghost';
    if (user?.avatar_url) addAvatarHint(touched, org, login, user.avatar_url);
    const isBot = isBotUser(user);
    const createdAt = toMs(issue.created_at, now);
    const updatedAt = toMs(issue.updated_at, createdAt);
    const closedAt = toMsOrNull(issue.closed_at);
    const labels = sanitizeLabels(issue.labels);
    let state: string = issue.state === 'closed' ? 'closed' : 'open';
    let merged = false;
    let mergedAt: number | null = null;
    let mergedBy: string | null = null;
    let isDraft = false;
    let additions = 0;
    let deletions = 0;
    let changedFiles = 0;
    let headRef: string | null = null;
    let baseRef: string | null = null;
    let hasDetail = false;

    if (kind === 'pr') {
      // Lightweight detail fetch fills additions/deletions/changed_files and merge metadata.
      if (budget.canSpend(1)) {
        try {
          const detailResponse = await budget.fetch(`${GITHUB_API}/repos/${repo}/pulls/${number}`, {
            method: 'GET',
            headers: githubHeaders(accessToken),
          });
          const detailRate = inspectRateLimit(detailResponse, now);
          if (detailRate.rateLimited) {
            rateLimited = true;
            resetAt = detailRate.resetAt;
          }
          if (detailResponse.ok) {
            const pr = (await detailResponse.json()) as Record<string, any>;
            hasDetail = true;
            isDraft = pr.draft === true;
            merged = pr.merged === true || Boolean(pr.merged_at);
            mergedAt = toMsOrNull(pr.merged_at);
            mergedBy = pr.merged_by?.login ? String(pr.merged_by.login).toLowerCase() : null;
            additions = Number(pr.additions ?? 0);
            deletions = Number(pr.deletions ?? 0);
            changedFiles = Number(pr.changed_files ?? 0);
            headRef = typeof pr.head?.ref === 'string' ? pr.head.ref : null;
            baseRef = typeof pr.base?.ref === 'string' ? pr.base.ref : null;
          }
        } catch (error) {
          if (error instanceof BudgetExhaustedError) {
            budgetExhausted = true;
          }
          // Best-effort detail enrichment; keep the issue-list facts on failure.
        }
      } else {
        budgetExhausted = true;
      }
      if (merged) state = 'merged';
    }

    statements.push(
      await buildThreadUpsert(env.DB, {
        uri,
        kind,
        githubOrg: org,
        repoFullName: repo,
        externalId: `${repo}#${number}`,
        number,
        title: String(issue.title ?? ''),
        body: String(issue.body ?? ''),
        state,
        authorHandle,
        authorGithubLogin: login,
        isBot,
        labels,
        url:
          typeof issue.html_url === 'string'
            ? issue.html_url
            : `https://github.com/${repo}/${kind === 'pr' ? 'pull' : 'issues'}/${number}`,
        meta: kind === 'pr' ? { draft: isDraft } : null,
        createdAt,
        updatedAt,
        closedAt: mergedAt ?? closedAt,
      }),
    );
    touchThread(touched, {
      uri,
      githubOrg: org,
      repoFullName: repo,
      authorGithubLogin: login,
      createdAt,
      updatedAt,
      closedAt: mergedAt ?? closedAt,
    });
    if (kind === 'pr') {
      statements.push(
        buildPrDetailsUpsert(env.DB, {
          threadUri: uri,
          githubOrg: org,
          repoFullName: repo,
          authorLogin: login,
          isDraft,
          merged,
          mergedAt,
          mergedBy,
          additions,
          deletions,
          changedFiles,
          headRef,
          baseRef,
          partial: !hasDetail,
        }),
      );
      if (hasDetail) {
        touchPrDetails(touched, {
          threadUri: uri,
          githubOrg: org,
          repoFullName: repo,
          authorLogin: login,
          merged,
          mergedAt,
        });
      }
    }
    const links = extractThreadLinks(
      uri,
      repo,
      `${String(issue.title ?? '')}\n${String(issue.body ?? '')}`,
      now,
    );
    if (links.length > 0) statements.push(...buildLinkStatements(env.DB, links));
    processed++;
  }

  if (statements.length > 0) await env.DB.batch(statements);
  if (touched.threads.size > 0 || touched.contributors.size > 0 || touched.rollups.size > 0) {
    await recomputeTouched(env.DB, touched, now);
  }

  if (rateLimited) {
    return {
      status: 'rate_limited',
      etag: response.headers.get('etag') ?? etag ?? null,
      cursor: cursor ?? null,
      processed,
      rateLimited: true,
      resetAt,
    };
  }

  if (budgetExhausted) {
    return {
      status: 'skipped',
      etag: etag ?? null,
      cursor: cursor ?? null,
      processed,
      rateLimited: false,
      resetAt: null,
    };
  }

  return {
    status: 'ok',
    etag: response.headers.get('etag') ?? etag ?? null,
    cursor: new Date(now).toISOString(),
    processed,
    rateLimited: false,
    resetAt: null,
  };
}
