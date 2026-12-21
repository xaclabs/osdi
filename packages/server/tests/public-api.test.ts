import { afterEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app';
import { createEventSink } from '../src/lib/events';
import { createTestDb } from './helpers/d1';
import { createTestEnv } from './helpers/env';

const cleanups: Array<() => void> = [];
afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()!();
});

async function seedPublicData(db: D1Database) {
  const t = Date.parse('2026-07-01T00:00:00.000Z');
  const ir = {
    schema_version: 1,
    github_org: 'acme-core',
    organization: { display_name: 'Acme Core', description: 'Core' },
    sources: [
      {
        provider: 'discord',
        name: 'help',
        space_id: '900',
        channel_id: '200',
        kind: 'forum',
        group_key: 'sig-dx',
      },
    ],
    members: [{ key: 'alice', github_login: 'alice', org_role: 'owner' }],
    groups: [{ key: 'sig-dx', kind: 'sig', description: 'DX', leads: ['alice'], members: ['bob'] }],
    repos: [
      {
        name: 'engine',
        full_name: 'acme-core/engine',
        owner_groups: ['sig-dx'],
        labels: [{ name: 'bug', color: 'd73a4a', description: 'Bug' }],
      },
    ],
  };
  await db
    .prepare(
      'INSERT INTO org_configs (github_org, commit_sha, ir_json, members_json, pushed_at) VALUES (?, ?, ?, ?, ?)',
    )
    .bind(
      'acme-core',
      'sha-1',
      JSON.stringify(ir),
      JSON.stringify([{ key: 'alice', github_login: 'alice', org_role: 'owner' }]),
      t,
    )
    .run();

  const insertThread = async (thread: {
    uri: string;
    kind: string;
    repo: string | null;
    channel?: string | null;
    number?: number | null;
    title: string;
    body?: string;
    state?: string;
    author?: string;
    login?: string | null;
    labels?: string[];
    url?: string;
  }) => {
    await db
      .prepare(
        `INSERT INTO threads
          (uri, kind, github_org, repo_full_name, channel_id, external_id, number, title, body, state,
           author_handle, author_github_login, is_bot, labels_json, comment_count, url, meta_json,
           content_hash, created_at, updated_at, closed_at)
         VALUES (?, ?, 'acme-core', ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, 0, ?, NULL, 'seed', ?, ?, ?)`,
      )
      .bind(
        thread.uri,
        thread.kind,
        thread.repo,
        thread.channel ?? null,
        thread.uri,
        thread.number ?? null,
        thread.title,
        thread.body ?? '',
        thread.state ?? 'open',
        thread.author ?? 'alice',
        thread.login === undefined ? (thread.author ?? 'alice') : thread.login,
        JSON.stringify(thread.labels ?? []),
        thread.url ?? `https://example.test/${thread.uri}`,
        t,
        t,
        null,
      )
      .run();
  };
  await insertThread({
    uri: 'gh:acme-core/engine#1',
    kind: 'issue',
    repo: 'acme-core/engine',
    number: 1,
    title: 'Unlabeled issue',
    labels: [],
  });
  await insertThread({
    uri: 'gh:acme-core/engine#2',
    kind: 'issue',
    repo: 'acme-core/engine',
    number: 2,
    title: 'Labeled bug issue',
    labels: ['bug'],
  });
  await insertThread({
    uri: 'gh:acme-core/engine#3',
    kind: 'pr',
    repo: 'acme-core/engine',
    number: 3,
    title: 'Pending review PR',
    labels: [],
  });
  await insertThread({
    uri: 'discord:1000',
    kind: 'discord_post',
    repo: null,
    channel: '200',
    title: 'Unanswered community post',
    body: 'Need help',
    author: 'discord-user',
    login: null,
  });
  await db
    .prepare(
      `INSERT INTO pr_details (thread_uri, github_org, repo_full_name, author_login, merged, review_count, first_response_ms)
       VALUES ('gh:acme-core/engine#3', 'acme-core', 'acme-core/engine', 'alice', 0, 0, NULL)`,
    )
    .run();
  await db
    .prepare(
      `INSERT INTO thread_comments (id, thread_uri, kind, author_handle, author_github_login, is_bot, body, review_state, is_answer, url, content_hash, created_at, updated_at)
       VALUES ('gh-ic:1', 'gh:acme-core/engine#1', 'comment', 'bob', 'bob', 0, 'Context comment', NULL, 0, NULL, 'seed', ?, ?)`,
    )
    .bind(t, t)
    .run();
  await db
    .prepare(
      'INSERT INTO thread_links (from_uri, to_uri, relation, detected_at) VALUES (?, ?, ?, ?)',
    )
    .bind('discord:1000', 'gh:acme-core/engine#1', 'mentions', t)
    .run();
  await db
    .prepare(
      `INSERT INTO activity_rollups (day, github_org, repo_full_name, prs_opened, prs_merged, pr_reviews, issues_opened, issues_closed, discussions, community_posts)
       VALUES ('2026-07-01', 'acme-core', 'acme-core/engine', 2, 1, 3, 1, 0, 0, 0)`,
    )
    .run();
  await db
    .prepare(
      `INSERT INTO contributor_stats (github_login, github_org, is_bot, prs_opened, prs_merged, prs_reviewed, issues_opened, discussions_opened, discussions_answered, total_additions, total_deletions, first_seen_at, last_active_at, updated_at)
       VALUES ('alice', 'acme-core', 0, 2, 1, 3, 1, 0, 0, 50, 10, ?, ?, ?)`,
    )
    .bind(t, Date.now(), Date.now())
    .run();
  await db
    .prepare(
      `INSERT INTO releases (id, github_org, repo_full_name, tag_name, name, body, author_login, is_prerelease, url, published_at)
       VALUES ('gh-rel:acme-core/engine:v1', 'acme-core', 'acme-core/engine', 'v1', 'v1.0', 'notes', 'alice', 0, 'https://example.test/rel', ?)`,
    )
    .bind(t)
    .run();
  await createEventSink(db, 'governance').emit({
    id: 'evt-1',
    source: 'github',
    githubOrg: 'acme-core',
    eventType: 'team.edited',
    repoFullName: 'acme-core/engine',
    actor: 'alice',
    summary: 'Team edited',
    occurredAt: t,
  });
}

