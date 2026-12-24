import { getConfig, isAllowedOrg, type OSDIEnv } from '../config';
import { defaultFetch } from '../cron/budget';
import { createGithubAppJwt } from './crypto';
import { createEventSink } from './events';
import { getSystemValue } from './secrets';
import { fetchDotOsdiYamlFiles } from './tar-gz';
import { type CompiledOrgConfig, compileYamlConfig } from './yaml-config';

const GITHUB_API = 'https://api.github.com';
const CONFIG_SYNC_INTERVAL_MS = 15 * 60 * 1000;

interface ExistingSourceRow {
  provider: string;
  space_id: string;
  channel_id: string;
  github_org: string;
}

export interface ApplyOrgConfigOptions {
  now?: number;
  actor?: string;
}

export interface ApplyOrgConfigResult {
  ok: true;
  github_org: string;
  commit_sha: string;
  sources: number;
  members: number;
  pushed_at: number;
}

export class OrgConfigConflictError extends Error {
  constructor(
    readonly conflict: {
      provider: string;
      space_id: string;
      channel_id: string;
      current_owner: string;
      requested_owner: string;
    },
  ) {
    super(
      `ingest source conflict: ${conflict.provider} ${conflict.space_id}/${conflict.channel_id} is owned by ${conflict.current_owner}`,
    );
    this.name = 'OrgConfigConflictError';
  }
}

function configTaskKey(org: string): string {
  return `github:config:${org.toLowerCase()}`;
}

/**
 * Persist a compiled org configuration into D1. Shared by real-time webhook
 * sync, fallback cron sync, and local development seeding.
 */
