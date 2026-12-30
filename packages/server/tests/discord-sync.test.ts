import { describe, expect, it } from 'vitest';
import {
  assertPublicDiscordChannel,
  DISCORD_CHANNEL_TYPE_GUILD_FORUM,
  DISCORD_OVERWRITE_MEMBER,
  DISCORD_OVERWRITE_ROLE,
  DiscordSyncHttpError,
  fetchDiscordSyncBatch,
  isPublicDiscordChannel,
  isPublicForumChannel,
} from '../src';

const json = (value: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(value), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });

describe('Discord public-channel guardrail helpers', () => {
  it('evaluates @everyone base permissions and role overwrites with deny precedence', () => {
    const guildId = '900';
    const view = 1n << 10n;
    expect(isPublicDiscordChannel(guildId, { id: '200', permission_overwrites: [] }, view)).toBe(
      true,
    );
    expect(isPublicDiscordChannel(guildId, { id: '200', permission_overwrites: [] }, 0n)).toBe(
      false,
    );
    expect(
      isPublicDiscordChannel(
        guildId,
        {
          id: '200',
          permission_overwrites: [
            { id: guildId, type: DISCORD_OVERWRITE_ROLE, allow: '0', deny: String(view) },
          ],
        },
        view,
      ),
    ).toBe(false);
    expect(
      isPublicDiscordChannel(
        guildId,
        {
          id: '200',
          permission_overwrites: [
            {
              id: guildId,
              type: DISCORD_OVERWRITE_ROLE,
              allow: String(view),
              deny: String(view),
            },
          ],
        },
        view,
      ),
    ).toBe(false);
    expect(
      isPublicDiscordChannel(
        guildId,
        {
          id: '200',
          permission_overwrites: [{ id: guildId, allow: String(view), deny: '0' }],
        },
        0n,
      ),
    ).toBe(true);
    // Member overwrites do not hide the channel from @everyone.
    expect(
      isPublicDiscordChannel(
        guildId,
        {
          id: '200',
          permission_overwrites: [
            { id: 'user-1', type: DISCORD_OVERWRITE_MEMBER, allow: '0', deny: String(view) },
          ],
        },
        view,
      ),
    ).toBe(true);
    expect(() =>
      assertPublicDiscordChannel(guildId, { id: '200', permission_overwrites: [] }, 0n),
    ).toThrow(DiscordSyncHttpError);
  });

  it('requires channel type 15 (Guild Forum) in addition to public visibility', () => {
    const guildId = '900';
    const view = 1n << 10n;
    expect(
      isPublicForumChannel(
        guildId,
        { id: '200', type: DISCORD_CHANNEL_TYPE_GUILD_FORUM, permission_overwrites: [] },
        view,
      ),
    ).toBe(true);
    expect(
      isPublicForumChannel(guildId, { id: '200', type: 0, permission_overwrites: [] }, view),
    ).toBe(false);
    expect(
      isPublicForumChannel(
        guildId,
        { id: '200', type: DISCORD_CHANNEL_TYPE_GUILD_FORUM, permission_overwrites: [] },
        0n,
      ),
    ).toBe(false);
  });
});

