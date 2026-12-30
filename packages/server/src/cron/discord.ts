import type { OSDIEnv } from '../config';
import {
  type DiscordExistingThreadState,
  type DiscordSyncSource,
  fetchDiscordSyncBatch,
} from '../lib/discord-sync';
import {
  chunkIngestBatch,
  type IngestCommentPayload,
  type IngestThreadPayload,
} from '../lib/github-sync';
import { parseJson } from '../lib/util';
import { applyIngestBatch } from '../routes/internal';
import type { SubrequestBudget } from './budget';

export interface DiscordSourceRow {
  provider: string;
  space_id: string;
  channel_id: string;
  github_org: string;
  name: string;
  kind: string;
  group_key: string | null;
  runtime_meta_json: string;
  updated_at: number;
}

export function snowflakeToMs(id: string): number {
  try {
    return Number((BigInt(id) >> 22n) + 1420070400000n);
  } catch {
    return Date.now();
  }
}

export interface DiscordSyncResult {
  processedThreads: number;
  skippedThreads: number;
  writtenComments: number;
  budgetExhausted: boolean;
}

async function loadDiscordMemberMap(db: D1Database): Promise<Map<string, string>> {
  const map = new Map<string, string>();
  const rows = await db
    .prepare('SELECT members_json FROM org_configs')
    .all<{ members_json: string }>();
  for (const row of rows.results ?? []) {
    const members = parseJson<
      Array<{ github_login?: string | null; identities?: Record<string, unknown> }>
    >(row.members_json, []);
    if (!Array.isArray(members)) continue;
    for (const member of members) {
      const login =
        typeof member.github_login === 'string' ? member.github_login.trim().toLowerCase() : '';
      const discordId = member.identities?.discord;
      if (
        login &&
        (typeof discordId === 'string' || typeof discordId === 'number') &&
        String(discordId).trim()
      ) {
        map.set(String(discordId).trim(), login);
      }
    }
  }
  return map;
}

async function loadExistingDiscordThreads(
  db: D1Database,
): Promise<Map<string, DiscordExistingThreadState>> {
  const map = new Map<string, DiscordExistingThreadState>();
  const rows = await db
    .prepare(
      `SELECT uri, body, meta_json, author_handle, author_github_login, created_at, is_bot
       FROM threads WHERE kind = 'discord_post'`,
    )
    .all<{
      uri: string;
      body: string;
      meta_json: string | null;
      author_handle: string;
      author_github_login: string | null;
      created_at: number;
      is_bot: number;
    }>();
  for (const row of rows.results ?? []) {
    const meta = parseJson<Record<string, unknown>>(row.meta_json, {});
    const lastMessageId =
      meta.last_message_id !== null && meta.last_message_id !== undefined
        ? String(meta.last_message_id)
        : null;
    map.set(row.uri.toLowerCase(), {
      lastMessageId,
      hasBody: Boolean(row.body && row.body.trim().length > 0),
      body: row.body ?? '',
      authorHandle: row.author_handle ?? null,
      authorGithubLogin: row.author_github_login ?? null,
      createdAt: Number(row.created_at ?? 0),
      meta,
      isBot: Number(row.is_bot ?? 0),
    });
  }
  return map;
}

function mapDiscordSources(sources: DiscordSourceRow[]): DiscordSyncSource[] {
  return sources.map((source) => ({
    channelId: source.channel_id,
    githubOrg: source.github_org,
    name: source.name,
    kind: source.kind,
    groupKey: source.group_key,
    runtimeMeta: parseJson<Record<string, unknown>>(source.runtime_meta_json, {}),
  }));
}

async function persistChannelMetaUpdates(
  env: OSDIEnv,
  updates: Array<{
    spaceId: string;
    channelId: string;
    runtimeMeta: { tags_map: Record<string, string> };
  }>,
  sources: DiscordSourceRow[],
  now: number,
): Promise<void> {
  for (const update of updates) {
    const runtimeMetaJson = JSON.stringify(update.runtimeMeta);
    await env.DB.prepare(
      `UPDATE ingest_sources SET runtime_meta_json = ?, updated_at = ?
       WHERE provider = 'discord' AND space_id = ? AND channel_id = ?`,
    )
      .bind(runtimeMetaJson, now, update.spaceId, update.channelId)
      .run();
    for (const source of sources) {
      if (source.space_id === update.spaceId && source.channel_id === update.channelId) {
        source.runtime_meta_json = runtimeMetaJson;
      }
    }
  }
}

