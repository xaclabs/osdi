/**
 * Canonical read-only Discord sync engine shared by self-hosted Cron and
 * OSDI Cloud Edge Queue consumers.
 *
 * Normalizes public Discord Forum threads and replies into the same
 * `IngestThreadPayload` / `IngestCommentPayload` contract used by
 * `/api/internal/ingest/batch` and the GitHub sync engine, enforcing the
 * public-forum guardrail before any channel content is fetched.
 */
import {
  type IngestCommentPayload,
  type IngestThreadPayload,
  MAX_FTS_BODY_BYTES,
  truncateBodyText,
} from './github-sync';
import { isBotLogin, toMs, toMsOrNull } from './util';

export const DISCORD_API_BASE = 'https://discord.com/api/v10';
export const DISCORD_VIEW_CHANNEL = 1n << 10n;
export const DISCORD_CHANNEL_TYPE_GUILD_FORUM = 15;
export const DISCORD_CHANNEL_TYPE_PRIVATE_THREAD = 12;
export const DISCORD_OVERWRITE_ROLE = 0;
export const DISCORD_OVERWRITE_MEMBER = 1;

export class DiscordSyncHttpError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly retryAfterMs: number | null = null,
  ) {
    super(message);
    this.name = 'DiscordSyncHttpError';
  }
}

export interface DiscordPermissionOverwrite {
  id: string;
  type?: number;
  allow?: string | number | bigint | null;
  deny?: string | number | bigint | null;
}

export interface DiscordChannelLike {
  id?: string;
  type?: number;
  guild_id?: string;
  parent_id?: string | null;
  name?: string;
  permission_overwrites?: DiscordPermissionOverwrite[] | null;
  available_tags?: Array<{ id?: string | number; name?: string | null }> | null;
  [key: string]: unknown;
}

export function toDiscordPermissionBits(value: unknown): bigint {
  if (typeof value === 'bigint') return value >= 0n ? value : 0n;
  if (typeof value === 'number') {
    return Number.isFinite(value) && value >= 0 ? BigInt(Math.trunc(value)) : 0n;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (/^\d+$/.test(trimmed)) {
      try {
        return BigInt(trimmed);
      } catch {
        return 0n;
      }
    }
  }
  return 0n;
}

export function isPublicDiscordChannel(
  guildId: string,
  channel: DiscordChannelLike | null | undefined,
  everyoneBasePermissions: bigint = 0n,
): boolean {
  if (!channel || typeof channel !== 'object') return false;
  const overwrites = Array.isArray(channel.permission_overwrites)
    ? channel.permission_overwrites
    : [];
  let allow = 0n;
  let deny = 0n;
  for (const overwrite of overwrites) {
    if (!overwrite || typeof overwrite !== 'object') continue;
    if (String(overwrite.id) !== String(guildId)) continue;
    const type = overwrite.type;
    if (type !== undefined && type !== null && Number(type) !== DISCORD_OVERWRITE_ROLE) continue;
    allow |= toDiscordPermissionBits(overwrite.allow);
    deny |= toDiscordPermissionBits(overwrite.deny);
  }
  const effective = (everyoneBasePermissions | allow) & ~deny;
  return (effective & DISCORD_VIEW_CHANNEL) !== 0n;
}

export function assertPublicDiscordChannel(
  guildId: string,
  channel: DiscordChannelLike | null | undefined,
  everyoneBasePermissions: bigint = 0n,
): void {
  if (!isPublicDiscordChannel(guildId, channel, everyoneBasePermissions)) {
    throw new DiscordSyncHttpError('Discord channel is not publicly viewable', 403);
  }
}

export function isPublicForumChannel(
  guildId: string,
  channel: DiscordChannelLike | null | undefined,
  everyoneBasePermissions: bigint = 0n,
): boolean {
  return (
    Boolean(channel) &&
    Number(channel?.type) === DISCORD_CHANNEL_TYPE_GUILD_FORUM &&
    isPublicDiscordChannel(guildId, channel, everyoneBasePermissions)
  );
}

export interface DiscordSyncSource {
  channelId: string;
  githubOrg: string;
  name?: string | null;
  kind?: string | null;
  groupKey?: string | null;
  runtimeMeta?: Record<string, unknown> | null;
}