describe('fetchDiscordSyncBatch canonical read-only sync engine', () => {
  it('enforces the public Forum guardrail, records skipped channels, and emits normalized payloads', async () => {
    const requests: string[] = [];
    const fetchImpl = (async (input: RequestInfo | URL) => {
      const url = String(input);
      requests.push(url);
      if (url === 'https://discord.com/api/v10/guilds/900/roles') {
        return json([{ id: '900', permissions: String(1n << 10n) }]);
      }
      if (url === 'https://discord.com/api/v10/channels/ch-forum') {
        return json({
          id: 'ch-forum',
          type: 15,
          available_tags: [{ id: '1', name: 'Help' }],
          permission_overwrites: [],
        });
      }
      if (url === 'https://discord.com/api/v10/channels/ch-text') {
        return json({ id: 'ch-text', type: 0, permission_overwrites: [] });
      }
      if (url === 'https://discord.com/api/v10/channels/ch-private') {
        return json({
          id: 'ch-private',
          type: 15,
          permission_overwrites: [{ id: '900', type: 0, allow: '0', deny: String(1n << 10n) }],
        });
      }
      if (url === 'https://discord.com/api/v10/channels/ch-403') {
        return json({ message: 'Missing Access' }, 403);
      }
      if (url === 'https://discord.com/api/v10/guilds/900/threads/active') {
        return json({
          threads: [
            {
              id: '1000',
              parent_id: 'ch-forum',
              name: 'Forum question',
              owner_id: '555',
              last_message_id: '2000',
              applied_tags: ['1'],
              thread_metadata: { archived: false },
            },
            {
              id: '1001',
              parent_id: 'ch-forum',
              type: 12,
              name: 'Private thread',
              owner_id: '555',
              last_message_id: '2001',
              applied_tags: [],
              thread_metadata: { archived: false },
            },
            {
              id: '1002',
              parent_id: 'ch-text',
              name: 'Text-channel thread',
              owner_id: '555',
              last_message_id: '2002',
              applied_tags: [],
              thread_metadata: { archived: false },
            },
          ],
        });
      }
      if (url === 'https://discord.com/api/v10/channels/1000/messages?limit=100') {
        return json([
          {
            id: '1000',
            content: 'Opening post',
            timestamp: '2026-06-01T00:00:00.000Z',
            author: { id: '555', username: 'alice' },
          },
          {
            id: '2000',
            content: 'Human reply',
            timestamp: '2026-06-01T00:01:00.000Z',
            author: { id: '556', username: 'bob' },
          },
          {
            id: '1999',
            content: 'Bot reply',
            timestamp: '2026-06-01T00:02:00.000Z',
            author: { id: '999', username: 'helper-bot', bot: true },
          },
          {
            id: '1998',
            content: 'Bot login reply',
            timestamp: '2026-06-01T00:03:00.000Z',
            author: { id: '998', username: 'ci[bot]', bot: false },
          },
        ]);
      }
      throw new Error(`Unexpected fetch: ${url}`);
    }) as unknown as typeof fetch;

    const batch = await fetchDiscordSyncBatch({
      spaceId: '900',
      token: 'bot-token',
      sources: [
        { channelId: 'ch-forum', githubOrg: 'Acme-Core', name: 'help' },
        { channelId: 'ch-text', githubOrg: 'acme-core', name: 'general' },
        { channelId: 'ch-private', githubOrg: 'acme-core', name: 'private-forum' },
        { channelId: 'ch-403', githubOrg: 'acme-core', name: 'forbidden' },
      ],
      discordToGithub: new Map([
        ['555', 'alice'],
        ['556', 'bob'],
      ]),
      fetchImpl,
      now: Date.parse('2026-06-01T01:00:00.000Z'),
    });

    expect(batch.skippedChannels).toEqual([
      { channelId: 'ch-text', reason: 'not_forum' },
      { channelId: 'ch-private', reason: 'not_public' },
      { channelId: 'ch-403', reason: 'http_error', status: 403 },
    ]);
    expect(batch.channelMetaUpdates).toEqual([
      {
        spaceId: '900',
        channelId: 'ch-forum',
        runtimeMeta: { tags_map: { '1': 'Help' } },
      },
    ]);
    expect(requests.some((url) => url.includes('/channels/1001/messages'))).toBe(false);
    expect(requests.some((url) => url.includes('/channels/1002/messages'))).toBe(false);
    expect(batch.threads).toHaveLength(1);
    const thread = batch.threads[0];
    expect(thread).toMatchObject({
      uri: 'discord:1000',
      kind: 'discord_post',
      github_org: 'acme-core',
      repo_full_name: null,
      channel_id: 'ch-forum',
      external_id: '1000',
      number: null,
      title: 'Forum question',
      body: 'Opening post',
      state: 'open',
      author_handle: 'alice',
      author_github_login: 'alice',
      is_bot: false,
      labels: ['Help'],
      url: 'https://discord.com/channels/900/1000',
      closed_at: null,
    });
    expect(thread.meta).toMatchObject({
      last_message_id: '2000',
      guild_id: '900',
      applied_tags: ['1'],
      source_provider: 'discord',
      owner_id: '555',
    });
    expect(batch.comments).toEqual([
      expect.objectContaining({
        id: 'discord-msg:2000',
        thread_uri: 'discord:1000',
        kind: 'discord_reply',
        author_handle: 'bob',
        author_github_login: 'bob',
        is_bot: false,
        body: 'Human reply',
        url: 'https://discord.com/channels/900/1000/2000',
      }),
    ]);
  });

  it('treats guild 401/403 errors as fatal DiscordSyncHttpError', async () => {
    const fetchImpl = (async () =>
      json({ message: '401: Unauthorized' }, 401)) as unknown as typeof fetch;
    await expect(
      fetchDiscordSyncBatch({
        spaceId: '900',
        token: 'bad-token',
        sources: [{ channelId: 'ch-forum', githubOrg: 'acme-core' }],
        fetchImpl,
      }),
    ).rejects.toMatchObject({ name: 'DiscordSyncHttpError', status: 401 });
  });

  it('paginates new replies with after= and respects maxMessagePagesPerThread', async () => {
    const messageRequests: string[] = [];
    const fetchImpl = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === 'https://discord.com/api/v10/guilds/900/roles') {
        return json([{ id: '900', permissions: '1024' }]);
      }
      if (url === 'https://discord.com/api/v10/channels/ch-forum') {
        return json({ id: 'ch-forum', type: 15, available_tags: [] });
      }
      if (url === 'https://discord.com/api/v10/guilds/900/threads/active') {
        return json({
          threads: [
            {
              id: '1000',
              parent_id: 'ch-forum',
              name: 'Paged thread',
              owner_id: '555',
              last_message_id: '2300',
              applied_tags: [],
              thread_metadata: { archived: false },
            },
            {
              id: '1001',
              parent_id: 'ch-forum',
              name: 'Unchanged thread',
              owner_id: '555',
              last_message_id: '3000',
              applied_tags: [],
              thread_metadata: { archived: false },
            },
          ],
        });
      }
      if (url.startsWith('https://discord.com/api/v10/channels/1001/messages')) {
        return json([]);
      }
      if (url.startsWith('https://discord.com/api/v10/channels/1000/messages')) {
        messageRequests.push(url);
        const parsed = new URL(url);
        const after = parsed.searchParams.get('after');
        const start = after === '2100' ? 2101 : after === '1500' ? 2001 : 1;
        return json(
          Array.from({ length: 100 }, (_, index) => ({
            id: String(start + index),
            content: `Reply ${start + index}`,
            timestamp: '2026-06-02T00:00:00.000Z',
            author: { id: '556', username: 'bob' },
          })),
        );
      }
      throw new Error(`Unexpected fetch: ${url}`);
    }) as unknown as typeof fetch;

    const batch = await fetchDiscordSyncBatch({
      spaceId: '900',
      token: 'bot-token',
      sources: [{ channelId: 'ch-forum', githubOrg: 'acme-core' }],
      existingThreads: new Map([
        [
          'discord:1000',
          {
            lastMessageId: '1500',
            hasBody: true,
            body: 'Existing opening body',
            authorHandle: 'alice',
            authorGithubLogin: 'alice',
            createdAt: 1000,
          },
        ],
        [
          'discord:1001',
          {
            lastMessageId: '3000',
            hasBody: true,
            body: 'Already synced',
          },
        ],
      ]),
      maxMessagePagesPerThread: 2,
      fetchImpl,
      now: Date.parse('2026-06-02T01:00:00.000Z'),
    });

    expect(messageRequests).toEqual([
      'https://discord.com/api/v10/channels/1000/messages?limit=100&after=1500',
      'https://discord.com/api/v10/channels/1000/messages?limit=100&after=2100',
    ]);
    expect(batch.skippedThreads).toBe(1);
    expect(batch.threads).toHaveLength(1);
    expect(batch.threads[0].body).toBe('Existing opening body');
    expect(batch.threads[0].author_github_login).toBe('alice');
    expect(batch.threads[0].meta).toMatchObject({ last_message_id: '2200' });
    expect(batch.comments).toHaveLength(200);
    expect(batch.comments[0].id).toBe('discord-msg:2001');
    expect(batch.comments[199].id).toBe('discord-msg:2200');
  });

  it('handles 429 rate limits gracefully and stops further requests', async () => {
    const requests: string[] = [];
    const fetchImpl = (async (input: RequestInfo | URL) => {
      const url = String(input);
      requests.push(url);
      if (url === 'https://discord.com/api/v10/guilds/900/roles') {
        return json([{ id: '900', permissions: '1024' }]);
      }
      if (url === 'https://discord.com/api/v10/channels/ch-forum') {
        return json({ id: 'ch-forum', type: 15, available_tags: [] });
      }
      if (url === 'https://discord.com/api/v10/guilds/900/threads/active') {
        return json({
          threads: [
            {
              id: '1000',
              parent_id: 'ch-forum',
              name: 'Rate limited thread',
              owner_id: '555',
              last_message_id: '2000',
              applied_tags: [],
              thread_metadata: { archived: false },
            },
          ],
        });
      }
      if (url.startsWith('https://discord.com/api/v10/channels/1000/messages')) {
        return json({ message: 'You are being rate limited.', retry_after: 1.5 }, 429);
      }
      throw new Error(`Unexpected fetch: ${url}`);
    }) as unknown as typeof fetch;

    const batch = await fetchDiscordSyncBatch({
      spaceId: '900',
      token: 'bot-token',
      sources: [{ channelId: 'ch-forum', githubOrg: 'acme-core' }],
      fetchImpl,
      now: Date.parse('2026-06-03T01:00:00.000Z'),
    });

    expect(batch.rateLimited).toBe(true);
    expect(batch.retryAfterMs).toBe(1500);
    expect(batch.threads).toEqual([]);
    expect(batch.comments).toEqual([]);
    expect(requests).toHaveLength(4);
    expect(requests[requests.length - 1]).toContain('/channels/1000/messages');
  });

  it('reads Retry-After header on guild rate limits', async () => {
    const fetchImpl = (async () =>
      json({ message: 'rate limited' }, 429, { 'retry-after': '2' })) as unknown as typeof fetch;
    const batch = await fetchDiscordSyncBatch({
      spaceId: '900',
      token: 'bot-token',
      sources: [{ channelId: 'ch-forum', githubOrg: 'acme-core' }],
      fetchImpl,
    });
    expect(batch.rateLimited).toBe(true);
    expect(batch.retryAfterMs).toBe(2000);
    expect(batch.budgetExhausted).toBe(false);
  });

  it('sweeps archived public threads preserving existing body, last_message_id, and authorship', async () => {
    const requests: string[] = [];
    const fetchImpl = (async (input: RequestInfo | URL) => {
      const url = String(input);
      requests.push(url);
      if (url === 'https://discord.com/api/v10/guilds/900/roles') {
        return json([{ id: '900', permissions: '1024' }]);
      }
      if (url === 'https://discord.com/api/v10/channels/ch-forum') {
        return json({
          id: 'ch-forum',
          type: 15,
          available_tags: [{ id: '7', name: 'Guide' }],
          permission_overwrites: [],
        });
      }
      if (
        url === 'https://discord.com/api/v10/channels/ch-forum/threads/archived/public?limit=50'
      ) {
        return json({
          threads: [
            {
              id: '9001',
              parent_id: 'ch-forum',
              name: 'Old archived thread',
              owner_id: '555',
              last_message_id: '999',
              applied_tags: ['7'],
              thread_metadata: {
                archived: true,
                archive_timestamp: '2026-01-01T00:00:00.000Z',
              },
            },
            {
              id: '9002',
              parent_id: 'ch-forum',
              name: 'New archived thread',
              owner_id: '555',
              last_message_id: '888',
              applied_tags: [],
              thread_metadata: {
                archived: true,
                archive_timestamp: '2026-01-02T00:00:00.000Z',
              },
            },
          ],
        });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    }) as unknown as typeof fetch;

    const batch = await fetchDiscordSyncBatch({
      spaceId: '900',
      token: 'bot-token',
      sources: [{ channelId: 'ch-forum', githubOrg: 'acme-core' }],
      discordToGithub: new Map([['555', 'alice']]),
      existingThreads: new Map([
        [
          'discord:9001',
          {
            hasBody: true,
            body: 'Existing open body',
            authorHandle: 'RealUser',
            authorGithubLogin: 'dave',
            createdAt: 123,
            isBot: 1,
            meta: { last_message_id: '777', custom: 'keep' },
          },
        ],
      ]),
      includeArchived: true,
      includeActive: false,
      fetchImpl,
      now: Date.parse('2026-06-04T01:00:00.000Z'),
    });

    expect(requests.some((url) => url.includes('/threads/active'))).toBe(false);
    expect(batch.channelMetaUpdates).toEqual([
      {
        spaceId: '900',
        channelId: 'ch-forum',
        runtimeMeta: { tags_map: { '7': 'Guide' } },
      },
    ]);
    expect(batch.threads).toHaveLength(2);
    const preserved = batch.threads.find((thread) => thread.uri === 'discord:9001')!;
    expect(preserved).toMatchObject({
      kind: 'discord_post',
      state: 'archived',
      body: 'Existing open body',
      author_handle: 'RealUser',
      author_github_login: 'dave',
      is_bot: true,
      labels: ['Guide'],
      created_at: 123,
    });
    expect(preserved.meta).toMatchObject({
      last_message_id: '999',
      guild_id: '900',
      applied_tags: ['7'],
      source_provider: 'discord',
      archived: true,
      custom: 'keep',
    });

    const fresh = batch.threads.find((thread) => thread.uri === 'discord:9002')!;
    expect(fresh).toMatchObject({
      state: 'archived',
      body: '',
      author_handle: 'discord-user-555',
      author_github_login: 'alice',
      is_bot: false,
      labels: [],
    });
    expect(fresh.meta).toMatchObject({
      last_message_id: null,
      guild_id: '900',
      archived: true,
    });
  });

  it('reports budget exhaustion without dropping previously emitted threads', async () => {
    let call = 0;
    const fetchImpl = (async (input: RequestInfo | URL) => {
      const url = String(input);
      call += 1;
      if (url === 'https://discord.com/api/v10/guilds/900/roles') {
        return json([{ id: '900', permissions: '1024' }]);
      }
      if (url === 'https://discord.com/api/v10/channels/ch-forum') {
        return json({ id: 'ch-forum', type: 15, available_tags: [] });
      }
      if (url === 'https://discord.com/api/v10/guilds/900/threads/active') {
        return json({
          threads: [
            {
              id: '1000',
              parent_id: 'ch-forum',
              name: 'Budget thread',
              owner_id: '555',
              last_message_id: '1000',
              applied_tags: [],
              thread_metadata: { archived: false },
            },
          ],
        });
      }
      const error = new Error('Cron subrequest budget exhausted');
      error.name = 'BudgetExhaustedError';
      throw error;
    }) as unknown as typeof fetch;

    const batch = await fetchDiscordSyncBatch({
      spaceId: '900',
      token: 'bot-token',
      sources: [{ channelId: 'ch-forum', githubOrg: 'acme-core' }],
      fetchImpl,
    });
    expect(call).toBe(4);
    expect(batch.budgetExhausted).toBe(true);
    expect(batch.threads).toEqual([]);
  });
});
