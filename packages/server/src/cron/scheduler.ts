import { getConfig, type OSDIConfig, type OSDIEnv } from '../config';
import { syncOrgConfigFromGithub } from '../lib/org-sync';
import { getSystemValue } from '../lib/secrets';
import { BudgetExhaustedError, d1Changes, defaultFetch, SubrequestBudget } from './budget';
import { type DiscordSourceRow, syncDiscordGuildActive, syncDiscordGuildMeta } from './discord';
import {
  createGithubAppJwtForEnv,
  GithubHttpError,
  syncGithubInstallations,
  syncGithubReconcile,
} from './github';

export interface TaskRow {
  task_key: string;
  priority: number;
  github_org: string;
  cursor: string | null;
  etag: string | null;
  status: string;
  lease_until: number;
  next_run_at: number;
  last_run_at: number | null;
  error_count: number;
  last_error: string | null;
}

export interface ScheduledSummary {
  ok: boolean;
  now: number;
  budgetUsed: number;
  budgetLimit: number;
  tasksRun: number;
  errors: Record<string, string>;
}

const LEASE_MS = 2 * 60 * 1000;

async function ensureTask(
  db: D1Database,
  taskKey: string,
  priority: number,
  githubOrg: string,
): Promise<void> {
  await db
    .prepare(
      `INSERT OR IGNORE INTO sync_tasks
         (task_key, priority, github_org, status, lease_until, next_run_at, error_count)
       VALUES (?, ?, ?, 'idle', 0, 0, 0)`,
    )
    .bind(taskKey, priority, githubOrg.toLowerCase())
    .run();
}

async function acquireTask(db: D1Database, taskKey: string, now: number): Promise<TaskRow | null> {
  const row = await db
    .prepare('SELECT * FROM sync_tasks WHERE task_key = ?')
    .bind(taskKey)
    .first<TaskRow>();
  if (!row) return null;
  if (Number(row.next_run_at) > now) return null;
  if (Number(row.lease_until) > now) return null;
  const result = await db
    .prepare(
      `UPDATE sync_tasks
       SET status = 'running', lease_until = ?
       WHERE task_key = ? AND lease_until <= ? AND next_run_at <= ?`,
    )
    .bind(now + LEASE_MS, taskKey, now, now)
    .run();
  if (d1Changes(result) === 0) return null;
  return { ...row, status: 'running', lease_until: now + LEASE_MS };
}

async function finishSuccess(
  db: D1Database,
  taskKey: string,
  now: number,
  nextRunAt: number,
  opts: { cursor?: string | null; etag?: string | null } = {},
): Promise<void> {
  await db
    .prepare(
      `UPDATE sync_tasks
       SET status = 'idle',
           lease_until = 0,
           last_run_at = ?,
           next_run_at = ?,
           error_count = 0,
           last_error = NULL,
           cursor = COALESCE(?, cursor),
           etag = COALESCE(?, etag)
       WHERE task_key = ?`,
    )
    .bind(now, nextRunAt, opts.cursor ?? null, opts.etag ?? null, taskKey)
    .run();
}

async function finishError(
  db: D1Database,
  row: TaskRow,
  now: number,
  message: string,
): Promise<void> {
  const errorCount = Number(row.error_count ?? 0) + 1;
  const backoffMinutes = Math.min(2 ** errorCount, 60);
  await db
    .prepare(
      `UPDATE sync_tasks
       SET status = 'error',
           lease_until = 0,
           last_run_at = ?,
           next_run_at = ?,
           error_count = ?,
           last_error = ?
       WHERE task_key = ?`,
    )
    .bind(now, now + backoffMinutes * 60_000, errorCount, message.slice(0, 1000), row.task_key)
    .run();
}

function normalizePauseUntil(resetAt: number | null, now: number): number {
  if (resetAt && resetAt > now) return resetAt;
  return now + 10 * 60 * 1000;
}

async function pauseP2DueTasks(db: D1Database, now: number, pauseUntil: number): Promise<void> {
  await db
    .prepare(
      `UPDATE sync_tasks
       SET status = 'idle', lease_until = 0, next_run_at = ?
       WHERE priority = 2 AND lease_until <= ? AND next_run_at < ?`,
    )
    .bind(pauseUntil, now, pauseUntil)
    .run();
}

export async function runScheduled(
  env: OSDIEnv,
  options: { now?: number; fetchImpl?: typeof fetch; budgetLimit?: number } = {},
): Promise<ScheduledSummary> {
  const now = options.now ?? Date.now();
  const fetchImpl = options.fetchImpl ?? env.OSDI_FETCH ?? defaultFetch;
  const budget = new SubrequestBudget(options.budgetLimit ?? 35, fetchImpl);
  const config = getConfig(env);
  const errors: Record<string, string> = {};
  let tasksRun = 0;

  await runP1Discord(env, budget, now, () => tasksRun++, errors);
  await runP2Github(env, config, budget, now, () => tasksRun++, errors);
  await runP3Maintenance(env, config, now, () => tasksRun++, errors);

  return {
    ok: true,
    now,
    budgetUsed: budget.used,
    budgetLimit: budget.limit,
    tasksRun,
    errors,
  };
}