export async function applyOrgConfig(
  env: OSDIEnv,
  config: CompiledOrgConfig,
  opts: ApplyOrgConfigOptions = {},
): Promise<ApplyOrgConfigResult> {
  const targetOrg = config.github_org.trim().toLowerCase();
  if (!targetOrg) throw new Error('config.github_org must not be empty');
  const now = opts.now ?? Date.now();
  const configData = getConfig(env);

  const sources = (config.sources ?? []).map((source) => ({
    ...source,
    provider: source.provider.trim().toLowerCase(),
    space_id: source.space_id.trim(),
    channel_id: source.channel_id.trim(),
    group_key: source.group_key,
  }));
  if (sources.some((source) => source.space_id.length === 0 || source.channel_id.length === 0)) {
    throw new Error('sources space_id and channel_id must not be blank');
  }

  const normalizedConfig: CompiledOrgConfig = {
    ...config,
    github_org: targetOrg,
    sources,
  };
  const membersJson = JSON.stringify(
    (normalizedConfig.members ?? []).map((member) => ({
      key: member.key,
      name: member.name ?? null,
      github_login: member.github_login,
      identities: member.identities ?? {},
      org_role: member.org_role ?? 'member',
      bio: member.bio ?? null,
      github_org: targetOrg,
    })),
  );

  const existingRows = await env.DB.prepare(
    'SELECT provider, space_id, channel_id, github_org FROM ingest_sources',
  ).all<ExistingSourceRow>();
  const existing = existingRows.results ?? [];
  const existingMap = new Map<string, ExistingSourceRow>(
    existing.map((row) => [`${row.provider}\u0000${row.space_id}\u0000${row.channel_id}`, row]),
  );
  for (const source of sources) {
    const key = `${source.provider}\u0000${source.space_id}\u0000${source.channel_id}`;
    const owner = existingMap.get(key);
    if (owner && owner.github_org.toLowerCase() !== targetOrg) {
      throw new OrgConfigConflictError({
        provider: source.provider,
        space_id: source.space_id,
        channel_id: source.channel_id,
        current_owner: owner.github_org,
        requested_owner: targetOrg,
      });
    }
  }

  const statements: D1PreparedStatement[] = [
    env.DB.prepare(
      `INSERT INTO org_configs (github_org, commit_sha, ir_json, members_json, pushed_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(github_org) DO UPDATE SET
         commit_sha = excluded.commit_sha,
         ir_json = excluded.ir_json,
         members_json = excluded.members_json,
         pushed_at = excluded.pushed_at`,
    ).bind(targetOrg, config.commit_sha, JSON.stringify(normalizedConfig), membersJson, now),
  ];

  const nextKeys = new Set<string>();
  const nextDiscordSpaces = new Set<string>();
  for (const source of sources) {
    const key = `${source.provider}\u0000${source.space_id}\u0000${source.channel_id}`;
    nextKeys.add(key);
    if (source.provider === 'discord') nextDiscordSpaces.add(source.space_id);
    statements.push(
      env.DB.prepare(
        `INSERT INTO ingest_sources
           (provider, space_id, channel_id, github_org, name, kind, group_key, runtime_meta_json, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, '{}', ?)
         ON CONFLICT(provider, space_id, channel_id) DO UPDATE SET
           name = excluded.name,
           kind = excluded.kind,
           group_key = excluded.group_key,
           updated_at = excluded.updated_at
         WHERE ingest_sources.github_org = excluded.github_org`,
      ).bind(
        source.provider,
        source.space_id,
        source.channel_id,
        targetOrg,
        source.name || source.channel_id,
        source.kind,
        source.group_key || null,
        now,
      ),
    );
  }

  // Keep Discord sync tasks aligned with the declared external sources.
  for (const spaceId of nextDiscordSpaces) {
    for (const taskKey of [`discord:active:${spaceId}`, `discord:meta:${spaceId}`]) {
      statements.push(
        env.DB.prepare(
          `INSERT OR IGNORE INTO sync_tasks
             (task_key, priority, github_org, status, lease_until, next_run_at, error_count)
           VALUES (?, 1, ?, 'idle', 0, 0, 0)`,
        ).bind(taskKey, targetOrg),
      );
    }
  }

  const removedDiscordSpaces = new Set<string>();
  for (const row of existing) {
    if (row.github_org.toLowerCase() !== targetOrg) continue;
    const key = `${row.provider}\u0000${row.space_id}\u0000${row.channel_id}`;
    if (!nextKeys.has(key)) {
      statements.push(
        env.DB.prepare(
          'DELETE FROM ingest_sources WHERE provider = ? AND space_id = ? AND channel_id = ? AND github_org = ?',
        ).bind(row.provider, row.space_id, row.channel_id, targetOrg),
      );
      if (row.provider === 'discord' && !nextDiscordSpaces.has(row.space_id)) {
        removedDiscordSpaces.add(row.space_id);
      }
    }
  }
  for (const spaceId of removedDiscordSpaces) {
    const usedElsewhere = existing.some(
      (row) =>
        row.provider === 'discord' &&
        row.space_id === spaceId &&
        row.github_org.toLowerCase() !== targetOrg,
    );
    if (usedElsewhere) continue;
    statements.push(
      env.DB.prepare(
        `DELETE FROM sync_tasks
         WHERE task_key IN (?, ?) AND github_org = ?`,
      ).bind(`discord:active:${spaceId}`, `discord:meta:${spaceId}`, targetOrg),
    );
  }

  // Mark the fallback config sync task healthy and advance its cursor.
  const taskKey = configTaskKey(targetOrg);
  statements.push(
    env.DB.prepare(
      `INSERT INTO sync_tasks
         (task_key, priority, github_org, cursor, status, lease_until, next_run_at, last_run_at, error_count, last_error)
       VALUES (?, 2, ?, ?, 'idle', 0, ?, ?, 0, NULL)
       ON CONFLICT(task_key) DO UPDATE SET
         cursor = excluded.cursor,
         status = 'idle',
         lease_until = 0,
         last_run_at = excluded.last_run_at,
         next_run_at = excluded.next_run_at,
         error_count = 0,
         last_error = NULL`,
    ).bind(taskKey, targetOrg, config.commit_sha, now + CONFIG_SYNC_INTERVAL_MS, now),
  );

  await env.DB.batch(statements);

  const eventSink = createEventSink(env.DB, configData.events.mode);
  await eventSink.emit({
    id: `${targetOrg}:${config.commit_sha}:config.synced`,
    source: 'osdi',
    githubOrg: targetOrg,
    eventType: 'config.synced',
    repoFullName: `${targetOrg}/.osdi`,
    actor: opts.actor ?? 'github-sync',
    targetUri: `${targetOrg}/.osdi@${config.commit_sha}`,
    summary: `Configuration synced for ${targetOrg} at ${config.commit_sha.slice(0, 7)}`,
    payload: {
      commit_sha: config.commit_sha,
      schema_version: config.schema_version,
      sources: sources.length,
      members: (config.members ?? []).length,
    },
    occurredAt: now,
  });

  return {
    ok: true,
    github_org: targetOrg,
    commit_sha: config.commit_sha,
    sources: sources.length,
    members: (config.members ?? []).length,
    pushed_at: now,
  };
}

