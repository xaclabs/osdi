import { afterEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app';
import { createTestDb } from './helpers/d1';
import { createTestEnv } from './helpers/env';

const cleanups: Array<() => void> = [];
afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()!();
});

async function seedThread(
  db: D1Database,
  row: {
    uri: string;
    kind?: string;
    github_org?: string;
    repo_full_name?: string | null;
    title: string;
    body?: string;
    state?: string;
    author_handle?: string;
    author_github_login?: string | null;
    labels_json?: string;
    created_at?: number;
    updated_at?: number;
    number?: number;
  },
) {
  const now = Date.now();
  await db
    .prepare(
      `INSERT INTO threads
        (uri, kind, github_org, repo_full_name, channel_id, external_id, number, title, body, state,
         author_handle, author_github_login, is_bot, labels_json, comment_count, url, meta_json,
         content_hash, created_at, updated_at, closed_at)
       VALUES (?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, 0, ?, 0, ?, NULL, 'seed', ?, ?, NULL)`,
    )
    .bind(
      row.uri,
      row.kind ?? 'issue',
      row.github_org ?? 'acme-core',
      row.repo_full_name ?? 'acme-core/engine',
      row.uri,
      row.number ?? 1,
      row.title,
      row.body ?? '',
      row.state ?? 'open',
      row.author_handle ?? 'alice',
      row.author_github_login ?? 'alice',
      row.labels_json ?? '[]',
      `https://github.com/${row.repo_full_name ?? 'acme-core/engine'}/issues/${row.number ?? 1}`,
      row.created_at ?? now,
      row.updated_at ?? now,
    )
    .run();
}

describe('D1 migration schema + SQLite FTS5 trigram triggers', () => {
  it('creates all 12 core tables, optional events table, 2 FTS5 virtual tables and 6 sync triggers', async () => {
    const { d1, close } = createTestDb();
    cleanups.push(close);
    const objects = await d1
      .prepare(
        "SELECT type, name, sql FROM sqlite_master WHERE type IN ('table', 'trigger') ORDER BY type, name",
      )
      .all<{ type: string; name: string; sql: string }>();
    const names = new Set((objects.results ?? []).map((row) => row.name));
    for (const table of [
      'system_kv',
      'github_installations',
      'org_configs',
      'ingest_sources',
      'threads',
      'pr_details',
      'thread_comments',
      'thread_links',
      'releases',
      'events',
      'contributor_stats',
      'activity_rollups',
      'sync_tasks',
      'threads_fts',
      'comments_fts',
    ]) {
      expect(names.has(table), `missing ${table}`).toBe(true);
    }
    const triggers = (objects.results ?? [])
      .filter((row) => row.type === 'trigger')
      .map((row) => row.name);
    expect(triggers).toEqual(
      expect.arrayContaining([
        'trg_threads_fts_ai',
        'trg_threads_fts_ad',
        'trg_threads_fts_au',
        'trg_comments_fts_ai',
        'trg_comments_fts_ad',
        'trg_comments_fts_au',
      ]),
    );
    expect(triggers.some((name) => name.includes('comments_fts'))).toBe(true);
    const ftsSql = (objects.results ?? [])
      .filter((row) => row.name.endsWith('_fts'))
      .map((row) => row.sql)
      .join('\n');
    expect(ftsSql).toContain('trigram');
  });

  it('applies 0001_init and 0002_contribution_replies cleanly on a fresh database', async () => {
    const { d1, close } = createTestDb();
    cleanups.push(close);
    const columns = await d1
      .prepare('PRAGMA table_info(contributor_stats)')
      .all<{ name: string; notnull: number; dflt_value: string | null }>();
    const byName = new Map((columns.results ?? []).map((column) => [column.name, column]));
    for (const name of ['issues_replied', 'discord_posts_opened', 'community_replied']) {
      const column = byName.get(name);
      expect(column, `missing contributor_stats.${name}`).toBeTruthy();
      expect(column?.notnull).toBe(1);
      expect(column?.dflt_value).toBe('0');
    }
  });

  it('keeps external-content FTS5 trigram indexes synchronized via triggers', async () => {
    const { d1, close } = createTestDb();
    cleanups.push(close);
    await seedThread(d1, {
      uri: 'gh:acme-core/engine#1',
      title: 'Fix logging pipeline 日志测试',
      body: 'Log rotation 日志采集 pipeline details',
      number: 1,
    });
    await seedThread(d1, {
      uri: 'gh:acme-core/engine#2',
      title: 'Unrelated topic',
      body: 'Nothing relevant here',
      number: 2,
    });
    await d1
      .prepare(
        `INSERT INTO thread_comments
          (id, thread_uri, kind, author_handle, author_github_login, is_bot, body, review_state, is_answer, url, content_hash, created_at, updated_at)
         VALUES ('gh-ic:99', 'gh:acme-core/engine#1', 'comment', 'bob', 'bob', 0, '评论内容 中文测试 reply body', NULL, 0, NULL, 'seed', ?, ?)`,
      )
      .bind(Date.now(), Date.now())
      .run();

    const rowid = await d1
      .prepare('SELECT rowid FROM threads WHERE uri = ?')
      .bind('gh:acme-core/engine#1')
      .first<{ rowid: number }>();
    const ftsHit = await d1
      .prepare('SELECT rowid FROM threads_fts WHERE threads_fts MATCH ?')
      .bind('"日志测"')
      .all<{ rowid: number }>();
    expect(ftsHit.results.map((row) => row.rowid)).toEqual([rowid?.rowid]);

    const commentId = await d1
      .prepare('SELECT rowid FROM thread_comments WHERE id = ?')
      .bind('gh-ic:99')
      .first<{ rowid: number }>();
    const commentHit = await d1
      .prepare('SELECT rowid FROM comments_fts WHERE comments_fts MATCH ?')
      .bind('"中文测"')
      .all<{ rowid: number }>();
    expect(commentHit.results.map((row) => row.rowid)).toEqual([commentId?.rowid]);

    // UPDATE OF title/body trigger refreshes the index (old term disappears, new term appears).
    await d1
      .prepare('UPDATE threads SET title = ?, body = ? WHERE uri = ?')
      .bind('Replaced title 量子计算', 'new searchable body', 'gh:acme-core/engine#1')
      .run();
    const oldHit = await d1
      .prepare('SELECT rowid FROM threads_fts WHERE threads_fts MATCH ?')
      .bind('"日志测"')
      .all();
    expect(oldHit.results).toHaveLength(0);
    const newHit = await d1
      .prepare('SELECT rowid FROM threads_fts WHERE threads_fts MATCH ?')
      .bind('"量子计"')
      .all<{ rowid: number }>();
    expect(newHit.results.map((row) => row.rowid)).toEqual([rowid?.rowid]);

    // DELETE trigger removes the comment from FTS.
    await d1.prepare('DELETE FROM thread_comments WHERE id = ?').bind('gh-ic:99').run();
    const deletedHit = await d1
      .prepare('SELECT rowid FROM comments_fts WHERE comments_fts MATCH ?')
      .bind('"中文测"')
      .all();
    expect(deletedHit.results).toHaveLength(0);
  });
});