async function applyDiscordBatch(
  env: OSDIEnv,
  threads: IngestThreadPayload[],
  comments: IngestCommentPayload[],
  now: number,
): Promise<void> {
  if (threads.length === 0 && comments.length === 0) return;
  const orgByUri = new Map<string, string>();
  const orgs = new Set<string>();
  for (const thread of threads) {
    const org = thread.github_org.toLowerCase();
    orgByUri.set(thread.uri.toLowerCase(), org);
    orgs.add(org);
  }
  for (const comment of comments) {
    const org = orgByUri.get(comment.thread_uri.toLowerCase());
    if (org) orgs.add(org);
  }
  for (const org of orgs) {
    const orgThreads = threads.filter((thread) => thread.github_org.toLowerCase() === org);
    const orgComments = comments.filter(
      (comment) => orgByUri.get(comment.thread_uri.toLowerCase()) === org,
    );
    for (const chunk of chunkIngestBatch({
      org,
      threads: orgThreads,
      comments: orgComments,
      recompute: true,
    })) {
      const applied = await applyIngestBatch(env, chunk, { now });
      if (applied.status !== 200) {
        throw new Error(
          `Discord ingest batch failed with status ${applied.status}: ${JSON.stringify(applied.body)}`,
        );
      }
    }
  }
}

export async function syncDiscordGuildActive(params: {
  env: OSDIEnv;
  token: string;
  spaceId: string;
  sources: DiscordSourceRow[];
  budget: SubrequestBudget;
  now: number;
}): Promise<DiscordSyncResult> {
  const { env, token, spaceId, sources, budget, now } = params;
  const result: DiscordSyncResult = {
    processedThreads: 0,
    skippedThreads: 0,
    writtenComments: 0,
    budgetExhausted: false,
  };
  if (!budget.canSpend(1)) {
    result.budgetExhausted = true;
    return result;
  }

  const [discordToGithub, existingThreads] = await Promise.all([
    loadDiscordMemberMap(env.DB),
    loadExistingDiscordThreads(env.DB),
  ]);
  const fetchImpl = ((input: RequestInfo | URL, init?: RequestInit) =>
    budget.fetch(input, init)) as typeof fetch;

  const batch = await fetchDiscordSyncBatch({
    spaceId,
    token,
    sources: mapDiscordSources(sources),
    discordToGithub,
    existingThreads,
    includeArchived: false,
    refreshChannelMeta: true,
    enforcePublicForum: true,
    fetchImpl,
    now,
  });

  await persistChannelMetaUpdates(env, batch.channelMetaUpdates, sources, now);
  await applyDiscordBatch(env, batch.threads, batch.comments, now);

  result.processedThreads = batch.threads.length;
  result.skippedThreads = batch.skippedThreads;
  result.writtenComments = batch.comments.length;
  result.budgetExhausted = batch.budgetExhausted;
  return result;
}

export interface DiscordMetaSyncResult {
  channelsRefreshed: number;
  archivedThreads: number;
  budgetExhausted: boolean;
}

export async function syncDiscordGuildMeta(params: {
  env: OSDIEnv;
  token: string;
  spaceId: string;
  sources: DiscordSourceRow[];
  budget: SubrequestBudget;
  now: number;
}): Promise<DiscordMetaSyncResult> {
  const { env, token, spaceId, sources, budget, now } = params;
  const result: DiscordMetaSyncResult = {
    channelsRefreshed: 0,
    archivedThreads: 0,
    budgetExhausted: false,
  };
  if (!budget.canSpend(1)) {
    result.budgetExhausted = true;
    return result;
  }

  const [discordToGithub, existingThreads] = await Promise.all([
    loadDiscordMemberMap(env.DB),
    loadExistingDiscordThreads(env.DB),
  ]);
  const fetchImpl = ((input: RequestInfo | URL, init?: RequestInit) =>
    budget.fetch(input, init)) as typeof fetch;

  const batch = await fetchDiscordSyncBatch({
    spaceId,
    token,
    sources: mapDiscordSources(sources),
    discordToGithub,
    existingThreads,
    includeArchived: true,
    includeActive: false,
    refreshChannelMeta: true,
    enforcePublicForum: true,
    fetchImpl,
    now,
  });

  await persistChannelMetaUpdates(env, batch.channelMetaUpdates, sources, now);
  await applyDiscordBatch(env, batch.threads, batch.comments, now);

  result.channelsRefreshed = batch.channelMetaUpdates.length;
  result.archivedThreads = batch.threads.length;
  result.budgetExhausted = batch.budgetExhausted;
  return result;
}