async function recordConfigSyncError(
  env: OSDIEnv,
  org: string,
  now: number,
  message: string,
): Promise<void> {
  const taskKey = configTaskKey(org);
  const existing = await env.DB.prepare('SELECT error_count FROM sync_tasks WHERE task_key = ?')
    .bind(taskKey)
    .first<{ error_count: number }>();
  const errorCount = Number(existing?.error_count ?? 0) + 1;
  const backoffMinutes = Math.min(2 ** errorCount, 60);
  await env.DB.prepare(
    `INSERT INTO sync_tasks
       (task_key, priority, github_org, cursor, status, lease_until, next_run_at, last_run_at, error_count, last_error)
     VALUES (?, 2, ?, NULL, 'error', 0, ?, ?, ?, ?)
     ON CONFLICT(task_key) DO UPDATE SET
       status = 'error',
       lease_until = 0,
       last_run_at = excluded.last_run_at,
       next_run_at = excluded.next_run_at,
       error_count = excluded.error_count,
       last_error = excluded.last_error`,
  )
    .bind(
      taskKey,
      org.toLowerCase(),
      now + backoffMinutes * 60_000,
      now,
      errorCount,
      message.slice(0, 1000),
    )
    .run();
}

export interface OrgInstallationTokenOptions {
  fetchImpl?: typeof fetch;
  now?: number;
  jwt?: string | null;
  tokenCache?: Map<string, string>;
}