export interface DiscordExistingThreadState {
  lastMessageId?: string | null;
  hasBody?: boolean;
  body?: string;
  authorHandle?: string | null;
  authorGithubLogin?: string | null;
  createdAt?: number | null;
  meta?: Record<string, unknown> | null;
  isBot?: boolean | number;
}

export type DiscordSkippedChannelReason = 'not_forum' | 'not_public' | 'http_error';

export interface DiscordSkippedChannel {
  channelId: string;
  reason: DiscordSkippedChannelReason;
  status?: number;
}

export interface DiscordChannelMetaUpdate {
  spaceId: string;
  channelId: string;
  runtimeMeta: {
    tags_map: Record<string, string>;
  };
}

export interface FetchDiscordSyncBatchOptions {
  /** Discord Guild (server) ID. */
  spaceId: string;
  /** Discord Bot token. */
  token: string;
  sources: DiscordSyncSource[];
  /** Optional map from Discord user ID to linked GitHub login. */
  discordToGithub?: ReadonlyMap<string, string>;
  /** Existing thread state keyed by `discord:<id>` (or bare thread ID). */
  existingThreads?: ReadonlyMap<string, DiscordExistingThreadState>;
  /** Sweep `/channels/{channelId}/threads/archived/public?limit=50` (default false). */
  includeArchived?: boolean;
  /** Fetch guild roles + channel metadata for guardrails/tags (default true). */
  refreshChannelMeta?: boolean;
  /** Hard public Forum guardrail; skip unsafe channels instead of failing the guild (default true). */
  enforcePublicForum?: boolean;
  /** Fetch active guild threads (default true). */
  includeActive?: boolean;
  /** Max pages of 100 messages per thread (default 3). */
  maxMessagePagesPerThread?: number;
  /** Max active threads processed per run (default 25). */
  maxThreads?: number;
  /** UTF-8 byte cap for stored bodies (default 16 KB). */
  maxBodyBytes?: number;
  fetchImpl?: typeof fetch;
  /** API base override (default `https://discord.com/api/v10`). */
  apiBase?: string;
  /** User-Agent header value (default `osdi-server`). */
  userAgent?: string;
  /** Reference clock in ms epoch. */
  now?: number;
}

export interface FetchDiscordSyncBatchResult {
  threads: IngestThreadPayload[];
  comments: IngestCommentPayload[];
  channelMetaUpdates: DiscordChannelMetaUpdate[];
  skippedChannels: DiscordSkippedChannel[];
  pagesFetched: number;
  rateLimited: boolean;
  retryAfterMs: number | null;
  budgetExhausted: boolean;
  skippedThreads: number;
}

