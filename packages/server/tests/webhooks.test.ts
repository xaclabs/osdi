import { afterEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app';
import type { OSDIEnv } from '../src/config';
import { hmacSha256Hex } from '../src/lib/crypto';
import { createTestDb } from './helpers/d1';
import { createTestEnv, TEST_WEBHOOK_SECRET } from './helpers/env';

const cleanups: Array<() => void> = [];
afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()!();
});

async function postWebhook(
  app: ReturnType<typeof createApp>,
  env: OSDIEnv,
  event: string,
  payload: unknown,
  options: { delivery?: string; signature?: string; secret?: string } = {},
) {
  const body = JSON.stringify(payload);
  const signature =
    options.signature ??
    `sha256=${await hmacSha256Hex(options.secret ?? TEST_WEBHOOK_SECRET, body)}`;
  return app.request(
    '/webhooks/github',
    {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-github-event': event,
        'x-github-delivery': options.delivery ?? crypto.randomUUID(),
        'x-hub-signature-256': signature,
      },
      body,
    },
    env,
  );
}

const iso = (ms: number) => new Date(ms).toISOString();

function orgRepo(org = 'Acme-Core', repo = 'Engine', isPrivate = false) {
  return {
    repository: { full_name: `${org}/${repo}`, name: repo, private: isPrivate },
    organization: { login: org },
    sender: { login: 'Alice', type: 'User' },
  };
}