async function runP1Discord(
  env: OSDIEnv,
  budget: SubrequestBudget,
  now: number,
  markRun: () => void,
  errors: Record<string, string>,
): Promise<void> {
  const token = await getSystemValue(env, 'discord_bot_token');
  if (!token) return;
  const sourceRows = await env.DB.prepare(
    `SELECT provider, space_id, channel_id, github_org, name, kind, group_key, runtime_meta_json, updated_at
     FROM ingest_sources WHERE provider = 'discord' ORDER BY github_org, space_id, channel_id`,
  ).all<DiscordSourceRow>();
  const sources = sourceRows.results ?? [];
  if (sources.length === 0) return;

  const groups = new Map<string, DiscordSourceRow[]>();
  for (const source of sources) {
    const list = groups.get(source.space_id) ?? [];
    list.push(source);
    groups.set(source.space_id, list);
  }

  for (const [spaceId, groupSources] of groups) {
    const activeKey = `discord:active:${spaceId}`;
    const metaKey = `discord:meta:${spaceId}`;
    const ownerOrg = groupSources[0].github_org.toLowerCase();
    await ensureTask(env.DB, activeKey, 1, ownerOrg);
    await ensureTask(env.DB, metaKey, 1, ownerOrg);

    const activeRow = await acquireTask(env.DB, activeKey, now);
    if (activeRow) {
      markRun();
      if (budget.remaining() < 1) {
        await finishSuccess(env.DB, activeKey, now, now + 60_000);
      } else {
        try {
          await syncDiscordGuildActive({ env, token, spaceId, sources: groupSources, budget, now });
          await finishSuccess(env.DB, activeKey, now, now + 3 * 60_000);
        } catch (error) {
          if (error instanceof BudgetExhaustedError) {
            await finishSuccess(env.DB, activeKey, now, now + 60_000);
          } else {
            const message = (error as Error).message;
            errors[activeKey] = message;
            await finishError(env.DB, activeRow, now, message);
          }
        }
      }
    }

    const metaRow = await acquireTask(env.DB, metaKey, now);
    if (metaRow) {
      markRun();
      if (budget.remaining() < 2) {
        await finishSuccess(env.DB, metaKey, now, now + 60_000);
      } else {
        try {
          await syncDiscordGuildMeta({ env, token, spaceId, sources: groupSources, budget, now });
          await finishSuccess(env.DB, metaKey, now, now + 60 * 60_000);
        } catch (error) {
          if (error instanceof BudgetExhaustedError) {
            await finishSuccess(env.DB, metaKey, now, now + 60_000);
          } else {
            const message = (error as Error).message;
            errors[metaKey] = message;
            await finishError(env.DB, metaRow, now, message);
          }
        }
      }
    }
  }
}