describe('13 public read-only API endpoints + OpenAPI docs', () => {
  it('returns governance snapshot, threads filters, context bundle, triage, pulse, contributors, and events', async () => {
    const { d1, close } = createTestDb();
    cleanups.push(close);
    await seedPublicData(d1);
    const env = createTestEnv(d1);
    const app = createApp();

    const metaRes = await app.request('/api/v1/meta', { method: 'GET' }, env);
    expect(metaRes.status).toBe(200);
    expect(metaRes.headers.get('cache-control')).toContain('s-maxage=60');
    const meta = (await metaRes.json()) as {
      site_name: string;
      orgs: Array<{ github_org: string; commit_sha: string | null }>;
    };
    expect(meta.site_name).toBe('Acme Open Source');
    expect(meta.orgs).toContainEqual({
      github_org: 'acme-core',
      commit_sha: 'sha-1',
      pushed_at: expect.any(Number),
    });
    expect(meta.orgs).toContainEqual({
      github_org: 'acme-labs',
      commit_sha: null,
      pushed_at: null,
    });

    const orgRes = await app.request('/api/v1/orgs/acme-core', { method: 'GET' }, env);
    expect(orgRes.status).toBe(200);
    const org = (await orgRes.json()) as {
      github_org: string;
      organization: { display_name: string };
      members: unknown[];
      groups: unknown[];
      repos: unknown[];
      labels: Array<{ name: string }>;
      sources: unknown[];
    };
    expect(org.github_org).toBe('acme-core');
    expect(org.organization.display_name).toBe('Acme Core');
    expect(org.members).toHaveLength(1);
    expect(org.groups).toHaveLength(1);
    expect(org.repos).toHaveLength(1);
    expect(org.sources).toHaveLength(1);
    expect(org.labels.map((label) => label.name)).toEqual(['bug']);
    const missingOrgRes = await app.request('/api/v1/orgs/missing-org', { method: 'GET' }, env);
    expect(missingOrgRes.status).toBe(404);
    expect(missingOrgRes.headers.get('cache-control')).toBe('no-store');

    const threadsRes = await app.request(
      '/api/v1/threads?org=acme-core&repo=engine&kind=issue&state=open&label=bug',
      { method: 'GET' },
      env,
    );
    expect(threadsRes.status).toBe(200);
    const threadsBody = (await threadsRes.json()) as {
      total: number;
      threads: Array<{ uri: string; labels: string[] }>;
    };
    expect(threadsBody.total).toBe(1);
    expect(threadsBody.threads[0].uri).toBe('gh:acme-core/engine#2');
    expect(threadsBody.threads[0].labels).toEqual(['bug']);

    const authorRes = await app.request(
      '/api/v1/threads?author=alice&since=2026-06-30T00:00:00.000Z',
      { method: 'GET' },
      env,
    );
    const authorBody = (await authorRes.json()) as { threads: Array<{ uri: string }> };
    expect(authorBody.threads.length).toBe(3);

    const contextRes = await app.request(
      '/api/v1/context?uri=discord:1000',
      { method: 'GET' },
      env,
    );
    expect(contextRes.status).toBe(200);
    const context = (await contextRes.json()) as {
      thread: { uri: string };
      comments: unknown[];
      links: { outbound: Array<{ to_uri: string }>; inbound: unknown[] };
      responsible_groups: Array<{ key: string }>;
    };
    expect(context.thread.uri).toBe('discord:1000');
    expect(context.links.outbound).toEqual([
      expect.objectContaining({
        from_uri: 'discord:1000',
        to_uri: 'gh:acme-core/engine#1',
        relation: 'mentions',
      }),
    ]);
    expect(context.responsible_groups.map((group) => group.key)).toEqual(['sig-dx']);
    expect(
      (await app.request('/api/v1/context?uri=discord:missing', { method: 'GET' }, env)).status,
    ).toBe(404);

    const triageRes = await app.request('/api/v1/triage?org=acme-core', { method: 'GET' }, env);
    expect(triageRes.status).toBe(200);
    const triage = (await triageRes.json()) as {
      unanswered_community: Array<{ uri: string }>;
      unlabeled_issues: Array<{ uri: string }>;
      pending_reviews: Array<{ uri: string }>;
    };
    expect(triage.unanswered_community.map((thread) => thread.uri)).toEqual(['discord:1000']);
    expect(triage.unlabeled_issues.map((thread) => thread.uri)).toEqual(['gh:acme-core/engine#1']);
    expect(triage.pending_reviews.map((thread) => thread.uri)).toEqual(['gh:acme-core/engine#3']);

    const pulseRes = await app.request('/api/v1/stats/pulse?org=acme-core', { method: 'GET' }, env);
    expect(pulseRes.status).toBe(200);
    expect(pulseRes.headers.get('cache-control')).toContain('s-maxage=120');
    const pulse = (await pulseRes.json()) as {
      totals: { prs_opened: number; prs_merged: number; pr_reviews: number };
      merge_rate: number;
      active_contributors: { days_30: number; days_90: number };
      releases: Array<{ tag_name: string }>;
      series: Array<{ day: string }>;
    };
    expect(pulse.totals).toMatchObject({ prs_opened: 2, prs_merged: 1, pr_reviews: 3 });
    expect(pulse.merge_rate).toBe(0.5);
    expect(pulse.active_contributors.days_90).toBe(1);
    expect(pulse.releases[0].tag_name).toBe('v1');
    expect(pulse.series[0].day).toBe('2026-07-01');

    const contributorsRes = await app.request(
      '/api/v1/contributors?org=acme-core',
      { method: 'GET' },
      env,
    );
    expect(contributorsRes.status).toBe(200);
    const contributors = (await contributorsRes.json()) as {
      total: number;
      contributors: Array<{ github_login: string; prs_merged: number }>;
    };
    expect(contributors.total).toBe(1);
    expect(contributors.contributors[0]).toMatchObject({ github_login: 'alice', prs_merged: 1 });

    const detailRes = await app.request('/api/v1/contributors/alice', { method: 'GET' }, env);
    expect(detailRes.status).toBe(200);
    const detail = (await detailRes.json()) as {
      login: string;
      totals: { prs_merged: number };
      roles: Array<{ github_org: string; org_role: string }>;
      recent: { threads: unknown[]; comments: unknown[] };
    };
    expect(detail.login).toBe('alice');
    expect(detail.totals.prs_merged).toBe(1);
    expect(detail.roles[0]).toMatchObject({ github_org: 'acme-core', org_role: 'owner' });
    expect((await app.request('/api/v1/contributors/nobody', { method: 'GET' }, env)).status).toBe(
      404,
    );

    const eventsRes = await app.request('/api/v1/events?org=acme-core', { method: 'GET' }, env);
    expect(eventsRes.status).toBe(200);
    const events = (await eventsRes.json()) as { enabled: boolean; events: Array<{ id: string }> };
    expect(events.enabled).toBe(true);
    expect(events.events.map((event) => event.id)).toEqual(['evt-1']);

    // LIKE wildcards in ?type= must be escaped, not treated as "match everything".
    const wildcardEventsRes = await app.request('/api/v1/events?type=%25', { method: 'GET' }, env);
    expect(wildcardEventsRes.status).toBe(200);
    const wildcardEvents = (await wildcardEventsRes.json()) as {
      events: Array<{ id: string }>;
      total: number;
    };
    expect(wildcardEvents.events).toEqual([]);
    expect(wildcardEvents.total).toBe(0);
    const underscoreEventsRes = await app.request('/api/v1/events?type=_', { method: 'GET' }, env);
    const underscoreEvents = (await underscoreEventsRes.json()) as {
      events: Array<{ id: string }>;
    };
    expect(underscoreEvents.events).toEqual([]);

    const openapiRes = await app.request('/openapi.json', { method: 'GET' }, env);
    expect(openapiRes.status).toBe(200);
    const openapi = (await openapiRes.json()) as {
      openapi: string;
      paths: Record<string, unknown>;
    };
    expect(openapi.openapi).toBe('3.1.0');
    expect(Object.keys(openapi.paths)).toHaveLength(13);

    const docsRes = await app.request('/docs', { method: 'GET' }, env);
    expect(docsRes.status).toBe(404);
  });
  it('honors ?org= on GET /api/v1/contributors/:login by filtering orgs, roles, totals and recent facts', async () => {
    const { d1, close } = createTestDb();
    cleanups.push(close);
    const t = Date.parse('2026-07-02T00:00:00.000Z');
    await d1
      .prepare(
        `INSERT INTO contributor_stats
          (github_login, github_org, is_bot, avatar_url, prs_opened, prs_merged, prs_reviewed,
           issues_opened, discussions_opened, discussions_answered, total_additions, total_deletions,
           first_seen_at, last_active_at, updated_at)
         VALUES ('alice', 'acme-core', 0, 'https://avatars.example/alice', 1, 1, 0, 0, 0, 0, 10, 2, ?, ?, ?),
                ('alice', 'acme-labs', 0, 'https://avatars.example/alice', 2, 2, 1, 1, 0, 0, 99, 9, ?, ?, ?)`,
      )
      .bind(t, t, t, t, t, t)
      .run();
    const ir = (org: string) => JSON.stringify({ schema_version: 1, github_org: org });
    const members = JSON.stringify([
      { key: 'alice', name: 'Alice', github_login: 'alice', org_role: 'owner' },
    ]);
    await d1
      .prepare(
        `INSERT INTO org_configs (github_org, commit_sha, ir_json, members_json, pushed_at)
         VALUES ('acme-core', 'a', ?, ?, ?), ('acme-labs', 'b', ?, ?, ?)`,
      )
      .bind(ir('acme-core'), members, t, ir('acme-labs'), members, t)
      .run();
    const insertThread = async (uri: string, org: string, repo: string, number: number) => {
      await d1
        .prepare(
          `INSERT INTO threads
            (uri, kind, github_org, repo_full_name, channel_id, external_id, number, title, body, state,
             author_handle, author_github_login, is_bot, labels_json, comment_count, url, meta_json,
             content_hash, created_at, updated_at, closed_at)
           VALUES (?, 'issue', ?, ?, NULL, ?, ?, 'Thread', 'body', 'open', 'alice', 'alice', 0, '[]', 0, ?, NULL, 'seed', ?, ?, NULL)`,
        )
        .bind(uri, org, repo, uri, number, `https://example.test/${uri}`, t, t)
        .run();
    };
    await insertThread('gh:acme-core/engine#1', 'acme-core', 'acme-core/engine', 1);
    await insertThread('gh:acme-labs/lab#2', 'acme-labs', 'acme-labs/lab', 2);
    await d1
      .prepare(
        `INSERT INTO thread_comments (id, thread_uri, kind, author_handle, author_github_login, is_bot, body, review_state, is_answer, url, content_hash, created_at, updated_at)
         VALUES ('c-core', 'gh:acme-core/engine#1', 'comment', 'alice', 'alice', 0, 'core', NULL, 0, NULL, 'seed', ?, ?),
                ('c-labs', 'gh:acme-labs/lab#2', 'comment', 'alice', 'alice', 0, 'labs', NULL, 0, NULL, 'seed', ?, ?)`,
      )
      .bind(t, t, t, t)
      .run();
    await d1
      .prepare(
        `INSERT INTO pr_details (thread_uri, github_org, repo_full_name, author_login, merged, merged_at, additions, deletions, changed_files, review_count)
         VALUES ('gh:acme-core/engine#1', 'acme-core', 'acme-core/engine', 'alice', 1, ?, 10, 2, 1, 0),
                ('gh:acme-labs/lab#2', 'acme-labs', 'acme-labs/lab', 'alice', 1, ?, 99, 9, 1, 0)`,
      )
      .bind(t, t)
      .run();
    const env = createTestEnv(d1);
    const app = createApp();

    const labsRes = await app.request(
      '/api/v1/contributors/alice?org=acme-labs',
      { method: 'GET' },
      env,
    );
    expect(labsRes.status).toBe(200);
    const labs = (await labsRes.json()) as {
      totals: { prs_merged: number; total_additions: number };
      orgs: Array<{ github_org: string }>;
      roles: Array<{ github_org: string }>;
      recent: {
        threads: Array<{ github_org: string }>;
        comments: Array<{ thread_uri: string }>;
        merged_prs: Array<{ github_org: string }>;
      };
    };
    expect(labs.totals).toMatchObject({ prs_merged: 2, total_additions: 99 });
    expect(labs.orgs.map((org) => org.github_org)).toEqual(['acme-labs']);
    expect(labs.roles.map((role) => role.github_org)).toEqual(['acme-labs']);
    expect(labs.recent.threads.map((thread) => thread.github_org)).toEqual(['acme-labs']);
    expect(labs.recent.comments.map((comment) => comment.thread_uri)).toEqual([
      'gh:acme-labs/lab#2',
    ]);
    expect(labs.recent.merged_prs.map((pr) => pr.github_org)).toEqual(['acme-labs']);

    const allRes = await app.request('/api/v1/contributors/alice', { method: 'GET' }, env);
    const all = (await allRes.json()) as {
      totals: { prs_merged: number };
      orgs: Array<{ github_org: string }>;
    };
    expect(all.totals.prs_merged).toBe(3);
    expect(all.orgs.map((org) => org.github_org)).toEqual(['acme-core', 'acme-labs']);
    expect(
      (await app.request('/api/v1/contributors/alice?org=missing-org', { method: 'GET' }, env))
        .status,
    ).toBe(404);
  });

  it('edgeCached sets no-store and skips Cache API storage for 404 responses while caching 2xx with waitUntil', async () => {
    const { d1, close } = createTestDb();
    cleanups.push(close);
    await seedPublicData(d1);
    const env = createTestEnv(d1);
    const app = createApp();
    let putCalls = 0;
    let waitUntilCalls = 0;
    const originalCaches = (globalThis as { caches?: unknown }).caches;
    (globalThis as { caches?: unknown }).caches = {
      default: {
        match: async () => undefined,
        put: async () => {
          putCalls++;
        },
      },
    };
    try {
      const notFound = await app.request('/api/v1/orgs/missing-org', { method: 'GET' }, env);
      expect(notFound.status).toBe(404);
      expect(notFound.headers.get('cache-control')).toBe('no-store');
      expect(putCalls).toBe(0);
      const ok = await app.request('/api/v1/meta', { method: 'GET' }, env);
      expect(ok.status).toBe(200);
      expect(ok.headers.get('cache-control')).toContain('public, s-maxage=60');
      // Flush microtasks for the non-blocking cache.put promise.
      await Promise.resolve();
      expect(putCalls).toBe(1);
      expect(waitUntilCalls).toBe(0);

      // With a Worker-like ExecutionContext, cache.put is scheduled via waitUntil.
      const fakeCtx = {
        waitUntil: (promise: Promise<unknown>) => {
          waitUntilCalls++;
          void promise;
        },
        passThroughOnException: () => {},
      } as unknown as ExecutionContext;
      const cachedApp = createApp();
      const okWithCtx = await cachedApp.request('/api/v1/meta', { method: 'GET' }, env, fakeCtx);
      expect(okWithCtx.status).toBe(200);
      expect(waitUntilCalls).toBe(1);
    } finally {
      if (originalCaches === undefined) {
        delete (globalThis as { caches?: unknown }).caches;
      } else {
        (globalThis as { caches?: unknown }).caches = originalCaches;
      }
    }
  });

  it('adds wildcard CORS only to public read-only routes', async () => {
    const { d1, close } = createTestDb();
    cleanups.push(close);
    const env = createTestEnv(d1);
    const app = createApp();
    const originHeaders = { origin: 'http://localhost:4321' };

    const threadsRes = await app.request(
      '/api/v1/threads',
      { method: 'GET', headers: originHeaders },
      env,
    );
    expect(threadsRes.status).toBe(200);
    expect(threadsRes.headers.get('access-control-allow-origin')).toBe('*');

    const openapiRes = await app.request(
      '/openapi.json',
      { method: 'GET', headers: originHeaders },
      env,
    );
    expect(openapiRes.status).toBe(200);
    expect(openapiRes.headers.get('access-control-allow-origin')).toBe('*');

    const preflightRes = await app.request(
      '/api/v1/threads',
      { method: 'OPTIONS', headers: originHeaders },
      env,
    );
    expect(preflightRes.status).toBe(204);
    expect(preflightRes.headers.get('access-control-allow-origin')).toBe('*');
    expect(preflightRes.headers.get('access-control-allow-methods')).toBe('GET,HEAD,OPTIONS');

    const internalRes = await app.request(
      '/api/internal/bootstrap',
      { method: 'GET', headers: originHeaders },
      env,
    );
    expect(internalRes.headers.get('access-control-allow-origin')).toBeNull();

    const internalPreflightRes = await app.request(
      '/api/internal/bootstrap',
      {
        method: 'OPTIONS',
        headers: originHeaders,
      },
      env,
    );
    expect(internalPreflightRes.headers.get('access-control-allow-origin')).toBeNull();
  });
});