describe('POST /webhooks/github', () => {
  it('rejects invalid HMAC signatures before parsing state', async () => {
    const { d1, close } = createTestDb();
    cleanups.push(close);
    const env = createTestEnv(d1);
    const app = createApp();
    const res = await postWebhook(
      app,
      env,
      'issues',
      {
        action: 'opened',
        ...orgRepo(),
        issue: {
          number: 1,
          title: 'Unsigned',
          body: 'body',
          state: 'open',
          user: { login: 'alice', type: 'User' },
          created_at: iso(Date.now()),
          updated_at: iso(Date.now()),
        },
      },
      { signature: `sha256=${'0'.repeat(64)}` },
    );
    expect(res.status).toBe(401);
    const count = await d1.prepare('SELECT COUNT(*) AS c FROM threads').first<{ c: number }>();
    expect(count?.c).toBe(0);
  });

  it('hard-drops private repository events and non-allowlisted orgs with 200 OK', async () => {
    const { d1, close } = createTestDb();
    cleanups.push(close);
    const env = createTestEnv(d1);
    const app = createApp();
    const now = Date.now();
    const privateRes = await postWebhook(app, env, 'issues', {
      action: 'opened',
      ...orgRepo('Acme-Core', 'SecretRepo', true),
      issue: {
        number: 5,
        title: 'Private leak',
        body: 'must never land',
        state: 'open',
        user: { login: 'alice', type: 'User' },
        created_at: iso(now),
        updated_at: iso(now),
      },
    });
    expect(privateRes.status).toBe(200);
    expect(((await privateRes.json()) as { ignored: string }).ignored).toBe('private_repository');

    const evilRes = await postWebhook(app, env, 'issues', {
      action: 'opened',
      ...orgRepo('Evil-Org', 'engine'),
      issue: {
        number: 6,
        title: 'Not allowlisted',
        body: 'drop',
        state: 'open',
        user: { login: 'mallory', type: 'User' },
        created_at: iso(now),
        updated_at: iso(now),
      },
    });
    expect(evilRes.status).toBe(200);
    expect(((await evilRes.json()) as { ignored: string }).ignored).toBe('org_not_allowed');

    const count = await d1.prepare('SELECT COUNT(*) AS c FROM threads').first<{ c: number }>();
    expect(count?.c).toBe(0);
    const installs = await d1
      .prepare('SELECT COUNT(*) AS c FROM github_installations')
      .first<{ c: number }>();
    expect(installs?.c).toBe(0);
  });

  it('upserts parent thread/pr first from embedded comment payload before inserting comment and extracts links', async () => {
    const { d1, close } = createTestDb();
    cleanups.push(close);
    const env = createTestEnv(d1);
    const app = createApp();
    const t0 = Date.parse('2026-01-10T10:00:00.000Z');
    const payload = {
      action: 'created',
      ...orgRepo(),
      issue: {
        number: 50,
        title: 'Historical issue not yet synced',
        body: 'Fixes #42 and relates to https://github.com/Acme-Core/Engine/pull/7 and https://discord.com/channels/111/222',
        state: 'closed',
        labels: [{ name: 'Bug' }, { name: 'Priority:High' }],
        user: { login: 'Alice', type: 'User', avatar_url: 'https://avatars.example/alice' },
        created_at: iso(t0),
        updated_at: iso(t0 + 10_000),
        closed_at: iso(t0 + 10_000),
        html_url: 'https://github.com/Acme-Core/Engine/issues/50',
      },
      comment: {
        id: 9001,
        body: 'Follow-up comment body',
        user: { login: 'Bob', type: 'User' },
        created_at: iso(t0 + 10_000),
        updated_at: iso(t0 + 10_000),
        html_url: 'https://github.com/Acme-Core/Engine/issues/50#issuecomment-9001',
      },
    };
    const res = await postWebhook(app, env, 'issue_comment', payload);
    expect(res.status).toBe(200);
    const json = (await res.json()) as { ok: boolean; ignored: boolean; org: string };
    expect(json.ok).toBe(true);
    expect(json.ignored).toBe(false);
    expect(json.org).toBe('acme-core');

    const thread = await d1
      .prepare('SELECT * FROM threads WHERE uri = ?')
      .bind('gh:acme-core/engine#50')
      .first<Record<string, any>>();
    expect(thread).toBeTruthy();
    expect(thread?.kind).toBe('issue');
    expect(thread?.github_org).toBe('acme-core');
    expect(thread?.repo_full_name).toBe('acme-core/engine');
    expect(thread?.title).toBe('Historical issue not yet synced');
    expect(thread?.state).toBe('closed');
    expect(thread?.author_github_login).toBe('alice');
    expect(thread?.closed_at).toBe(t0 + 10_000);
    expect(thread?.comment_count).toBe(1);

    const comment = await d1
      .prepare('SELECT * FROM thread_comments WHERE id = ?')
      .bind('gh-ic:9001')
      .first<Record<string, any>>();
    expect(comment?.thread_uri).toBe('gh:acme-core/engine#50');
    expect(comment?.author_github_login).toBe('bob');
    expect(comment?.body).toBe('Follow-up comment body');

    const links = await d1
      .prepare(
        'SELECT from_uri, to_uri, relation FROM thread_links WHERE from_uri = ? ORDER BY to_uri, relation',
      )
      .bind('gh:acme-core/engine#50')
      .all<{ from_uri: string; to_uri: string; relation: string }>();
    expect(links.results).toEqual(
      expect.arrayContaining([
        { from_uri: 'gh:acme-core/engine#50', to_uri: 'gh:acme-core/engine#42', relation: 'fixes' },
        {
          from_uri: 'gh:acme-core/engine#50',
          to_uri: 'gh:acme-core/engine#7',
          relation: 'mentions',
        },
        { from_uri: 'gh:acme-core/engine#50', to_uri: 'discord:222', relation: 'mentions' },
      ]),
    );

    // Parent-first also proves the comment cannot be orphaned under enforced FKs.
    const orphanCheck = await d1
      .prepare(
        'SELECT COUNT(*) AS c FROM thread_comments c LEFT JOIN threads t ON t.uri = c.thread_uri WHERE t.uri IS NULL',
      )
      .first<{ c: number }>();
    expect(orphanCheck?.c).toBe(0);
  });

  it('drops bot comments at ingest, excludes them from TTFR, and never stores bot contributors', async () => {
    const { d1, close } = createTestDb();
    cleanups.push(close);
    const env = createTestEnv(d1);
    const app = createApp();
    const t0 = Date.parse('2026-02-01T08:00:00.000Z');
    const pr = {
      number: 70,
      title: 'Improve engine throughput',
      body: 'PR body',
      state: 'open',
      draft: false,
      merged: false,
      merged_at: null,
      additions: 12,
      deletions: 3,
      changed_files: 2,
      head: { ref: 'feature/throughput' },
      base: { ref: 'main' },
      labels: [],
      user: { login: 'Alice', type: 'User' },
      created_at: iso(t0),
      updated_at: iso(t0),
      html_url: 'https://github.com/Acme-Core/Engine/pull/70',
    };
    expect(
      (
        await postWebhook(app, env, 'pull_request', {
          action: 'opened',
          ...orgRepo(),
          pull_request: pr,
        })
      ).status,
    ).toBe(200);

    const issueComment = (comment: Record<string, any>, updatedAt: number) => ({
      action: 'created',
      ...orgRepo(),
      issue: {
        number: 70,
        title: pr.title,
        body: pr.body,
        state: 'open',
        labels: [],
        user: pr.user,
        created_at: iso(t0),
        updated_at: iso(updatedAt),
        html_url: pr.html_url,
        pull_request: { url: 'https://api.github.com/repos/Acme-Core/Engine/pulls/70' },
      },
      comment,
    });

    // Bot comment arrives first but must never define TTFR.
    const botComment = {
      id: 7001,
      body: 'Automated lint passed',
      user: { login: 'dependabot[bot]', type: 'Bot' },
      created_at: iso(t0 + 1000),
      updated_at: iso(t0 + 1000),
    };
    const humanComment = {
      id: 7002,
      body: 'Looks good, one question',
      user: { login: 'Bob', type: 'User' },
      created_at: iso(t0 + 5000),
      updated_at: iso(t0 + 5000),
    };
    await postWebhook(app, env, 'issue_comment', issueComment(botComment, t0 + 1000));
    await postWebhook(app, env, 'issue_comment', issueComment(humanComment, t0 + 5000));

    const botRow = await d1
      .prepare('SELECT is_bot FROM thread_comments WHERE id = ?')
      .bind('gh-ic:7001')
      .first<{ is_bot: number }>();
    expect(botRow).toBeNull();
    const humanRow = await d1
      .prepare('SELECT * FROM thread_comments WHERE id = ?')
      .bind('gh-ic:7002')
      .first<Record<string, any>>();
    expect(humanRow?.author_github_login).toBe('bob');
    const commentCount = await d1
      .prepare('SELECT comment_count FROM threads WHERE uri = ?')
      .bind('gh:acme-core/engine#70')
      .first<{ comment_count: number }>();
    expect(commentCount?.comment_count).toBe(1);
    const prRow = await d1
      .prepare('SELECT * FROM pr_details WHERE thread_uri = ?')
      .bind('gh:acme-core/engine#70')
      .first<Record<string, any>>();
    expect(prRow?.first_response_ms).toBe(5000);
    expect(prRow?.review_count).toBe(0);
    expect(prRow?.additions).toBe(12);
    expect(prRow?.deletions).toBe(3);
    expect(prRow?.changed_files).toBe(2);

    const botStats = await d1
      .prepare('SELECT * FROM contributor_stats WHERE github_login = ? AND github_org = ?')
      .bind('dependabot[bot]', 'acme-core')
      .first<Record<string, any>>();
    expect(botStats).toBeNull();

    const leaderboardRes = await app.request(
      '/api/v1/contributors?org=acme-core',
      { method: 'GET' },
      env,
    );
    expect(leaderboardRes.status).toBe(200);
    const leaderboard = (await leaderboardRes.json()) as {
      contributors: Array<{ github_login: string; prs_opened: number }>;
    };
    expect(leaderboard.contributors.map((c) => c.github_login)).not.toContain('dependabot[bot]');
    const alice = leaderboard.contributors.find((c) => c.github_login === 'alice');
    expect(alice?.prs_opened).toBe(1);
    expect(leaderboard.contributors.find((c) => c.github_login === 'bob')).toBeTruthy();

    const withBotsRes = await app.request(
      '/api/v1/contributors?include_bots=true',
      { method: 'GET' },
      env,
    );
    const withBots = (await withBotsRes.json()) as {
      contributors: Array<{ github_login: string }>;
    };
    expect(withBots.contributors.map((c) => c.github_login)).not.toContain('dependabot[bot]');
  });

  it('drops bot-authored threads, comments, reviews, and discussion answers at ingest while recording heartbeat', async () => {
    const { d1, close } = createTestDb();
    cleanups.push(close);
    const env = createTestEnv(d1);
    const app = createApp();
    const now = Date.parse('2026-02-02T08:00:00.000Z');
    const botUser = { login: 'dependabot[bot]', type: 'Bot' };
    const makeIssue = (number: number, user: Record<string, any>) => ({
      number,
      title: `Issue ${number}`,
      body: 'body',
      state: 'open',
      labels: [],
      user,
      created_at: iso(now),
      updated_at: iso(now),
      html_url: `https://github.com/Acme-Core/Engine/issues/${number}`,
    });
    const makePr = (number: number, user: Record<string, any>) => ({
      number,
      title: `PR ${number}`,
      body: 'body',
      state: 'open',
      draft: false,
      merged: false,
      merged_at: null,
      additions: 1,
      deletions: 0,
      changed_files: 1,
      labels: [],
      user,
      created_at: iso(now),
      updated_at: iso(now),
      html_url: `https://github.com/Acme-Core/Engine/pull/${number}`,
    });
    const makeDiscussion = (number: number, user: Record<string, any>) => ({
      number,
      title: `Discussion ${number}`,
      body: 'body',
      state: 'open',
      category: { slug: 'general' },
      labels: [],
      user,
      created_at: iso(now),
      updated_at: iso(now),
      html_url: `https://github.com/Acme-Core/Engine/discussions/${number}`,
    });

    // Bot-authored issue/PR/discussion threads are dropped, but the heartbeat still advances.
    expect(
      (
        await postWebhook(app, env, 'issues', {
          action: 'opened',
          ...orgRepo(),
          issue: makeIssue(1, botUser),
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await postWebhook(app, env, 'pull_request', {
          action: 'opened',
          ...orgRepo(),
          pull_request: makePr(2, botUser),
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await postWebhook(app, env, 'discussion', {
          action: 'created',
          ...orgRepo(),
          discussion: makeDiscussion(3, botUser),
        })
      ).status,
    ).toBe(200);
    expect((await d1.prepare('SELECT COUNT(*) AS c FROM threads').first<{ c: number }>())?.c).toBe(
      0,
    );
    expect(
      (await d1.prepare('SELECT COUNT(*) AS c FROM pr_details').first<{ c: number }>())?.c,
    ).toBe(0);
    const heartbeat = await d1
      .prepare("SELECT value FROM system_kv WHERE key = 'webhook_last_received_at'")
      .first<{ value: string }>();
    expect(Number(heartbeat?.value)).toBeGreaterThan(0);

    // Human-authored parent threads.
    const humanUser = { login: 'Alice', type: 'User' };
    await postWebhook(app, env, 'issues', {
      action: 'opened',
      ...orgRepo(),
      issue: makeIssue(10, humanUser),
    });
    await postWebhook(app, env, 'pull_request', {
      action: 'opened',
      ...orgRepo(),
      pull_request: makePr(20, humanUser),
    });
    await postWebhook(app, env, 'discussion', {
      action: 'created',
      ...orgRepo(),
      discussion: makeDiscussion(30, humanUser),
    });

    // Bot-authored comments/reviews/answers are dropped.
    await postWebhook(app, env, 'issue_comment', {
      action: 'created',
      ...orgRepo(),
      issue: makeIssue(10, humanUser),
      comment: {
        id: 1001,
        body: 'bot issue comment',
        user: botUser,
        created_at: iso(now + 1000),
        updated_at: iso(now + 1000),
      },
    });
    await postWebhook(app, env, 'pull_request_review', {
      action: 'submitted',
      ...orgRepo(),
      pull_request: makePr(20, humanUser),
      review: {
        id: 2001,
        state: 'approved',
        body: 'bot review',
        user: botUser,
        submitted_at: iso(now + 2000),
      },
    });
    await postWebhook(app, env, 'pull_request_review_comment', {
      action: 'created',
      ...orgRepo(),
      pull_request: makePr(20, humanUser),
      comment: {
        id: 2002,
        body: 'bot review comment',
        user: botUser,
        created_at: iso(now + 3000),
        updated_at: iso(now + 3000),
      },
    });
    await postWebhook(app, env, 'discussion_comment', {
      action: 'created',
      ...orgRepo(),
      discussion: makeDiscussion(30, humanUser),
      comment: {
        id: 3001,
        body: 'bot discussion comment',
        user: botUser,
        created_at: iso(now + 4000),
        updated_at: iso(now + 4000),
      },
    });
    await postWebhook(app, env, 'discussion', {
      action: 'answered',
      ...orgRepo(),
      discussion: makeDiscussion(30, humanUser),
      answer: {
        id: 3002,
        body: 'bot answer',
        user: botUser,
        created_at: iso(now + 5000),
        updated_at: iso(now + 5000),
      },
    });

    const threadUris = await d1
      .prepare('SELECT uri FROM threads ORDER BY uri')
      .all<{ uri: string }>();
    expect(threadUris.results).toEqual([
      { uri: 'disc:acme-core/engine#30' },
      { uri: 'gh:acme-core/engine#10' },
      { uri: 'gh:acme-core/engine#20' },
    ]);
    expect(
      (await d1.prepare('SELECT COUNT(*) AS c FROM thread_comments').first<{ c: number }>())?.c,
    ).toBe(0);
  });

  it('recomputes contributor_stats and activity_rollups idempotently on duplicate webhooks', async () => {
    const { d1, close } = createTestDb();
    cleanups.push(close);
    const env = createTestEnv(d1);
    const app = createApp();
    const t0 = Date.parse('2026-03-15T12:00:00.000Z');
    const payload = {
      action: 'opened',
      ...orgRepo(),
      issue: {
        number: 60,
        title: 'Duplicate delivery issue',
        body: 'body',
        state: 'open',
        labels: [],
        user: { login: 'Alice', type: 'User' },
        created_at: iso(t0),
        updated_at: iso(t0),
        closed_at: null,
        html_url: 'https://github.com/Acme-Core/Engine/issues/60',
      },
    };
    const first = await postWebhook(app, env, 'issues', payload, { delivery: 'delivery-60' });
    const second = await postWebhook(app, env, 'issues', payload, { delivery: 'delivery-60' });
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);

    const stats = await d1
      .prepare('SELECT * FROM contributor_stats WHERE github_login = ? AND github_org = ?')
      .bind('alice', 'acme-core')
      .first<Record<string, any>>();
    expect(stats?.issues_opened).toBe(1);
    const rollups = await d1
      .prepare('SELECT * FROM activity_rollups WHERE github_org = ? AND repo_full_name = ?')
      .bind('acme-core', 'acme-core/engine')
      .all<Record<string, any>>();
    const issueOpenedTotal = (rollups.results ?? []).reduce(
      (sum, row) => sum + Number(row.issues_opened),
      0,
    );
    expect(issueOpenedTotal).toBe(1);

    // Duplicate comment delivery does not double comment_count or contributor review stats.
    const commentPayload = {
      action: 'created',
      ...orgRepo(),
      issue: {
        number: 61,
        title: 'Issue with review',
        body: 'body',
        state: 'open',
        labels: [],
        user: { login: 'Alice', type: 'User' },
        created_at: iso(t0),
        updated_at: iso(t0),
      },
      comment: {
        id: 6100,
        body: 'Needs docs',
        user: { login: 'Bob', type: 'User' },
        created_at: iso(t0 + 1000),
        updated_at: iso(t0 + 1000),
      },
    };
    await postWebhook(app, env, 'issue_comment', commentPayload, { delivery: 'delivery-61' });
    await postWebhook(app, env, 'issue_comment', commentPayload, { delivery: 'delivery-61' });
    const thread = await d1
      .prepare('SELECT comment_count FROM threads WHERE uri = ?')
      .bind('gh:acme-core/engine#61')
      .first<{ comment_count: number }>();
    expect(thread?.comment_count).toBe(1);
    const bobStats = await d1
      .prepare(
        'SELECT issues_opened, prs_reviewed FROM contributor_stats WHERE github_login = ? AND github_org = ?',
      )
      .bind('bob', 'acme-core')
      .first<{ issues_opened: number; prs_reviewed: number }>();
    expect(bobStats?.issues_opened).toBe(0);
    expect(bobStats?.prs_reviewed).toBe(0);

    const health = await app.request('/api/v1/health', { method: 'GET' }, env);
    expect(health.status).toBe(200);
    expect(health.headers.get('cache-control')).toBe('no-store');
    const healthBody = (await health.json()) as { webhook_last_received_at: number | null };
    expect(typeof healthBody.webhook_last_received_at).toBe('number');
  });

  it('enforces Organization account type on installation and upserts installations', async () => {
    const { d1, close } = createTestDb();
    cleanups.push(close);
    const env = createTestEnv(d1);
    const app = createApp();
    const now = Date.now();
    const userInstall = await postWebhook(app, env, 'installation', {
      action: 'created',
      installation: {
        id: 1001,
        account: { id: 1, login: 'SomeUser', type: 'User' },
        created_at: iso(now),
      },
    });
    expect(userInstall.status).toBe(200);
    expect(((await userInstall.json()) as { ignored: string }).ignored).toBe('not_organization');
    expect(
      (await d1.prepare('SELECT COUNT(*) AS c FROM github_installations').first<{ c: number }>())
        ?.c,
    ).toBe(0);

    const orgInstall = await postWebhook(app, env, 'installation', {
      action: 'created',
      installation: {
        id: 1002,
        account: { id: 99, login: 'Acme-Core', type: 'Organization' },
        created_at: iso(now),
      },
    });
    expect(orgInstall.status).toBe(200);
    const row = await d1
      .prepare('SELECT * FROM github_installations WHERE github_org = ?')
      .bind('acme-core')
      .first<Record<string, any>>();
    expect(row?.installation_id).toBe(1002);
    expect(row?.account_id).toBe(99);
  });
  it('deletes issues even when issue.user is null (ghost user) and recomputes author/commenter stats and rollups', async () => {
    const { d1, close } = createTestDb();
    cleanups.push(close);
    const env = createTestEnv(d1);
    const app = createApp();
    const t0 = Date.parse('2026-04-01T10:00:00.000Z');
    const issue = {
      number: 80,
      title: 'Ghost delete target',
      body: 'body',
      state: 'open',
      labels: [],
      user: { login: 'Alice', type: 'User' },
      created_at: iso(t0),
      updated_at: iso(t0),
      closed_at: null,
    };
    expect(
      (await postWebhook(app, env, 'issues', { action: 'opened', ...orgRepo(), issue })).status,
    ).toBe(200);
    expect(
      (
        await postWebhook(app, env, 'issue_comment', {
          action: 'created',
          ...orgRepo(),
          issue: { ...issue, updated_at: iso(t0 + 5000) },
          comment: {
            id: 8001,
            body: 'comment by bob',
            user: { login: 'Bob', type: 'User' },
            created_at: iso(t0 + 1000),
            updated_at: iso(t0 + 1000),
          },
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await d1
          .prepare(
            "SELECT COUNT(*) AS c FROM contributor_stats WHERE github_login IN ('alice','bob')",
          )
          .first<{ c: number }>()
      )?.c,
    ).toBe(2);

    const deleted = await postWebhook(app, env, 'issues', {
      action: 'deleted',
      ...orgRepo(),
      issue: {
        number: 80,
        title: issue.title,
        state: 'closed',
        user: null,
        created_at: iso(t0),
        updated_at: iso(t0 + 9000),
        closed_at: iso(t0 + 9000),
      },
    });
    expect(deleted.status).toBe(200);
    const deletedBody = (await deleted.json()) as { ok: boolean; uri?: string; ignored?: string };
    expect(deletedBody.ok).toBe(true);
    expect(deletedBody.uri).toBe('gh:acme-core/engine#80');
    expect(deletedBody.ignored).not.toBe(true);
    expect((await d1.prepare('SELECT COUNT(*) AS c FROM threads').first<{ c: number }>())?.c).toBe(
      0,
    );
    expect(
      (await d1.prepare('SELECT COUNT(*) AS c FROM thread_comments').first<{ c: number }>())?.c,
    ).toBe(0);
    expect(
      (await d1.prepare('SELECT COUNT(*) AS c FROM contributor_stats').first<{ c: number }>())?.c,
    ).toBe(0);
    expect(
      (
        await d1
          .prepare('SELECT COALESCE(SUM(issues_opened), 0) AS c FROM activity_rollups')
          .first<{ c: number }>()
      )?.c,
    ).toBe(0);
  });

  it('stores pull_request_review_comment with a distinct gh-prrc: prefix that cannot collide with issue_comment gh-ic:', async () => {
    const { d1, close } = createTestDb();
    cleanups.push(close);
    const env = createTestEnv(d1);
    const app = createApp();
    const t0 = Date.parse('2026-04-02T10:00:00.000Z');
    const pr = {
      number: 90,
      title: 'Review comment prefix PR',
      body: 'body',
      state: 'open',
      draft: false,
      merged: false,
      merged_at: null,
      additions: 1,
      deletions: 0,
      changed_files: 1,
      labels: [],
      user: { login: 'Alice', type: 'User' },
      created_at: iso(t0),
      updated_at: iso(t0),
      html_url: 'https://github.com/Acme-Core/Engine/pull/90',
    };
    await postWebhook(app, env, 'pull_request', {
      action: 'opened',
      ...orgRepo(),
      pull_request: pr,
    });
    const res = await postWebhook(app, env, 'pull_request_review_comment', {
      action: 'created',
      ...orgRepo(),
      pull_request: pr,
      comment: {
        id: 555,
        body: 'Inline review comment',
        user: { login: 'Bob', type: 'User' },
        created_at: iso(t0 + 1000),
        updated_at: iso(t0 + 1000),
        html_url: 'https://github.com/Acme-Core/Engine/pull/90#discussion_r555',
      },
    });
    expect(res.status).toBe(200);
    const prrc = await d1
      .prepare('SELECT * FROM thread_comments WHERE id = ?')
      .bind('gh-prrc:555')
      .first<Record<string, any>>();
    expect(prrc?.thread_uri).toBe('gh:acme-core/engine#90');
    expect(prrc?.author_github_login).toBe('bob');
    expect(prrc?.body).toBe('Inline review comment');

    // An issue_comment with the same numeric id lands under gh-ic: and coexists.
    const icRes = await postWebhook(app, env, 'issue_comment', {
      action: 'created',
      ...orgRepo(),
      issue: {
        ...pr,
        pull_request: { url: 'https://api.github.com/repos/Acme-Core/Engine/pulls/90' },
      },
      comment: {
        id: 555,
        body: 'Issue comment same id',
        user: { login: 'Carol', type: 'User' },
        created_at: iso(t0 + 2000),
        updated_at: iso(t0 + 2000),
      },
    });
    expect(icRes.status).toBe(200);
    const both = await d1
      .prepare(
        "SELECT id, body FROM thread_comments WHERE id IN ('gh-prrc:555', 'gh-ic:555') ORDER BY id",
      )
      .all<{ id: string; body: string }>();
    expect(both.results).toEqual([
      { id: 'gh-ic:555', body: 'Issue comment same id' },
      { id: 'gh-prrc:555', body: 'Inline review comment' },
    ]);
  });

  it('deletes discussions cleanly and recomputes contributor/rollup buckets for the author and commenters', async () => {
    const { d1, close } = createTestDb();
    cleanups.push(close);
    const env = createTestEnv(d1);
    const app = createApp();
    const t0 = Date.parse('2026-04-03T10:00:00.000Z');
    const discussion = {
      number: 30,
      title: 'Discussion delete target',
      body: 'discussion body',
      state: 'open',
      category: { slug: 'general' },
      labels: [],
      user: { login: 'Alice', type: 'User' },
      created_at: iso(t0),
      updated_at: iso(t0),
      html_url: 'https://github.com/Acme-Core/Engine/discussions/30',
    };
    expect(
      (await postWebhook(app, env, 'discussion', { action: 'created', ...orgRepo(), discussion }))
        .status,
    ).toBe(200);
    expect(
      (
        await postWebhook(app, env, 'discussion_comment', {
          action: 'created',
          ...orgRepo(),
          discussion: { ...discussion, updated_at: iso(t0 + 5000) },
          comment: {
            id: 303,
            body: 'Reply',
            user: { login: 'Bob', type: 'User' },
            created_at: iso(t0 + 1000),
            updated_at: iso(t0 + 1000),
          },
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await d1
          .prepare(
            "SELECT COUNT(*) AS c FROM contributor_stats WHERE github_login IN ('alice','bob')",
          )
          .first<{ c: number }>()
      )?.c,
    ).toBe(2);

    const deleted = await postWebhook(app, env, 'discussion', {
      action: 'deleted',
      ...orgRepo(),
      discussion: {
        number: 30,
        title: discussion.title,
        user: null,
        created_at: iso(t0),
        updated_at: iso(t0 + 9000),
      },
    });
    expect(deleted.status).toBe(200);
    const body = (await deleted.json()) as { ok: boolean; uri?: string };
    expect(body.ok).toBe(true);
    expect(body.uri).toBe('disc:acme-core/engine#30');
    expect(
      (
        await d1
          .prepare("SELECT COUNT(*) AS c FROM threads WHERE uri = 'disc:acme-core/engine#30'")
          .first<{ c: number }>()
      )?.c,
    ).toBe(0);
    expect(
      (await d1.prepare('SELECT COUNT(*) AS c FROM thread_comments').first<{ c: number }>())?.c,
    ).toBe(0);
    expect(
      (await d1.prepare('SELECT COUNT(*) AS c FROM contributor_stats').first<{ c: number }>())?.c,
    ).toBe(0);
    expect(
      (await d1.prepare('SELECT COUNT(*) AS c FROM activity_rollups').first<{ c: number }>())?.c,
    ).toBe(0);
  });

  it('cascade-recomputes reviewer prs_reviewed and pr_reviews rollups on pull_request.deleted', async () => {
    const { d1, close } = createTestDb();
    cleanups.push(close);
    const env = createTestEnv(d1);
    const app = createApp();
    const t0 = Date.parse('2026-04-04T10:00:00.000Z');
    const openIssue = {
      action: 'opened',
      ...orgRepo(),
      issue: {
        number: 100,
        title: 'Bob keeps this issue',
        body: 'issue',
        state: 'open',
        labels: [],
        user: { login: 'Bob', type: 'User' },
        created_at: iso(t0),
        updated_at: iso(t0),
        html_url: 'https://github.com/Acme-Core/Engine/issues/100',
      },
    };
    expect((await postWebhook(app, env, 'issues', openIssue)).status).toBe(200);
    const pr = {
      number: 101,
      title: 'PR to delete',
      body: 'pr',
      state: 'open',
      draft: false,
      merged: false,
      merged_at: null,
      additions: 5,
      deletions: 1,
      changed_files: 1,
      labels: [],
      user: { login: 'Alice', type: 'User' },
      created_at: iso(t0),
      updated_at: iso(t0),
      html_url: 'https://github.com/Acme-Core/Engine/pull/101',
    };
    expect(
      (
        await postWebhook(app, env, 'pull_request', {
          action: 'opened',
          ...orgRepo(),
          pull_request: pr,
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await postWebhook(app, env, 'pull_request_review', {
          action: 'submitted',
          ...orgRepo(),
          pull_request: pr,
          review: {
            id: 900,
            state: 'approved',
            body: 'LGTM',
            user: { login: 'Bob', type: 'User' },
            submitted_at: iso(t0 + 1000),
            html_url: 'https://github.com/Acme-Core/Engine/pull/101#pullrequestreview-900',
          },
        })
      ).status,
    ).toBe(200);
    const beforeBob = await d1
      .prepare(
        "SELECT issues_opened, prs_reviewed FROM contributor_stats WHERE github_login = 'bob'",
      )
      .first<{ issues_opened: number; prs_reviewed: number }>();
    expect(beforeBob).toMatchObject({ issues_opened: 1, prs_reviewed: 1 });
    const beforeRollup = await d1
      .prepare('SELECT COALESCE(SUM(pr_reviews), 0) AS c FROM activity_rollups')
      .first<{ c: number }>();
    expect(beforeRollup?.c).toBe(1);

    const deleted = await postWebhook(app, env, 'pull_request', {
      action: 'deleted',
      ...orgRepo(),
      pull_request: {
        number: 101,
        title: pr.title,
        user: { login: 'Alice', type: 'User' },
        created_at: iso(t0),
        updated_at: iso(t0 + 2000),
        closed_at: null,
      },
    });
    expect(deleted.status).toBe(200);
    const afterBob = await d1
      .prepare(
        "SELECT issues_opened, prs_reviewed FROM contributor_stats WHERE github_login = 'bob'",
      )
      .first<{ issues_opened: number; prs_reviewed: number }>();
    expect(afterBob).toMatchObject({ issues_opened: 1, prs_reviewed: 0 });
    const afterAlice = await d1
      .prepare("SELECT COUNT(*) AS c FROM contributor_stats WHERE github_login = 'alice'")
      .first<{ c: number }>();
    expect(afterAlice?.c).toBe(0);
    const afterRollup = await d1
      .prepare(
        'SELECT COALESCE(SUM(pr_reviews), 0) AS r, COALESCE(SUM(prs_opened), 0) AS p FROM activity_rollups',
      )
      .first<{ r: number; p: number }>();
    expect(afterRollup).toEqual({ r: 0, p: 0 });
  });
});
