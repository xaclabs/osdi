import { afterEach, describe, expect, it } from 'vitest';
import { runScheduled } from '../src/cron/scheduler';
import { createTestDb } from './helpers/d1';
import { createTestEnv } from './helpers/env';

const cleanups: Array<() => void> = [];
afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()!();
});

const json = (value: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(value), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });

async function seedDiscordSource(db: D1Database, runtimeMeta: Record<string, unknown> = {}) {
  await db
    .prepare(
      `INSERT INTO ingest_sources
        (provider, space_id, channel_id, github_org, name, kind, group_key, runtime_meta_json, updated_at)
       VALUES ('discord', '900', '200', 'acme-core', 'help-and-feedback', 'forum', NULL, ?, ?)`,
    )
    .bind(JSON.stringify(runtimeMeta), Date.now())
    .run();
}

describe('Cron P1 Discord Forum incremental sync', () => {
  it('handles opening post (message.id === thread.id), translates applied_tags, and skips unchanged threads', async () => {
    const { d1, close } = createTestDb();
    cleanups.push(close);
    await seedDiscordSource(d1, { tags_map: { '10': 'Bug', '20': 'Feature' } });
    const env = createTestEnv(d1, { DISCORD_BOT_TOKEN: 'discord-bot-token' });
    const now = Date.parse('2026-06-01T00:05:00.000Z');
    const activeThread = {
      id: '1000',
      parent_id: '200',
      name: 'Feedback thread',
      owner_id: '555',
      last_message_id: '3000',
      applied_tags: ['10', '20'],
      thread_metadata: { archived: false },
    };
    const messages = [
      {
        id: '1000',
        content: 'Opening post body',
        timestamp: '2026-06-01T00:00:00.000Z',
        author: { username: 'alice' },
      },
      {
        id: '3000',
        content: 'Reply body',
        timestamp: '2026-06-01T00:01:00.000Z',
        author: { username: 'bob' },
      },
    ];
    const calls: Array<{ url: string; method: string; auth: string | null }> = [];
    const messageCalls: string[] = [];
    const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.startsWith('https://api.github.com/repos/') && url.endsWith('/.osdi/commits/main')) {
        return new Response(null, { status: 304 });
      }
      const headers = new Headers(init?.headers);
      calls.push({ url, method: init?.method ?? 'GET', auth: headers.get('authorization') });
      if (url === 'https://discord.com/api/v10/guilds/900/roles') {
        return json([{ id: '900', permissions: '1024' }]);
      }
      if (url === 'https://discord.com/api/v10/guilds/900/threads/active') {
        return json({ threads: [activeThread] });
      }
      if (url.startsWith('https://discord.com/api/v10/channels/1000/messages')) {
        messageCalls.push(url);
        return json(messages);
      }
      if (url === 'https://discord.com/api/v10/channels/200') {
        return json({
          id: '200',
          type: 15,
          available_tags: [
            { id: '10', name: 'Bug' },
            { id: '20', name: 'Feature' },
          ],
        });
      }
      if (url.startsWith('https://discord.com/api/v10/channels/200/threads/archived/public')) {
        return json({ threads: [] });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    }) as unknown as typeof fetch;

    const summary = await runScheduled(env, { now, fetchImpl });
    expect(summary.budgetUsed).toBeLessThanOrEqual(35);
    expect(summary.errors).toEqual({});
    expect(summary.tasksRun).toBeGreaterThanOrEqual(2);
    expect(calls.every((call) => call.auth === 'Bot discord-bot-token')).toBe(true);
    expect(calls.some((call) => call.url.includes('/guilds/900/threads/active'))).toBe(true);
    expect(messageCalls).toHaveLength(1);
    expect(messageCalls[0]).not.toContain('after=');

    const thread = await d1
      .prepare('SELECT * FROM threads WHERE uri = ?')
      .bind('discord:1000')
      .first<Record<string, any>>();
    expect(thread).toBeTruthy();
    expect(thread?.kind).toBe('discord_post');
    expect(thread?.title).toBe('Feedback thread');
    expect(thread?.body).toBe('Opening post body');
    expect(thread?.state).toBe('open');
    expect(thread?.channel_id).toBe('200');
    expect(thread?.github_org).toBe('acme-core');
    expect(JSON.parse(thread?.labels_json ?? '[]')).toEqual(['Bug', 'Feature']);
    expect(thread?.comment_count).toBe(1);
    const meta = JSON.parse(thread?.meta_json ?? '{}');
    expect(meta.last_message_id).toBe('3000');

    const comments = await d1
      .prepare('SELECT * FROM thread_comments WHERE thread_uri = ? ORDER BY id')
      .bind('discord:1000')
      .all<Record<string, any>>();
    expect(comments.results).toHaveLength(1);
    expect(comments.results[0].id).toBe('discord-msg:3000');
    expect(comments.results[0].kind).toBe('discord_reply');
    expect(comments.results[0].body).toBe('Reply body');
    expect(comments.results[0].author_handle).toBe('bob');
    // Opening post must NOT be duplicated into thread_comments.
    expect(
      (
        await d1
          .prepare("SELECT COUNT(*) AS c FROM thread_comments WHERE id = 'discord-msg:1000'")
          .first<{ c: number }>()
      )?.c,
    ).toBe(0);

    // Hourly metadata refresh also populated runtime_meta_json available_tags/tags_map.
    const source = await d1
      .prepare(
        "SELECT runtime_meta_json FROM ingest_sources WHERE provider = 'discord' AND channel_id = '200'",
      )
      .first<{ runtime_meta_json: string }>();
    const runtimeMeta = JSON.parse(source!.runtime_meta_json);
    expect(runtimeMeta).toEqual({ tags_map: { '10': 'Bug', '20': 'Feature' } });

    // Second active sync with unchanged last_message_id performs zero message fetches.
    const now2 = now + 3 * 60_000 + 5000;
    const summary2 = await runScheduled(env, { now: now2, fetchImpl });
    expect(summary2.errors).toEqual({});
    expect(messageCalls).toHaveLength(1);
    const thread2 = await d1
      .prepare('SELECT body, comment_count, meta_json FROM threads WHERE uri = ?')
      .bind('discord:1000')
      .first<Record<string, any>>();
    expect(thread2?.body).toBe('Opening post body');
    expect(thread2?.comment_count).toBe(1);
    expect(JSON.parse(thread2!.meta_json).last_message_id).toBe('3000');
  });

  it('incrementally fetches replies with after=prev_last_message_id without overwriting existing opening body', async () => {
    const { d1, close } = createTestDb();
    cleanups.push(close);
    await seedDiscordSource(d1, { tags_map: { '10': 'Bug' } });
    const env = createTestEnv(d1, { DISCORD_BOT_TOKEN: 'discord-bot-token' });
    const now = Date.parse('2026-06-02T00:05:00.000Z');
    await d1
      .prepare(
        `INSERT INTO threads
          (uri, kind, github_org, repo_full_name, channel_id, external_id, number, title, body, state,
           author_handle, author_github_login, is_bot, labels_json, comment_count, url, meta_json,
           content_hash, created_at, updated_at, closed_at)
         VALUES ('discord:1000', 'discord_post', 'acme-core', NULL, '200', '1000', NULL,
                 'Feedback thread', 'Existing opening body', 'open', 'alice', NULL, 0, '["Bug"]', 0,
                 'https://discord.com/channels/900/1000', '{"last_message_id":"1500"}', 'old-hash', ?, ?, NULL)`,
      )
      .bind(now - 3600_000, now - 3600_000)
      .run();
    const messageCalls: string[] = [];
    const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
      void init;
      const url = String(input);
      if (url.startsWith('https://api.github.com/repos/') && url.endsWith('/.osdi/commits/main')) {
        return new Response(null, { status: 304 });
      }
      if (url === 'https://discord.com/api/v10/guilds/900/roles') {
        return json([{ id: '900', permissions: '1024' }]);
      }
      if (url === 'https://discord.com/api/v10/guilds/900/threads/active') {
        return json({
          threads: [
            {
              id: '1000',
              parent_id: '200',
              name: 'Feedback thread updated',
              owner_id: '555',
              last_message_id: '3000',
              applied_tags: ['10'],
              thread_metadata: { archived: false },
            },
          ],
        });
      }
      if (url.startsWith('https://discord.com/api/v10/channels/1000/messages')) {
        messageCalls.push(url);
        return json([
          {
            id: '3000',
            content: 'Incremental reply',
            timestamp: '2026-06-02T00:00:00.000Z',
            author: { username: 'carol' },
          },
        ]);
      }
      if (url === 'https://discord.com/api/v10/channels/200') {
        return json({ id: '200', type: 15, available_tags: [] });
      }
      if (url.startsWith('https://discord.com/api/v10/channels/200/threads/archived/public')) {
        return json({ threads: [] });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    }) as unknown as typeof fetch;

    const summary = await runScheduled(env, { now, fetchImpl });
    expect(summary.errors).toEqual({});
    expect(messageCalls).toHaveLength(1);
    expect(messageCalls[0]).toContain('after=1500');
    const thread = await d1
      .prepare(
        'SELECT title, body, labels_json, meta_json, comment_count FROM threads WHERE uri = ?',
      )
      .bind('discord:1000')
      .first<Record<string, any>>();
    expect(thread?.body).toBe('Existing opening body');
    expect(thread?.title).toBe('Feedback thread updated');
    expect(JSON.parse(thread?.labels_json ?? '[]')).toEqual(['Bug']);
    expect(JSON.parse(thread?.meta_json ?? '{}').last_message_id).toBe('3000');
    const comments = await d1
      .prepare('SELECT id, body FROM thread_comments WHERE thread_uri = ?')
      .bind('discord:1000')
      .all<{ id: string; body: string }>();
    expect(comments.results).toEqual([{ id: 'discord-msg:3000', body: 'Incremental reply' }]);
  });

  it('hourly refresh updates available_tags and sweeps archived public threads', async () => {
    const { d1, close } = createTestDb();
    cleanups.push(close);
    await seedDiscordSource(d1, {});
    const env = createTestEnv(d1, { DISCORD_BOT_TOKEN: 'discord-bot-token' });
    const now = Date.parse('2026-06-03T00:05:00.000Z');
    const fetchImpl = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith('https://api.github.com/repos/') && url.endsWith('/.osdi/commits/main')) {
        return new Response(null, { status: 304 });
      }
      if (url === 'https://discord.com/api/v10/guilds/900/roles') {
        return json([{ id: '900', permissions: '1024' }]);
      }
      if (url === 'https://discord.com/api/v10/guilds/900/threads/active') {
        return json({ threads: [] });
      }
      if (url === 'https://discord.com/api/v10/channels/200') {
        return json({ id: '200', type: 15, available_tags: [{ id: '10', name: 'Bug' }] });
      }
      if (url.startsWith('https://discord.com/api/v10/channels/200/threads/archived/public')) {
        return json({
          threads: [
            {
              id: '999',
              parent_id: '200',
              name: 'Old archived thread',
              owner_id: '555',
              last_message_id: '999',
              applied_tags: ['10'],
              thread_metadata: { archived: true, archive_timestamp: '2026-01-01T00:00:00.000Z' },
            },
          ],
        });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    }) as unknown as typeof fetch;

    const summary = await runScheduled(env, { now, fetchImpl });
    expect(summary.errors).toEqual({});
    const source = await d1
      .prepare(
        "SELECT runtime_meta_json FROM ingest_sources WHERE provider = 'discord' AND channel_id = '200'",
      )
      .first<{ runtime_meta_json: string }>();
    const runtimeMeta = JSON.parse(source!.runtime_meta_json);
    expect(runtimeMeta.tags_map).toEqual({ '10': 'Bug' });

    const archived = await d1
      .prepare('SELECT * FROM threads WHERE uri = ?')
      .bind('discord:999')
      .first<Record<string, any>>();
    expect(archived?.state).toBe('archived');
    expect(archived?.title).toBe('Old archived thread');
    expect(JSON.parse(archived?.labels_json ?? '[]')).toEqual(['Bug']);
    expect(JSON.parse(archived?.meta_json ?? '{}')).toMatchObject({
      archived: true,
      last_message_id: null,
    });
  });
  it('preserves the opening post for >100-message threads via direct message fetch and advances last_message_id only to fetched messages', async () => {
    const { d1, close } = createTestDb();
    cleanups.push(close);
    await seedDiscordSource(d1, { tags_map: {} });
    const env = createTestEnv(d1, { DISCORD_BOT_TOKEN: 'discord-bot-token' });
    const now = Date.parse('2026-06-04T00:05:00.000Z');
    const activeThread = {
      id: '4000',
      parent_id: '200',
      name: 'Huge thread',
      owner_id: '555',
      last_message_id: '12000',
      applied_tags: [],
      thread_metadata: { archived: false },
    };
    const replies = Array.from({ length: 100 }, (_, index) => ({
      id: String(9001 + index),
      content: `Reply ${index}`,
      timestamp: new Date(Date.parse('2026-06-04T00:00:00.000Z') + index * 1000).toISOString(),
      author: { username: 'bob' },
    }));
    const directOpeningCalls: string[] = [];
    const fetchImpl = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith('https://api.github.com/repos/') && url.endsWith('/.osdi/commits/main')) {
        return new Response(null, { status: 304 });
      }
      if (url === 'https://discord.com/api/v10/guilds/900/roles') {
        return json([{ id: '900', permissions: '1024' }]);
      }
      if (url === 'https://discord.com/api/v10/guilds/900/threads/active') {
        return json({ threads: [activeThread] });
      }
      if (url === 'https://discord.com/api/v10/channels/4000/messages/4000') {
        directOpeningCalls.push(url);
        return json({
          id: '4000',
          content: 'Original opening post body',
          timestamp: '2026-06-03T23:00:00.000Z',
          author: { username: 'alice' },
        });
      }
      if (url.startsWith('https://discord.com/api/v10/channels/4000/messages')) {
        if (url.includes('after=')) return json([]);
        return json(replies);
      }
      if (url === 'https://discord.com/api/v10/channels/200') {
        return json({ id: '200', type: 15, available_tags: [] });
      }
      if (url.startsWith('https://discord.com/api/v10/channels/200/threads/archived/public')) {
        return json({ threads: [] });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    }) as unknown as typeof fetch;

    const summary = await runScheduled(env, { now, fetchImpl });
    expect(summary.errors).toEqual({});
    expect(directOpeningCalls).toHaveLength(1);
    const thread = await d1
      .prepare('SELECT body, meta_json, comment_count FROM threads WHERE uri = ?')
      .bind('discord:4000')
      .first<{ body: string; meta_json: string; comment_count: number }>();
    expect(thread?.body).toBe('Original opening post body');
    expect(thread?.comment_count).toBe(100);
    const meta = JSON.parse(thread!.meta_json) as { last_message_id: string };
    // Must be the last actually fetched reply (9100), never the unfetched metadata marker (12000).
    expect(meta.last_message_id).toBe('9100');
  });

  it('does not overwrite existing real author_handle/is_bot when sweeping archived threads', async () => {
    const { d1, close } = createTestDb();
    cleanups.push(close);
    await seedDiscordSource(d1, {});
    const env = createTestEnv(d1, { DISCORD_BOT_TOKEN: 'discord-bot-token' });
    const now = Date.parse('2026-06-05T00:05:00.000Z');
    await d1
      .prepare(
        `INSERT INTO threads
          (uri, kind, github_org, repo_full_name, channel_id, external_id, number, title, body, state,
           author_handle, author_github_login, is_bot, labels_json, comment_count, url, meta_json,
           content_hash, created_at, updated_at, closed_at)
         VALUES ('discord:999', 'discord_post', 'acme-core', NULL, '200', '999', NULL,
                 'Old archived thread', 'Real opening body', 'archived', 'RealUser', NULL, 1, '[]', 0,
                 'https://discord.com/channels/900/999', '{"last_message_id":"999"}', 'old-hash', 1000, 1000, NULL)`,
      )
      .run();
    const fetchImpl = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith('https://api.github.com/repos/') && url.endsWith('/.osdi/commits/main')) {
        return new Response(null, { status: 304 });
      }
      if (url === 'https://discord.com/api/v10/guilds/900/roles') {
        return json([{ id: '900', permissions: '1024' }]);
      }
      if (url === 'https://discord.com/api/v10/guilds/900/threads/active')
        return json({ threads: [] });
      if (url === 'https://discord.com/api/v10/channels/200') {
        return json({ id: '200', type: 15, available_tags: [] });
      }
      if (url.startsWith('https://discord.com/api/v10/channels/200/threads/archived/public')) {
        return json({
          threads: [
            {
              id: '999',
              parent_id: '200',
              name: 'Old archived thread',
              owner_id: '555',
              last_message_id: '999',
              applied_tags: [],
              thread_metadata: { archived: true, archive_timestamp: '2026-01-01T00:00:00.000Z' },
            },
          ],
        });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    }) as unknown as typeof fetch;

    const summary = await runScheduled(env, { now, fetchImpl });
    expect(summary.errors).toEqual({});
    const archived = await d1
      .prepare('SELECT author_handle, is_bot, body FROM threads WHERE uri = ?')
      .bind('discord:999')
      .first<{ author_handle: string; is_bot: number; body: string }>();
    expect(archived?.author_handle).toBe('RealUser');
    expect(archived?.is_bot).toBe(1);
    expect(archived?.body).toBe('Real opening body');
  });

  it('drops bot-authored Discord threads and bot replies at ingest', async () => {
    const { d1, close } = createTestDb();
    cleanups.push(close);
    await seedDiscordSource(d1, { tags_map: {} });
    const env = createTestEnv(d1, { DISCORD_BOT_TOKEN: 'discord-bot-token' });
    const now = Date.parse('2026-06-06T00:05:00.000Z');
    const activeThreads = [
      {
        id: '1001',
        parent_id: '200',
        name: 'Bot thread',
        owner_id: '900',
        last_message_id: '1001',
        applied_tags: [],
        thread_metadata: { archived: false },
      },
      {
        id: '1005',
        parent_id: '200',
        name: 'Human thread',
        owner_id: '555',
        last_message_id: '1008',
        applied_tags: [],
        thread_metadata: { archived: false },
      },
    ];
    const fetchImpl = (async (input: RequestInfo | URL) => {
      const url = String(input);
      const parsed = new URL(url);
      if (url.startsWith('https://api.github.com/repos/') && url.endsWith('/.osdi/commits/main')) {
        return new Response(null, { status: 304 });
      }
      if (url === 'https://discord.com/api/v10/guilds/900/roles') {
        return json([{ id: '900', permissions: '1024' }]);
      }
      if (url === 'https://discord.com/api/v10/guilds/900/threads/active') {
        return json({ threads: activeThreads });
      }
      if (parsed.pathname === '/api/v10/channels/1001/messages') {
        return json([
          {
            id: '1001',
            content: 'Bot opening post',
            timestamp: '2026-06-06T00:00:00.000Z',
            author: { id: '900', username: 'helper-bot', bot: true },
          },
        ]);
      }
      if (parsed.pathname === '/api/v10/channels/1005/messages') {
        return json([
          {
            id: '1005',
            content: 'Human opening post',
            timestamp: '2026-06-06T00:00:00.000Z',
            author: { id: '555', username: 'alice', bot: false },
          },
          {
            id: '1006',
            content: 'Human reply',
            timestamp: '2026-06-06T00:01:00.000Z',
            author: { id: '556', username: 'bob', bot: false },
          },
          {
            id: '1007',
            content: 'Bot reply',
            timestamp: '2026-06-06T00:02:00.000Z',
            author: { id: '901', username: 'ci', bot: true },
          },
          {
            id: '1008',
            content: 'Bot login reply',
            timestamp: '2026-06-06T00:03:00.000Z',
            author: { id: '902', username: 'release[bot]', bot: false },
          },
        ]);
      }
      if (url === 'https://discord.com/api/v10/channels/200') {
        return json({ id: '200', type: 15, available_tags: [] });
      }
      if (url.startsWith('https://discord.com/api/v10/channels/200/threads/archived/public')) {
        return json({ threads: [] });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    }) as unknown as typeof fetch;

    const summary = await runScheduled(env, { now, fetchImpl });
    expect(summary.errors).toEqual({});
    const threads = await d1
      .prepare('SELECT uri, title, comment_count FROM threads ORDER BY uri')
      .all<{ uri: string; title: string; comment_count: number }>();
    expect(threads.results).toEqual([
      { uri: 'discord:1005', title: 'Human thread', comment_count: 1 },
    ]);
    const comments = await d1
      .prepare('SELECT id, body, author_handle FROM thread_comments ORDER BY id')
      .all<{ id: string; body: string; author_handle: string }>();
    expect(comments.results).toEqual([
      { id: 'discord-msg:1006', body: 'Human reply', author_handle: 'bob' },
    ]);
  });
});