export async function getOrgInstallationToken(
  env: OSDIEnv,
  org: string,
  opts: OrgInstallationTokenOptions = {},
): Promise<string | null> {
  const orgKey = org.trim().toLowerCase();
  if (!orgKey) return null;
  const cached = opts.tokenCache?.get(orgKey);
  if (cached) return cached;

  if (env.OSDI_GET_GITHUB_TOKEN) {
    try {
      const provided = await env.OSDI_GET_GITHUB_TOKEN(orgKey);
      if (typeof provided === 'string' && provided.trim().length > 0) {
        const token = provided.trim();
        opts.tokenCache?.set(orgKey, token);
        return token;
      }
    } catch {
      // Fall through to the standard GitHub App installation token path.
    }
  }

  const installation = await env.DB.prepare(
    'SELECT installation_id FROM github_installations WHERE github_org = ? AND suspended_at IS NULL',
  )
    .bind(orgKey)
    .first<{ installation_id: number }>();
  if (!installation) return null;

  let jwt: string | null;
  if (opts.jwt !== undefined) {
    jwt = opts.jwt;
  } else {
    const appId = await getSystemValue(env, 'github_app_id');
    const privateKey = await getSystemValue(env, 'github_app_private_key');
    if (!appId || !privateKey) return null;
    jwt = await createGithubAppJwt(appId, privateKey, opts.now ?? Date.now());
  }
  if (!jwt) return null;

  const fetchImpl = opts.fetchImpl ?? env.OSDI_FETCH ?? defaultFetch;
  try {
    const response = await fetchImpl(
      `${GITHUB_API}/app/installations/${installation.installation_id}/access_tokens`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${jwt}`,
          Accept: 'application/vnd.github+json',
          'X-GitHub-Api-Version': '2022-11-28',
          'User-Agent': 'osdi-worker',
        },
      },
    );
    if (!response.ok) return null;
    const body = (await response.json()) as { token?: string };
    if (!body.token) return null;
    opts.tokenCache?.set(orgKey, body.token);
    return body.token;
  } catch {
    // Public <org>/.osdi repositories still sync without an installation token.
    return null;
  }
}

export interface SyncOrgConfigOptions {
  fetchImpl?: typeof fetch;
  now?: number;
  jwt?: string | null;
  tokenCache?: Map<string, string>;
  actor?: string;
}

export interface SyncOrgConfigResult {
  ok: boolean;
  org: string;
  commit_sha: string;
  error: string | null;
  sources?: number;
  members?: number;
}

export async function syncOrgConfigFromGithub(
  env: OSDIEnv,
  org: string,
  sha: string,
  opts: SyncOrgConfigOptions = {},
): Promise<SyncOrgConfigResult> {
  const config = getConfig(env);
  const normalizedOrg = org.trim().toLowerCase();
  const commitSha = sha.trim();
  const now = opts.now ?? Date.now();
  const fetchImpl = opts.fetchImpl ?? env.OSDI_FETCH ?? defaultFetch;

  if (!isAllowedOrg(config, normalizedOrg)) {
    return { ok: false, org: normalizedOrg, commit_sha: commitSha, error: 'org_not_allowed' };
  }

  try {
    const token = await getOrgInstallationToken(env, normalizedOrg, {
      fetchImpl,
      now,
      jwt: opts.jwt,
      tokenCache: opts.tokenCache,
    });
    const files = await fetchDotOsdiYamlFiles(normalizedOrg, commitSha, { fetchImpl, token });
    const compiled = compileYamlConfig(files, {
      expectedOrg: normalizedOrg,
      commitSha,
      compiledAt: now,
    });
    const applied = await applyOrgConfig(env, compiled, {
      now,
      actor: opts.actor ?? 'github-sync',
    });
    return {
      ok: true,
      org: normalizedOrg,
      commit_sha: applied.commit_sha,
      error: null,
      sources: applied.sources,
      members: applied.members,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await recordConfigSyncError(env, normalizedOrg, now, message);
    return {
      ok: false,
      org: normalizedOrg,
      commit_sha: commitSha,
      error: message,
    };
  }
}

/**
 * Resolve the latest default-branch commit SHA of `<org>/.osdi` and sync it.
 * Used on `installation.created` / `installation.unsuspend` webhooks so newly
 * installed organizations see their config immediately without waiting for Cron.
 */
export async function syncLatestOrgConfigFromGithub(
  env: OSDIEnv,
  org: string,
  opts: SyncOrgConfigOptions = {},
): Promise<SyncOrgConfigResult> {
  const config = getConfig(env);
  const normalizedOrg = org.trim().toLowerCase();
  const now = opts.now ?? Date.now();
  const fetchImpl = opts.fetchImpl ?? env.OSDI_FETCH ?? defaultFetch;

  if (!isAllowedOrg(config, normalizedOrg)) {
    return { ok: false, org: normalizedOrg, commit_sha: '', error: 'org_not_allowed' };
  }

  try {
    const tokenCache = opts.tokenCache ?? new Map<string, string>();
    const token = await getOrgInstallationToken(env, normalizedOrg, {
      fetchImpl,
      now,
      jwt: opts.jwt,
      tokenCache,
    });
    const headers: Record<string, string> = {
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'osdi-worker',
    };
    if (token) headers.Authorization = `Bearer ${token}`;
    const response = await fetchImpl(
      `${GITHUB_API}/repos/${encodeURIComponent(normalizedOrg)}/.osdi/commits/HEAD`,
      { method: 'GET', headers },
    );
    if (!response.ok) {
      throw new Error(
        `GitHub ${normalizedOrg}/.osdi commits request failed: HTTP ${response.status}`,
      );
    }
    const body = (await response.json()) as { sha?: string };
    const sha = typeof body.sha === 'string' ? body.sha.trim() : '';
    if (!/^[0-9a-fA-F]{40}$/.test(sha) || /^0{40}$/.test(sha)) {
      throw new Error(`GitHub ${normalizedOrg}/.osdi commits response missing valid sha`);
    }
    return await syncOrgConfigFromGithub(env, normalizedOrg, sha, {
      ...opts,
      fetchImpl,
      now,
      tokenCache,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await recordConfigSyncError(env, normalizedOrg, now, message);
    return {
      ok: false,
      org: normalizedOrg,
      commit_sha: '',
      error: message,
    };
  }
}
