import type { OSDIEnv } from '../config';
import { buildCommentUpsert, buildLinkStatements, buildThreadUpsert } from '../lib/ingest';
import { extractThreadLinks } from '../lib/links';
import { createTouched, recomputeTouched, touchComment, touchThread } from '../lib/recompute';
import { isBotLogin, parseJson, toMs, toMsOrNull } from '../lib/util';
import { BudgetExhaustedError, type SubrequestBudget } from './budget';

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

const DISCORD_API = 'https://discord.com/api/v10';

export function snowflakeToMs(id: string): number {
  try {
    return Number((BigInt(id) >> 22n) + 1420070400000n);
  } catch {
    return Date.now();
  }
}

function compareSnowflakes(a: string, b: string): number {
  try {
    const left = BigInt(a);
    const right = BigInt(b);
    return left < right ? -1 : left > right ? 1 : 0;
  } catch {
    return a.localeCompare(b);
  }
}

function discordHeaders(token: string): Record<string, string> {
  return {
    Authorization: `Bot ${token}`,
    Accept: 'application/json',
    'User-Agent': 'osdi-server',
  };
}

function translateTags(appliedTags: unknown, runtimeMeta: Record<string, unknown>): string[] {
  if (!Array.isArray(appliedTags)) return [];
  const rawMap = runtimeMeta.tags_map;
  const map = new Map<string, string>();
  if (rawMap && typeof rawMap === 'object' && !Array.isArray(rawMap)) {
    for (const [id, name] of Object.entries(rawMap as Record<string, unknown>)) {
      if (typeof name === 'string') map.set(String(id), name);
    }
  } else if (Array.isArray(runtimeMeta.available_tags)) {
    for (const tag of runtimeMeta.available_tags as unknown[]) {
      if (tag && typeof tag === 'object') {
        const obj = tag as { id?: unknown; name?: unknown };
        if (obj.id !== undefined && typeof obj.name === 'string') map.set(String(obj.id), obj.name);
      }
    }
  } else {
    // Lenient fallback for legacy runtime_meta_json shaped as a direct {tag_id: name} map.
    for (const [key, value] of Object.entries(runtimeMeta)) {
      if (/^\d+$/.test(key) && typeof value === 'string') map.set(key, value);
    }
  }
  return Array.from(
    new Set(
      appliedTags.map((tag) => {
        const id = String(tag);
        return map.get(id) ?? id;
      }),
    ),
  );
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

  const response = await budget.fetch(
    `${DISCORD_API}/guilds/${encodeURIComponent(spaceId)}/threads/active`,
    {
      method: 'GET',
      headers: discordHeaders(token),
    },
  );
  if (!response.ok) {
    throw new Error(`Discord active threads request failed: HTTP ${response.status}`);
  }
  const body = (await response.json()) as { threads?: Array<Record<string, unknown>> };
  const activeThreads = Array.isArray(body.threads) ? body.threads : [];

  const sourceByChannel = new Map(sources.map((source) => [source.channel_id, source]));
  const discordToGithub = await loadDiscordMemberMap(env.DB);
  const relevant = activeThreads.filter((thread) => {
    const parentId = thread.parent_id;
    return typeof parentId === 'string' && sourceByChannel.has(parentId);
  });

  // Defensive stable order (oldest last_message_id first) for predictable budget usage.
  relevant.sort((a, b) =>
    compareSnowflakes(
      String(a.last_message_id ?? a.id ?? ''),
      String(b.last_message_id ?? b.id ?? ''),
    ),
  );

  const touched = createTouched();
  let anyWrites = false;

  for (const thread of relevant) {
    const threadId = String(thread.id ?? '');
    if (!threadId) continue;
    const parentId = String(thread.parent_id ?? '');
    const source = sourceByChannel.get(parentId);
    if (!source) continue;
    const uri = `discord:${threadId}`;
    const newLastMessageId = thread.last_message_id ? String(thread.last_message_id) : null;

    const existing = await env.DB.prepare(
      `SELECT body, meta_json, author_handle, created_at, author_github_login
       FROM threads WHERE uri = ?`,
    )
      .bind(uri)
      .first<{
        body: string;
        meta_json: string | null;
        author_handle: string;
        created_at: number;
        author_github_login: string | null;
      }>();
    const existingMeta = parseJson<Record<string, unknown>>(existing?.meta_json, {});
    const prevLastMessageId = existingMeta.last_message_id
      ? String(existingMeta.last_message_id)
      : null;
    if (existing && prevLastMessageId === newLastMessageId) {
      result.skippedThreads++;
      continue;
    }

    if (!budget.canSpend(1)) {
      result.budgetExhausted = true;
      break;
    }

    const messagesUrl = new URL(`${DISCORD_API}/channels/${encodeURIComponent(threadId)}/messages`);
    messagesUrl.searchParams.set('limit', '100');
    if (prevLastMessageId) messagesUrl.searchParams.set('after', prevLastMessageId);
    let messagesResponse: Response;
    try {
      messagesResponse = await budget.fetch(messagesUrl.toString(), {
        method: 'GET',
        headers: discordHeaders(token),
      });
    } catch (error) {
      if (error instanceof BudgetExhaustedError) {
        result.budgetExhausted = true;
        break;
      }
      throw error;
    }
    if (!messagesResponse.ok) {
      throw new Error(
        `Discord messages request failed for ${threadId}: HTTP ${messagesResponse.status}`,
      );
    }
    const rawMessages = (await messagesResponse.json()) as Array<Record<string, any>>;
    const messages = (Array.isArray(rawMessages) ? rawMessages : []).slice().sort((a, b) => {
      const byId = compareSnowflakes(String(a.id ?? ''), String(b.id ?? ''));
      if (byId !== 0) return byId;
      return toMs(a.timestamp, 0) - toMs(b.timestamp, 0);
    });

    let opening = messages.find((message) => String(message.id) === threadId);
    if (!opening && !existing?.body) {
      if (!budget.canSpend(1)) {
        result.budgetExhausted = true;
        break;
      }
      try {
        const openingResponse = await budget.fetch(
          `${DISCORD_API}/channels/${encodeURIComponent(threadId)}/messages/${encodeURIComponent(threadId)}`,
          { method: 'GET', headers: discordHeaders(token) },
        );
        if (openingResponse.ok) {
          const rawOpening = (await openingResponse.json()) as Record<string, any>;
          if (rawOpening && typeof rawOpening === 'object' && String(rawOpening.id) === threadId) {
            opening = rawOpening;
          }
        }
      } catch (error) {
        if (error instanceof BudgetExhaustedError) {
          result.budgetExhausted = true;
          break;
        }
        throw error;
      }
    }
    const replies = messages.filter((message) => String(message.id) !== threadId);

    const runtimeMeta = parseJson<Record<string, unknown>>(source.runtime_meta_json, {});
    const labels = translateTags(thread.applied_tags, runtimeMeta);
    const openingBody = opening
      ? typeof opening.content === 'string'
        ? opening.content
        : ''
      : null;
    const body = openingBody ?? existing?.body ?? '';
    const createdAt = existing?.created_at ?? snowflakeToMs(threadId);
    const lastTimestamp =
      messages.length > 0
        ? toMs(messages[messages.length - 1]?.timestamp, now)
        : opening
          ? toMs(opening.timestamp, now)
          : now;
    const updatedAt = Math.max(existing?.created_at ?? 0, lastTimestamp);
    const authorHandle =
      (opening?.author?.username as string | undefined) ||
      existing?.author_handle ||
      (thread.owner_id ? `discord-user-${String(thread.owner_id)}` : 'discord-user');
    const openingAuthorBot =
      opening?.author?.bot === true || isBotLogin(opening?.author?.username as string | undefined);
    if (openingAuthorBot) {
      result.skippedThreads++;
      continue;
    }
    const state =
      thread.thread_metadata && (thread.thread_metadata as Record<string, unknown>).archived
        ? 'archived'
        : 'open';
    const fetchedLastMessageId =
      messages.length > 0 ? String(messages[messages.length - 1]?.id ?? '') : null;
    const lastMessageId =
      fetchedLastMessageId || prevLastMessageId || (opening ? String(opening.id) : threadId);
    const newMeta = {
      ...existingMeta,
      last_message_id: lastMessageId,
      guild_id: spaceId,
      applied_tags: Array.isArray(thread.applied_tags) ? thread.applied_tags : [],
      source_provider: 'discord',
      owner_id: thread.owner_id ?? null,
    };

    const openingAuthorId =
      typeof opening?.author?.id === 'string'
        ? opening.author.id
        : typeof thread.owner_id === 'string'
          ? thread.owner_id
          : null;
    const openingGithubLogin =
      (openingAuthorId ? discordToGithub.get(openingAuthorId) : null) ??
      existing?.author_github_login ??
      null;
    const statements: D1PreparedStatement[] = [];
    statements.push(
      await buildThreadUpsert(
        env.DB,
        {
          uri,
          kind: 'discord_post',
          githubOrg: source.github_org.toLowerCase(),
          repoFullName: null,
          channelId: source.channel_id,
          externalId: threadId,
          number: null,
          title: String(thread.name ?? existing?.author_handle ?? threadId),
          body,
          state,
          authorHandle,
          authorGithubLogin: openingGithubLogin,
          isBot: openingAuthorBot,
          labels,
          url: `https://discord.com/channels/${spaceId}/${threadId}`,
          meta: newMeta,
          createdAt,
          updatedAt,
          closedAt: null,
        },
        { preserveEmptyBody: true },
      ),
    );

    const links = extractThreadLinks(uri, null, `${String(thread.name ?? '')}\n${body ?? ''}`, now);
    let replyCount = 0;
    for (const message of replies) {
      const messageId = String(message.id);
      const messageCreatedAt = toMs(message.timestamp, now);
      const messageUpdatedAt = toMs(
        message.edited_timestamp ?? message.timestamp,
        messageCreatedAt,
      );
      const author = message.author ?? {};
      const authorId = typeof author.id === 'string' ? author.id : null;
      const replyGithubLogin = authorId ? (discordToGithub.get(authorId) ?? null) : null;
      const authorHandle =
        (typeof author.username === 'string' && author.username) ||
        (typeof author.global_name === 'string' && author.global_name) ||
        (typeof author.id === 'string' ? `discord-user-${author.id}` : 'discord-user');
      const content = typeof message.content === 'string' ? message.content : '';
      if (author.bot === true || isBotLogin(authorHandle)) continue;
      statements.push(
        await buildCommentUpsert(env.DB, {
          id: `discord-msg:${messageId}`,
          threadUri: uri,
          kind: 'discord_reply',
          authorHandle,
          authorGithubLogin: replyGithubLogin,
          isBot: author.bot === true || isBotLogin(authorHandle),
          body: content,
          url: `https://discord.com/channels/${spaceId}/${threadId}/${messageId}`,
          createdAt: messageCreatedAt,
          updatedAt: messageUpdatedAt,
        }),
      );
      touchComment(
        touched,
        {
          threadUri: uri,
          kind: 'discord_reply',
          authorGithubLogin: replyGithubLogin,
          createdAt: messageCreatedAt,
          updatedAt: messageUpdatedAt,
        },
        source.github_org,
        null,
      );
      links.push(...extractThreadLinks(uri, null, content, now));
      replyCount++;
    }
    if (links.length > 0) statements.push(...buildLinkStatements(env.DB, links));

    await env.DB.batch(statements);
    anyWrites = true;
    touchThread(touched, {
      uri,
      githubOrg: source.github_org,
      repoFullName: null,
      authorGithubLogin: openingGithubLogin,
      createdAt,
      updatedAt,
      closedAt: null,
    });
    result.processedThreads++;
    result.writtenComments += replyCount;
  }

  if (anyWrites) {
    await recomputeTouched(env.DB, touched, now);
  }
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
  const touched = createTouched();
  let anyWrites = false;

  for (const source of sources) {
    if (!budget.canSpend(1)) {
      result.budgetExhausted = true;
      break;
    }
    const channelResponse = await budget.fetch(
      `${DISCORD_API}/channels/${encodeURIComponent(source.channel_id)}`,
      { method: 'GET', headers: discordHeaders(token) },
    );
    if (!channelResponse.ok) {
      throw new Error(`Discord channel metadata request failed: HTTP ${channelResponse.status}`);
    }
    const channel = (await channelResponse.json()) as {
      available_tags?: Array<{ id?: string | number; name?: string }>;
    };
    const availableTags = Array.isArray(channel.available_tags) ? channel.available_tags : [];
    const tagsMap: Record<string, string> = {};
    for (const tag of availableTags) {
      if (tag && tag.id !== undefined && typeof tag.name === 'string') {
        tagsMap[String(tag.id)] = tag.name;
      }
    }
    const nextRuntimeMeta = {
      tags_map: tagsMap,
    };
    await env.DB.prepare(
      `UPDATE ingest_sources SET runtime_meta_json = ?, updated_at = ?
       WHERE provider = 'discord' AND space_id = ? AND channel_id = ?`,
    )
      .bind(JSON.stringify(nextRuntimeMeta), now, spaceId, source.channel_id)
      .run();
    source.runtime_meta_json = JSON.stringify(nextRuntimeMeta);
    result.channelsRefreshed++;

    if (!budget.canSpend(1)) {
      result.budgetExhausted = true;
      break;
    }
    const archivedResponse = await budget.fetch(
      `${DISCORD_API}/channels/${encodeURIComponent(source.channel_id)}/threads/archived/public?limit=50`,
      { method: 'GET', headers: discordHeaders(token) },
    );
    if (!archivedResponse.ok) {
      // 403 on non-forum channels is harmless; skip sweep.
      continue;
    }
    const discordToGithub = await loadDiscordMemberMap(env.DB);
    const archivedBody = (await archivedResponse.json()) as {
      threads?: Array<Record<string, any>>;
    };
    const archivedThreads = Array.isArray(archivedBody.threads) ? archivedBody.threads : [];
    for (const thread of archivedThreads) {
      if (thread.parent_id && String(thread.parent_id) !== source.channel_id) continue;
      const threadId = String(thread.id ?? '');
      if (!threadId) continue;
      const uri = `discord:${threadId}`;
      const existing = await env.DB.prepare(
        'SELECT meta_json, author_handle, author_github_login, is_bot, body FROM threads WHERE uri = ?',
      )
        .bind(uri)
        .first<{
          meta_json: string | null;
          author_handle: string;
          author_github_login: string | null;
          is_bot: number;
          body: string;
        }>();
      const existingMeta = parseJson<Record<string, unknown>>(existing?.meta_json, {});
      const authorHandle =
        existing?.author_handle ||
        (thread.owner_id ? `discord-user-${String(thread.owner_id)}` : 'discord-user');
      const ownerGithubLogin =
        existing?.author_github_login ??
        (thread.owner_id ? (discordToGithub.get(String(thread.owner_id)) ?? null) : null);
      const isBot = existing ? existing.is_bot === 1 : false;
      const labels = translateTags(thread.applied_tags, nextRuntimeMeta);
      const createdAt = snowflakeToMs(threadId);
      const archiveTimestamp = toMsOrNull(thread.thread_metadata?.archive_timestamp) ?? createdAt;
      // Only record last_message_id if we already have the opening body; otherwise leave unset
      // so unarchived threads still fetch their opening message on the next active sync.
      const hasBody = Boolean(existing?.body && existing.body.trim().length > 0);
      const meta = {
        ...existingMeta,
        last_message_id: hasBody
          ? thread.last_message_id
            ? String(thread.last_message_id)
            : (existingMeta.last_message_id ?? null)
          : (existingMeta.last_message_id ?? null),
        guild_id: spaceId,
        applied_tags: Array.isArray(thread.applied_tags) ? thread.applied_tags : [],
        source_provider: 'discord',
        archived: true,
      };
      const statement = await buildThreadUpsert(
        env.DB,
        {
          uri,
          kind: 'discord_post',
          githubOrg: source.github_org.toLowerCase(),
          repoFullName: null,
          channelId: source.channel_id,
          externalId: threadId,
          number: null,
          title: String(thread.name ?? threadId),
          body: '',
          state: 'archived',
          authorHandle,
          authorGithubLogin: ownerGithubLogin,
          isBot,
          labels,
          url: `https://discord.com/channels/${spaceId}/${threadId}`,
          meta,
          createdAt,
          updatedAt: archiveTimestamp,
          closedAt: null,
        },
        { preserveEmptyBody: true },
      );
      await statement.run();
      anyWrites = true;
      touchThread(touched, {
        uri,
        githubOrg: source.github_org,
        repoFullName: null,
        authorGithubLogin: null,
        createdAt,
        updatedAt: archiveTimestamp,
        closedAt: null,
      });
      result.archivedThreads++;
    }
  }

  if (anyWrites) {
    await recomputeTouched(env.DB, touched, now);
  }
  return result;
}