function snowflakeToMs(id: string): number {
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

function isBudgetExhaustedError(error: unknown): boolean {
  return Boolean(
    error &&
      typeof error === 'object' &&
      'name' in error &&
      (error as { name?: unknown }).name === 'BudgetExhaustedError',
  );
}

async function parseDiscordRetryAfterMs(response: Response): Promise<number | null> {
  for (const header of ['retry-after', 'x-ratelimit-reset-after']) {
    const raw = response.headers.get(header);
    if (raw === null || raw.trim() === '') continue;
    const seconds = Number(raw);
    if (Number.isFinite(seconds) && seconds >= 0) return Math.round(seconds * 1000);
  }
  try {
    const body = (await response.json()) as { retry_after?: unknown };
    const seconds = Number(body?.retry_after);
    if (Number.isFinite(seconds) && seconds >= 0) return Math.round(seconds * 1000);
  } catch {
    // Body is not JSON or empty; leave retryAfterMs null.
  }
  return null;
}

function extractTagsMap(channel: DiscordChannelLike): Record<string, string> {
  const tagsMap: Record<string, string> = {};
  const availableTags = Array.isArray(channel.available_tags) ? channel.available_tags : [];
  for (const tag of availableTags) {
    if (tag && tag.id !== undefined && typeof tag.name === 'string') {
      tagsMap[String(tag.id)] = tag.name;
    }
  }
  return tagsMap;
}

function tagsMapFromRuntimeMeta(
  meta: Record<string, unknown> | null | undefined,
): Record<string, string> {
  const map: Record<string, string> = {};
  if (!meta || typeof meta !== 'object') return map;
  const rawMap = meta.tags_map;
  if (rawMap && typeof rawMap === 'object' && !Array.isArray(rawMap)) {
    for (const [id, name] of Object.entries(rawMap as Record<string, unknown>)) {
      if (typeof name === 'string') map[String(id)] = name;
    }
    return map;
  }
  if (Array.isArray(meta.available_tags)) {
    for (const tag of meta.available_tags as unknown[]) {
      if (tag && typeof tag === 'object') {
        const obj = tag as { id?: unknown; name?: unknown };
        if (obj.id !== undefined && typeof obj.name === 'string') map[String(obj.id)] = obj.name;
      }
    }
    return map;
  }
  // Lenient fallback for legacy runtime_meta_json shaped as a direct {tag_id: name} map.
  for (const [key, value] of Object.entries(meta)) {
    if (/^\d+$/.test(key) && typeof value === 'string') map[key] = value;
  }
  return map;
}

function mergeRuntimeMeta(
  sourceMeta: Record<string, unknown> | null | undefined,
  channelMeta: Record<string, unknown> | null | undefined,
): Record<string, unknown> {
  const sourceTags = tagsMapFromRuntimeMeta(sourceMeta);
  const channelTags = channelMeta ? tagsMapFromRuntimeMeta(channelMeta) : {};
  const mergedTags = { ...sourceTags, ...channelTags };
  return { ...(sourceMeta ?? {}), ...(channelMeta ?? {}), tags_map: mergedTags };
}

function translateTags(appliedTags: unknown, runtimeMeta: Record<string, unknown>): string[] {
  if (!Array.isArray(appliedTags)) return [];
  const map = new Map<string, string>(Object.entries(tagsMapFromRuntimeMeta(runtimeMeta)));
  return Array.from(
    new Set(
      appliedTags.map((tag) => {
        const id = String(tag);
        return map.get(id) ?? id;
      }),
    ),
  );
}

function existingForThread(
  existingThreads: ReadonlyMap<string, DiscordExistingThreadState> | undefined,
  uri: string,
  threadId: string,
): DiscordExistingThreadState | undefined {
  if (!existingThreads) return undefined;
  return (
    existingThreads.get(uri) ??
    existingThreads.get(threadId) ??
    existingThreads.get(threadId.toLowerCase())
  );
}

function existingLastMessageId(existing: DiscordExistingThreadState | undefined): string | null {
  if (!existing) return null;
  if (existing.lastMessageId !== null && existing.lastMessageId !== undefined) {
    const value = String(existing.lastMessageId).trim();
    if (value) return value;
  }
  const metaValue = existing.meta?.last_message_id;
  if (metaValue !== null && metaValue !== undefined) {
    const value = String(metaValue).trim();
    if (value) return value;
  }
  return null;
}

function existingHasBody(existing: DiscordExistingThreadState | undefined): boolean {
  if (!existing) return false;
  if (existing.hasBody === true) return true;
  return Boolean(existing.body && existing.body.trim().length > 0);
}

/**
 * Stateless Discord Guild fetch: verifies public Forum guardrails, fetches
 * active (and optionally archived) public forum threads with incremental
 * `after=` message pagination, and emits normalized ingest payloads.
 */
export async function fetchDiscordSyncBatch(
  options: FetchDiscordSyncBatchOptions,
): Promise<FetchDiscordSyncBatchResult> {
  const spaceId = String(options.spaceId);
  const token = options.token;
  const fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
  const apiBase = (options.apiBase ?? DISCORD_API_BASE).replace(/\/+$/, '');
  const userAgent = options.userAgent ?? 'osdi-server';
  const now = options.now ?? Date.now();
  const maxMessagePages = Math.max(1, Math.floor(options.maxMessagePagesPerThread ?? 3));
  const maxThreads = Math.max(1, Math.floor(options.maxThreads ?? 25));
  const maxBodyBytes = Math.max(256, Math.floor(options.maxBodyBytes ?? MAX_FTS_BODY_BYTES));
  const includeArchived = options.includeArchived === true;
  const refreshChannelMeta = options.refreshChannelMeta !== false;
  const enforcePublicForum = options.enforcePublicForum !== false;
  const includeActive = options.includeActive !== false;
  const sources = Array.isArray(options.sources) ? options.sources : [];
  const discordToGithub = options.discordToGithub;

  const threadsByUri = new Map<string, IngestThreadPayload>();
  const commentsById = new Map<string, IngestCommentPayload>();
  const result: FetchDiscordSyncBatchResult = {
    threads: [],
    comments: [],
    channelMetaUpdates: [],
    skippedChannels: [],
    pagesFetched: 0,
    rateLimited: false,
    retryAfterMs: null,
    budgetExhausted: false,
    skippedThreads: 0,
  };

  let stopped = false;
  const headers: Record<string, string> = {
    Authorization: `Bot ${token}`,
    Accept: 'application/json',
    'User-Agent': userAgent,
  };

  const finalize = (): FetchDiscordSyncBatchResult => ({
    ...result,
    threads: Array.from(threadsByUri.values()),
    comments: Array.from(commentsById.values()),
  });

  const request = async (
    url: string,
    opts: { fatalGuild?: boolean } = {},
  ): Promise<Response | null> => {
    if (stopped) return null;
    let response: Response;
    try {
      response = await fetchImpl(url, { method: 'GET', headers });
    } catch (error) {
      if (isBudgetExhaustedError(error)) {
        result.budgetExhausted = true;
        stopped = true;
        return null;
      }
      throw error;
    }
    if (response.status === 429) {
      result.rateLimited = true;
      result.retryAfterMs = await parseDiscordRetryAfterMs(response);
      stopped = true;
      return null;
    }
    if (!response.ok && opts.fatalGuild) {
      throw new DiscordSyncHttpError(
        `Discord request failed: HTTP ${response.status}`,
        response.status,
        null,
      );
    }
    if (response.ok) result.pagesFetched += 1;
    return response;
  };

  const needChannelMeta = refreshChannelMeta || enforcePublicForum;
  let everyoneBasePermissions = 0n;

  if (needChannelMeta) {
    const rolesResponse = await request(`${apiBase}/guilds/${encodeURIComponent(spaceId)}/roles`, {
      fatalGuild: true,
    });
    if (!rolesResponse) return finalize();
    const rolesBody = (await rolesResponse.json()) as unknown;
    if (Array.isArray(rolesBody)) {
      const everyone = rolesBody.find(
        (role): role is { id?: unknown; permissions?: unknown } =>
          Boolean(role) &&
          typeof role === 'object' &&
          String((role as { id?: unknown }).id) === spaceId,
      );
      if (everyone) everyoneBasePermissions = toDiscordPermissionBits(everyone.permissions);
    }
  }

  const sourceByChannel = new Map<string, DiscordSyncSource>();
  for (const source of sources) sourceByChannel.set(String(source.channelId), source);

  const allowedChannels = new Set<string>();
  const channelRuntimeMeta = new Map<string, Record<string, unknown>>();

  for (const source of sources) {
    if (stopped) break;
    const channelId = String(source.channelId);
    if (!needChannelMeta) {
      allowedChannels.add(channelId);
      continue;
    }
    const channelResponse = await request(`${apiBase}/channels/${encodeURIComponent(channelId)}`);
    if (!channelResponse) {
      if (stopped) break;
      continue;
    }
    if (!channelResponse.ok) {
      if (enforcePublicForum) {
        result.skippedChannels.push({
          channelId,
          reason: 'http_error',
          status: channelResponse.status,
        });
        continue;
      }
      throw new DiscordSyncHttpError(
        `Discord channel metadata request failed: HTTP ${channelResponse.status}`,
        channelResponse.status,
        null,
      );
    }
    const channel = (await channelResponse.json()) as DiscordChannelLike;
    if (enforcePublicForum) {
      if (Number(channel?.type) !== DISCORD_CHANNEL_TYPE_GUILD_FORUM) {
        result.skippedChannels.push({ channelId, reason: 'not_forum' });
        continue;
      }
      if (!isPublicDiscordChannel(spaceId, channel, everyoneBasePermissions)) {
        result.skippedChannels.push({ channelId, reason: 'not_public' });
        continue;
      }
    }
    const tagsMap = extractTagsMap(channel);
    const runtimeMeta = { tags_map: tagsMap };
    channelRuntimeMeta.set(channelId, runtimeMeta);
    if (refreshChannelMeta) {
      result.channelMetaUpdates.push({
        spaceId,
        channelId,
        runtimeMeta: { tags_map: tagsMap },
      });
    }
    allowedChannels.add(channelId);
  }

  if (stopped) return finalize();

  if (includeActive && allowedChannels.size > 0) {
    const activeResponse = await request(
      `${apiBase}/guilds/${encodeURIComponent(spaceId)}/threads/active`,
      { fatalGuild: true },
    );
    if (activeResponse) {
      const body = (await activeResponse.json()) as {
        threads?: Array<Record<string, any>>;
      };
      const activeThreads = Array.isArray(body?.threads) ? body.threads : [];
      const relevant = activeThreads.filter((thread) => {
        if (!thread || typeof thread !== 'object') return false;
        const parentId = thread.parent_id;
        if (typeof parentId !== 'string' || !allowedChannels.has(parentId)) return false;
        if (Number(thread.type) === DISCORD_CHANNEL_TYPE_PRIVATE_THREAD) return false;
        return true;
      });
      relevant.sort((a, b) =>
        compareSnowflakes(
          String(a.last_message_id ?? a.id ?? ''),
          String(b.last_message_id ?? b.id ?? ''),
        ),
      );

      let processedThreads = 0;
      for (const thread of relevant) {
        if (stopped) break;
        const threadId = String(thread.id ?? '');
        if (!threadId) continue;
        const parentId = String(thread.parent_id ?? '');
        const source = sourceByChannel.get(parentId);
        if (!source) continue;
        const uri = `discord:${threadId}`;
        const existing = existingForThread(options.existingThreads, uri, threadId);
        const prevLastMessageId = existingLastMessageId(existing);
        const newLastMessageId =
          thread.last_message_id !== null && thread.last_message_id !== undefined
            ? String(thread.last_message_id) || null
            : null;
        const hasExistingBody = existingHasBody(existing);
        if (
          existing &&
          hasExistingBody &&
          prevLastMessageId !== null &&
          newLastMessageId !== null &&
          prevLastMessageId === newLastMessageId
        ) {
          result.skippedThreads += 1;
          continue;
        }
        if (processedThreads >= maxThreads) break;
        processedThreads += 1;

        const messages: Array<Record<string, any>> = [];
        let after: string | null = prevLastMessageId;
        let messageError = false;
        for (let page = 0; page < maxMessagePages && !stopped; page += 1) {
          const url = new URL(`${apiBase}/channels/${encodeURIComponent(threadId)}/messages`);
          url.searchParams.set('limit', '100');
          if (after) url.searchParams.set('after', after);
          const messagesResponse = await request(url.toString());
          if (!messagesResponse) {
            if (stopped) break;
            continue;
          }
          if (!messagesResponse.ok) {
            messageError = true;
            break;
          }
          const rawMessages = (await messagesResponse.json()) as unknown;
          const pageMessages = Array.isArray(rawMessages)
            ? (rawMessages as Array<Record<string, any>>)
            : [];
          let maxId: string | null = null;
          for (const message of pageMessages) {
            if (!message || typeof message !== 'object') continue;
            const id = String(message.id ?? '');
            if (!id) continue;
            messages.push(message);
            if (maxId === null || compareSnowflakes(id, maxId) > 0) maxId = id;
          }
          if (
            pageMessages.length < 100 ||
            !maxId ||
            maxId === after ||
            (newLastMessageId !== null && maxId === newLastMessageId)
          ) {
            break;
          }
          after = maxId;
        }
        if (stopped) break;
        if (messageError) {
          result.skippedThreads += 1;
          continue;
        }

        messages.sort((a, b) => {
          const byId = compareSnowflakes(String(a.id ?? ''), String(b.id ?? ''));
          if (byId !== 0) return byId;
          return toMs(a.timestamp, 0) - toMs(b.timestamp, 0);
        });

        let opening = messages.find((message) => String(message.id) === threadId) ?? null;
        if (!opening && !hasExistingBody) {
          const openingResponse = await request(
            `${apiBase}/channels/${encodeURIComponent(threadId)}/messages/${encodeURIComponent(threadId)}`,
          );
          if (stopped) break;
          if (openingResponse?.ok) {
            const rawOpening = (await openingResponse.json()) as Record<string, any>;
            if (
              rawOpening &&
              typeof rawOpening === 'object' &&
              String(rawOpening.id) === threadId
            ) {
              opening = rawOpening;
            }
          }
        }

        const runtimeMeta = mergeRuntimeMeta(source.runtimeMeta, channelRuntimeMeta.get(parentId));
        const appliedTags = Array.isArray(thread.applied_tags) ? thread.applied_tags : [];
        const labels = translateTags(appliedTags, runtimeMeta);
        const openingBody = opening
          ? typeof opening.content === 'string'
            ? opening.content
            : ''
          : null;
        const existingBody = existing?.body ?? '';
        const rawBody = openingBody ?? existingBody;
        const body = truncateBodyText(rawBody, maxBodyBytes);

        const openingAuthor = (opening?.author ?? {}) as Record<string, any>;
        const openingUsername =
          typeof openingAuthor.username === 'string' && openingAuthor.username.trim().length > 0
            ? openingAuthor.username.trim()
            : '';
        const openingAuthorHandle =
          openingUsername ||
          (typeof openingAuthor.global_name === 'string' &&
          openingAuthor.global_name.trim().length > 0
            ? openingAuthor.global_name.trim()
            : '');
        const openingAuthorBot = openingAuthor.bot === true || isBotLogin(openingAuthorHandle);
        if (openingAuthorBot) {
          result.skippedThreads += 1;
          continue;
        }

        const createdAt =
          existing?.createdAt !== null && existing?.createdAt !== undefined
            ? Number(existing.createdAt)
            : snowflakeToMs(threadId);
        const lastFetched = messages.length > 0 ? messages[messages.length - 1] : undefined;
        const lastTimestamp = lastFetched
          ? toMs(lastFetched.timestamp, now)
          : opening
            ? toMs(opening.timestamp, now)
            : now;
        const updatedAt = Math.max(createdAt, lastTimestamp);
        const authorHandle =
          openingUsername ||
          existing?.authorHandle ||
          (thread.owner_id ? `discord-user-${String(thread.owner_id)}` : 'discord-user');
        const state =
          thread.thread_metadata && (thread.thread_metadata as Record<string, unknown>).archived
            ? 'archived'
            : 'open';
        const fetchedLastMessageId =
          messages.length > 0 ? String(messages[messages.length - 1]?.id ?? '') : '';
        const lastMessageId =
          fetchedLastMessageId || prevLastMessageId || (opening ? String(opening.id) : threadId);
        const existingMeta = existing?.meta ?? {};
        const newMeta = {
          ...existingMeta,
          last_message_id: lastMessageId,
          guild_id: spaceId,
          applied_tags: appliedTags,
          source_provider: 'discord',
          owner_id: thread.owner_id ?? null,
        };

        const openingAuthorId =
          typeof opening?.author?.id === 'string'
            ? opening.author.id
            : typeof thread.owner_id === 'string'
              ? thread.owner_id
              : null;
        const openingGithubLogin = openingAuthorId
          ? (discordToGithub?.get(openingAuthorId) ?? existing?.authorGithubLogin ?? null)
          : (existing?.authorGithubLogin ?? null);

        threadsByUri.set(uri, {
          uri,
          kind: 'discord_post',
          github_org: source.githubOrg.toLowerCase(),
          repo_full_name: null,
          channel_id: source.channelId,
          external_id: threadId,
          number: null,
          title: String(thread.name ?? existing?.authorHandle ?? threadId),
          body,
          state,
          author_handle: authorHandle,
          author_github_login: openingGithubLogin,
          is_bot: false,
          labels,
          url: `https://discord.com/channels/${spaceId}/${threadId}`,
          meta: newMeta,
          created_at: createdAt,
          updated_at: updatedAt,
          closed_at: null,
        });

        const replies = messages.filter((message) => String(message.id) !== threadId);
        for (const message of replies) {
          const messageId = String(message.id ?? '');
          if (!messageId) continue;
          const author = (message.author ?? {}) as Record<string, any>;
          const authorId = typeof author.id === 'string' ? author.id : null;
          const replyGithubLogin = authorId ? (discordToGithub?.get(authorId) ?? null) : null;
          const replyAuthorHandle =
            (typeof author.username === 'string' && author.username) ||
            (typeof author.global_name === 'string' && author.global_name) ||
            (typeof author.id === 'string' ? `discord-user-${author.id}` : 'discord-user');
          const content = typeof message.content === 'string' ? message.content : '';
          if (author.bot === true || isBotLogin(replyAuthorHandle)) continue;
          const messageCreatedAt = toMs(message.timestamp, now);
          const messageUpdatedAt = toMs(
            message.edited_timestamp ?? message.timestamp,
            messageCreatedAt,
          );
          const commentId = `discord-msg:${messageId}`;
          commentsById.set(commentId, {
            id: commentId,
            thread_uri: uri,
            kind: 'discord_reply',
            author_handle: replyAuthorHandle,
            author_github_login: replyGithubLogin,
            is_bot: false,
            body: truncateBodyText(content, maxBodyBytes),
            url: `https://discord.com/channels/${spaceId}/${threadId}/${messageId}`,
            created_at: messageCreatedAt,
            updated_at: messageUpdatedAt,
          });
        }
      }
    }
  }

  if (stopped) return finalize();

  if (includeArchived) {
    for (const source of sources) {
      if (stopped) break;
      const channelId = String(source.channelId);
      if (!allowedChannels.has(channelId)) continue;
      const archivedResponse = await request(
        `${apiBase}/channels/${encodeURIComponent(channelId)}/threads/archived/public?limit=50`,
      );
      if (!archivedResponse) {
        if (stopped) break;
        continue;
      }
      if (!archivedResponse.ok) {
        // 403 on non-forum channels is harmless; skip sweep.
        continue;
      }
      const archivedBody = (await archivedResponse.json()) as {
        threads?: Array<Record<string, any>>;
      };
      const archivedThreads = Array.isArray(archivedBody?.threads) ? archivedBody.threads : [];
      const runtimeMeta = mergeRuntimeMeta(source.runtimeMeta, channelRuntimeMeta.get(channelId));
      for (const thread of archivedThreads) {
        if (!thread || typeof thread !== 'object') continue;
        if (thread.parent_id && String(thread.parent_id) !== channelId) continue;
        if (Number(thread.type) === DISCORD_CHANNEL_TYPE_PRIVATE_THREAD) continue;
        const threadId = String(thread.id ?? '');
        if (!threadId) continue;
        const uri = `discord:${threadId}`;
        if (threadsByUri.has(uri)) continue;
        const existing = existingForThread(options.existingThreads, uri, threadId);
        const existingMeta = existing?.meta ?? {};
        const existingBody = existing?.body ?? '';
        const hasBody = existingHasBody(existing);
        const authorHandle =
          existing?.authorHandle ||
          (thread.owner_id ? `discord-user-${String(thread.owner_id)}` : 'discord-user');
        const ownerGithubLogin =
          existing?.authorGithubLogin ??
          (thread.owner_id ? (discordToGithub?.get(String(thread.owner_id)) ?? null) : null);
        const isBot = existing?.isBot === true || Number(existing?.isBot ?? 0) === 1;
        const appliedTags = Array.isArray(thread.applied_tags) ? thread.applied_tags : [];
        const labels = translateTags(appliedTags, runtimeMeta);
        const createdAt =
          existing?.createdAt !== null && existing?.createdAt !== undefined
            ? Number(existing.createdAt)
            : snowflakeToMs(threadId);
        const archiveTimestamp = toMsOrNull(thread.thread_metadata?.archive_timestamp) ?? createdAt;
        const meta = {
          ...existingMeta,
          last_message_id: hasBody
            ? thread.last_message_id
              ? String(thread.last_message_id)
              : (existingMeta.last_message_id ?? null)
            : (existingMeta.last_message_id ?? null),
          guild_id: spaceId,
          applied_tags: appliedTags,
          source_provider: 'discord',
          archived: true,
        };
        threadsByUri.set(uri, {
          uri,
          kind: 'discord_post',
          github_org: source.githubOrg.toLowerCase(),
          repo_full_name: null,
          channel_id: source.channelId,
          external_id: threadId,
          number: null,
          title: String(thread.name ?? threadId),
          body: truncateBodyText(existingBody, maxBodyBytes),
          state: 'archived',
          author_handle: authorHandle,
          author_github_login: ownerGithubLogin,
          is_bot: isBot,
          labels,
          url: `https://discord.com/channels/${spaceId}/${threadId}`,
          meta,
          created_at: createdAt,
          updated_at: archiveTimestamp,
          closed_at: null,
        });
      }
    }
  }

  return finalize();
}