describe('GET /api/v1/threads full-text search', () => {
  it('uses FTS5 trigram for >=3 character queries and LIKE fallback for <3 character queries (CJK + PR)', async () => {
    const { d1, close } = createTestDb();
    cleanups.push(close);
    const now = Date.now();
    await seedThread(d1, {
      uri: 'gh:acme-core/engine#10',
      number: 10,
      title: '日志 pipeline fails',
      body: 'details about 日志采集 collection',
      created_at: now,
      updated_at: now,
    });
    await seedThread(d1, {
      uri: 'gh:acme-core/engine#11',
      number: 11,
      title: 'PR review pipeline broken',
      body: 'CI workflow issue',
      created_at: now,
      updated_at: now,
    });
    const app = createApp();
    const env = createTestEnv(d1);

    // 2-char CJK query (<3) -> LIKE fallback matches title/body.
    const shortCjk = await app.request(
      '/api/v1/threads?q=%E6%97%A5%E5%BF%97',
      { method: 'GET' },
      env,
    );
    expect(shortCjk.status).toBe(200);
    const shortCjkBody = (await shortCjk.json()) as {
      threads: Array<{ uri: string }>;
      total: number;
    };
    expect(shortCjkBody.total).toBe(1);
    expect(shortCjkBody.threads[0].uri).toBe('gh:acme-core/engine#10');

    // 3-char CJK query (>=3) -> FTS5 trigram matches.
    const ftsCjk = await app.request(
      '/api/v1/threads?q=%E6%97%A5%E5%BF%97%E9%87%87',
      { method: 'GET' },
      env,
    );
    expect(ftsCjk.status).toBe(200);
    const ftsCjkBody = (await ftsCjk.json()) as { threads: Array<{ uri: string }> };
    expect(ftsCjkBody.threads.map((thread) => thread.uri)).toEqual(['gh:acme-core/engine#10']);

    // 2-char "PR" -> LIKE fallback.
    const shortPr = await app.request('/api/v1/threads?q=PR', { method: 'GET' }, env);
    expect(shortPr.status).toBe(200);
    const shortPrBody = (await shortPr.json()) as {
      threads: Array<{ uri: string }>;
      total: number;
    };
    expect(shortPrBody.total).toBe(1);
    expect(shortPrBody.threads[0].uri).toBe('gh:acme-core/engine#11');

    // Comment body FTS (>=3 chars) is searched too.
    await d1
      .prepare(
        `INSERT INTO thread_comments
          (id, thread_uri, kind, author_handle, author_github_login, is_bot, body, review_state, is_answer, url, content_hash, created_at, updated_at)
         VALUES ('gh-ic:1', 'gh:acme-core/engine#11', 'comment', 'carol', 'carol', 0, 'unique comment 关键词搜索', NULL, 0, NULL, 'h', ?, ?)`,
      )
      .bind(now, now)
      .run();
    const commentSearch = await app.request(
      '/api/v1/threads?q=%E5%85%B3%E9%94%AE%E8%AF%8D%E6%90%9C',
      { method: 'GET' },
      env,
    );
    const commentBody = (await commentSearch.json()) as { threads: Array<{ uri: string }> };
    expect(commentBody.threads.map((thread) => thread.uri)).toEqual(['gh:acme-core/engine#11']);
  });
  it('handles mixed short+long terms (PR crash), short terms in comment bodies, and sanitizes NUL/control chars', async () => {
    const { d1, close } = createTestDb();
    cleanups.push(close);
    const now = Date.now();
    await seedThread(d1, {
      uri: 'gh:acme-core/engine#12',
      number: 12,
      title: 'PR crash on startup',
      body: 'The worker crashes immediately',
      created_at: now,
      updated_at: now,
    });
    await seedThread(d1, {
      uri: 'gh:acme-core/engine#13',
      number: 13,
      title: 'Unrelated crash report',
      body: 'Only long term matches',
      created_at: now,
      updated_at: now,
    });
    await seedThread(d1, {
      uri: 'gh:acme-core/engine#14',
      number: 14,
      title: 'Comment-only short term',
      body: 'Nothing in title or body',
      created_at: now,
      updated_at: now,
    });
    await d1
      .prepare(
        `INSERT INTO thread_comments
          (id, thread_uri, kind, author_handle, author_github_login, is_bot, body, review_state, is_answer, url, content_hash, created_at, updated_at)
         VALUES ('gh-ic:14', 'gh:acme-core/engine#14', 'comment', 'carol', 'carol', 0, 'PR note only in comment body', NULL, 0, NULL, 'h', ?, ?)`,
      )
      .bind(now, now)
      .run();
    const app = createApp();
    const env = createTestEnv(d1);

    // Mixed query: FTS5 for "crash" AND LIKE for "PR" across title/body/comments.
    const mixed = await app.request('/api/v1/threads?q=PR%20crash', { method: 'GET' }, env);
    expect(mixed.status).toBe(200);
    const mixedBody = (await mixed.json()) as { threads: Array<{ uri: string }> };
    expect(mixedBody.threads.map((thread) => thread.uri)).toEqual(['gh:acme-core/engine#12']);

    // <3-char LIKE fallback searches thread_comments.body too.
    const shortComment = await app.request('/api/v1/threads?q=PR', { method: 'GET' }, env);
    const shortCommentBody = (await shortComment.json()) as { threads: Array<{ uri: string }> };
    expect(shortCommentBody.threads.map((thread) => thread.uri).sort()).toEqual([
      'gh:acme-core/engine#12',
      'gh:acme-core/engine#14',
    ]);

    // NUL/control characters are sanitized before FTS5 MATCH instead of throwing SQL errors.
    const nulQuery = await app.request('/api/v1/threads?q=crash%00%01', { method: 'GET' }, env);
    expect(nulQuery.status).toBe(200);
    const nulBody = (await nulQuery.json()) as { threads: Array<{ uri: string }> };
    expect(nulBody.threads.map((thread) => thread.uri).sort()).toEqual([
      'gh:acme-core/engine#12',
      'gh:acme-core/engine#13',
    ]);
  });
});