async function runP2Github(
  env: OSDIEnv,
  config: OSDIConfig,
  budget: SubrequestBudget,
  now: number,
  markRun: () => void,
  errors: Record<string, string>,
): Promise<void> {
  await ensureTask(env.DB, 'gh:installations', 2, '');

  // Ensure lightweight reconcile tasks exist for the most recently active repos.
  const recentRows = await env.DB.prepare(
    `SELECT repo_full_name, MAX(updated_at) AS last_updated
     FROM threads
     WHERE repo_full_name IS NOT NULL AND repo_full_name != ''
     GROUP BY repo_full_name
     ORDER BY last_updated DESC
     LIMIT 5`,
  ).all<{ repo_full_name: string; last_updated: number }>();
  for (const row of recentRows.results ?? []) {
    const repo = row.repo_full_name.toLowerCase();
    const org = repo.split('/')[0] ?? '';
    if (!config.orgs.includes(org)) continue;
    await ensureTask(env.DB, `gh:reconcile:${repo}`, 2, org);
  }

  for (const org of config.orgs) {
    await ensureTask(env.DB, `github:config:${org}`, 2, org);
  }

  const jwt = await createGithubAppJwtForEnv(env, now);
  const installationTokenCache = new Map<string, string>();
  let p2PausedUntil: number | null = null;

  if (jwt) {
    const installationsRow = await acquireTask(env.DB, 'gh:installations', now);
    if (installationsRow) {
      markRun();
      if (budget.remaining() < 1) {
        await finishSuccess(env.DB, 'gh:installations', now, now + 60_000);
      } else {
        try {
          const result = await syncGithubInstallations({
            env,
            config,
            jwt,
            etag: installationsRow.etag,
            budget,
            now,
          });
          if (result.rateLimited) {
            p2PausedUntil = normalizePauseUntil(result.resetAt, now);
            await pauseP2DueTasks(env.DB, now, p2PausedUntil);
          }
          const nextRunAt =
            result.rateLimited && result.resetAt
              ? normalizePauseUntil(result.resetAt, now)
              : now + 60 * 60_000;
          await finishSuccess(env.DB, 'gh:installations', now, nextRunAt, {
            etag: result.etag,
          });
        } catch (error) {
          if (
            error instanceof GithubHttpError &&
            (error.status === 403 || error.status === 429 || error.resetAt)
          ) {
            p2PausedUntil = normalizePauseUntil(error.resetAt, now);
            await pauseP2DueTasks(env.DB, now, p2PausedUntil);
            await finishSuccess(env.DB, 'gh:installations', now, p2PausedUntil);
          } else {
            const message = (error as Error).message;
            errors['gh:installations'] = message;
            await finishError(env.DB, installationsRow, now, message);
          }
        }
      }
    }
  }

  if (p2PausedUntil && p2PausedUntil > now) return;

  if (jwt || env.OSDI_GET_GITHUB_TOKEN) {
    const reconcileRows = await env.DB.prepare(
      `SELECT * FROM sync_tasks
       WHERE priority = 2 AND task_key LIKE 'gh:reconcile:%'
         AND next_run_at <= ? AND lease_until <= ?
       ORDER BY next_run_at ASC`,
    )
      .bind(now, now)
      .all<TaskRow>();
    const reconcileBudgetFloor = env.OSDI_GET_GITHUB_TOKEN ? 1 : 3;
    for (const candidate of reconcileRows.results ?? []) {
      if (!budget.canSpend(reconcileBudgetFloor)) break;
      const row = await acquireTask(env.DB, candidate.task_key, now);
      if (!row) continue;
      markRun();
      const repo = row.task_key.slice('gh:reconcile:'.length);
      const org = (row.github_org || repo.split('/')[0] || '').toLowerCase();
      if (!config.orgs.includes(org)) {
        await finishSuccess(env.DB, row.task_key, now, now + 60 * 60_000);
        continue;
      }
      try {
        const result = await syncGithubReconcile({
          env,
          config,
          jwt,
          org,
          repoFullName: repo,
          cursor: row.cursor,
          etag: row.etag,
          budget,
          now,
          tokenCache: installationTokenCache,
        });
        if (result.rateLimited) {
          const pauseUntil = normalizePauseUntil(result.resetAt, now);
          await pauseP2DueTasks(env.DB, now, pauseUntil);
          await finishSuccess(env.DB, row.task_key, now, pauseUntil, {
            cursor: row.cursor,
            etag: result.etag,
          });
          break;
        }
        const nextRunAt = result.status === 'skipped' ? now + 60_000 : now + 60 * 60_000;
        await finishSuccess(env.DB, row.task_key, now, nextRunAt, {
          cursor: result.cursor ?? row.cursor,
          etag: result.etag ?? row.etag,
        });
      } catch (error) {
        if (error instanceof BudgetExhaustedError) {
          await finishSuccess(env.DB, row.task_key, now, now + 60_000, {
            cursor: row.cursor,
            etag: row.etag,
          });
          break;
        }
        if (
          error instanceof GithubHttpError &&
          (error.status === 403 || error.status === 429 || error.resetAt)
        ) {
          const pauseUntil = normalizePauseUntil(error.resetAt, now);
          await pauseP2DueTasks(env.DB, now, pauseUntil);
          await finishSuccess(env.DB, row.task_key, now, pauseUntil, {
            cursor: row.cursor,
            etag: row.etag,
          });
          break;
        }
        const message = (error as Error).message;
        errors[row.task_key] = message;
        await finishError(env.DB, row, now, message);
      }
    }

    if (p2PausedUntil && p2PausedUntil > now) return;
  }

  // Fallback .osdi configuration sync: converges first-time installs and any
  // missed webhook deliveries every ~15 minutes.
  const configRows = await env.DB.prepare(
    `SELECT * FROM sync_tasks
     WHERE priority = 2 AND task_key LIKE 'github:config:%'
       AND next_run_at <= ? AND lease_until <= ?
     ORDER BY next_run_at ASC, task_key ASC`,
  )
    .bind(now, now)
    .all<TaskRow>();
  const budgetFetch = ((input: RequestInfo | URL, init?: RequestInit) =>
    budget.fetch(input, init)) as typeof fetch;
  for (const candidate of configRows.results ?? []) {
    if (!budget.canSpend(1)) break;
    const row = await acquireTask(env.DB, candidate.task_key, now);
    if (!row) continue;
    markRun();
    const taskKey = row.task_key;
    const org = taskKey.slice('github:config:'.length).toLowerCase();
    if (!config.orgs.includes(org)) {
      await finishSuccess(env.DB, taskKey, now, now + 60 * 60_000, {
        cursor: row.cursor,
        etag: row.etag,
      });
      continue;
    }
    try {
      if (!budget.canSpend(1)) {
        await finishSuccess(env.DB, taskKey, now, now + 60_000, {
          cursor: row.cursor,
          etag: row.etag,
        });
        continue;
      }
      let cachedToken = installationTokenCache.get(org);
      if (!cachedToken && env.OSDI_GET_GITHUB_TOKEN) {
        try {
          const provided = await env.OSDI_GET_GITHUB_TOKEN(org);
          if (typeof provided === 'string' && provided.trim().length > 0) {
            cachedToken = provided.trim();
            installationTokenCache.set(org, cachedToken);
          }
        } catch {
          // Fall back to unauthenticated public reads when the token hook fails.
        }
      }
      const headers: Record<string, string> = {
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': 'osdi-worker',
      };
      if (cachedToken) headers.Authorization = `Bearer ${cachedToken}`;
      if (row.etag) headers['If-None-Match'] = row.etag;
      const response = await budget.fetch(
        `https://api.github.com/repos/${encodeURIComponent(org)}/.osdi/commits/main`,
        { method: 'GET', headers },
      );
      if (response.status === 304) {
        await finishSuccess(env.DB, taskKey, now, now + 15 * 60_000, {
          cursor: row.cursor,
          etag: response.headers.get('etag') ?? row.etag,
        });
        continue;
      }
      if (!response.ok) {
        throw new Error(`GitHub ${org}/.osdi commits request failed: HTTP ${response.status}`);
      }
      const body = (await response.json()) as { sha?: string };
      const sha = typeof body.sha === 'string' ? body.sha : '';
      if (!/^[0-9a-fA-F]{40}$/.test(sha) || /^0{40}$/.test(sha)) {
        throw new Error(`GitHub ${org}/.osdi commits response missing valid sha`);
      }
      const responseEtag = response.headers.get('etag') ?? row.etag ?? null;
      const currentConfig = await env.DB.prepare(
        'SELECT commit_sha FROM org_configs WHERE github_org = ?',
      )
        .bind(org)
        .first<{ commit_sha: string }>();
      if (currentConfig && currentConfig.commit_sha === sha) {
        await finishSuccess(env.DB, taskKey, now, now + 15 * 60_000, {
          cursor: sha,
          etag: responseEtag,
        });
        continue;
      }
      if (!budget.canSpend(1)) {
        await finishSuccess(env.DB, taskKey, now, now + 60_000, {
          cursor: row.cursor,
          etag: row.etag,
        });
        continue;
      }
      const result = await syncOrgConfigFromGithub(env, org, sha, {
        fetchImpl: budgetFetch,
        now,
        jwt,
        tokenCache: installationTokenCache,
        actor: 'github-cron',
      });
      if (result.ok) {
        await finishSuccess(env.DB, taskKey, now, now + 15 * 60_000, {
          cursor: sha,
          etag: responseEtag,
        });
      } else {
        // syncOrgConfigFromGithub already recorded the error status + last_error.
        errors[taskKey] = result.error ?? 'config sync failed';
      }
    } catch (error) {
      if (error instanceof BudgetExhaustedError) {
        await finishSuccess(env.DB, taskKey, now, now + 60_000, {
          cursor: row.cursor,
          etag: row.etag,
        });
        continue;
      }
      const message = (error as Error).message;
      errors[taskKey] = message;
      await finishError(env.DB, row, now, message);
    }
  }
}

async function runP3Maintenance(
  env: OSDIEnv,
  config: OSDIConfig,
  now: number,
  markRun: () => void,
  errors: Record<string, string>,
): Promise<void> {
  const taskKey = 'osdi:prune-events';
  await ensureTask(env.DB, taskKey, 3, '');
  const row = await acquireTask(env.DB, taskKey, now);
  if (!row) return;
  markRun();
  try {
    if (config.events.mode === 'all') {
      const cutoff = now - config.events.retention_days * 86_400_000;
      await env.DB.prepare('DELETE FROM events WHERE occurred_at < ?').bind(cutoff).run();
    }
    await finishSuccess(env.DB, taskKey, now, now + 24 * 60 * 60_000);
  } catch (error) {
    const message = (error as Error).message;
    errors[taskKey] = message;
    await finishError(env.DB, row, now, message);
  }
}
