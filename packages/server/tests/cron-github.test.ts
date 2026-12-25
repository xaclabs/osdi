import { afterEach, describe, expect, it } from 'vitest';
import { parseConfig } from '../src/config';
import { SubrequestBudget } from '../src/cron/budget';
import { syncGithubInstallations, syncGithubReconcile } from '../src/cron/github';
import { runScheduled } from '../src/cron/scheduler';
import { createTestDb } from './helpers/d1';
import { baseConfigInput, createTestEnv } from './helpers/env';

const cleanups: Array<() => void> = [];
afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()!();
});

const iso = (ms: number) => new Date(ms).toISOString();

const json = (value: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(value), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });

async function createPkcs8Pem(): Promise<string> {
  const pair = (await crypto.subtle.generateKey(
    {
      name: 'RSASSA-PKCS1-v1_5',
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: 'SHA-256',
    },
    true,
    ['sign', 'verify'],
  )) as CryptoKeyPair;
  const pkcs8 = await crypto.subtle.exportKey('pkcs8', pair.privateKey);
  const b64 = Buffer.from(new Uint8Array(pkcs8)).toString('base64');
  const lines = b64.match(/.{1,64}/g)?.join('\n') ?? b64;
  return `-----BEGIN PRIVATE KEY-----\n${lines}\n-----END PRIVATE KEY-----`;
}

async function seedRecentRepoThread(db: D1Database, now: number) {
  await db
    .prepare(
      `INSERT INTO threads
        (uri, kind, github_org, repo_full_name, channel_id, external_id, number, title, body, state,
         author_handle, author_github_login, is_bot, labels_json, comment_count, url, meta_json,
         content_hash, created_at, updated_at, closed_at)
       VALUES ('gh:acme-core/engine#1', 'issue', 'acme-core', 'acme-core/engine', NULL, 'seed', 1,
               'Seed issue', 'body', 'open', 'alice', 'alice', 0, '[]', 0,
               'https://github.com/acme-core/engine/issues/1', NULL, 'seed-hash', ?, ?, NULL)`,
    )
    .bind(now - 1000, now - 1000)
    .run();
}

describe('Cron P2 GitHub installation self-heal + ETag catch-up + rate limit guard', () => {
  it('heals installations filtered by config.orgs, uses ETag conditional catch-up, and does not double-apply 304s', async () => {
    const { d1, close } = createTestDb();
    cleanups.push(close);
    const pem = await createPkcs8Pem();
    const now = Date.parse('2026-06-05T00:05:00.000Z');
    await seedRecentRepoThread(d1, now);
    const env = createTestEnv(d1, { GITHUB_APP_ID: '1234', GITHUB_APP_PRIVATE_KEY: pem });
    const requests: Array<{ url: string; method: string; ifNoneMatch: string | null }> = [];
    const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const headers = new Headers(init?.headers);
      requests.push({
        url,
        method: init?.method ?? 'GET',
        ifNoneMatch: headers.get('if-none-match'),
      });
      if (url.startsWith('https://api.github.com/repos/') && url.endsWith('/.osdi/commits/main')) {
        return new Response(null, { status: 304 });
      }
      if (url === 'https://api.github.com/app/installations?per_page=100') {
        if (headers.get('if-none-match') === '"etag-1"') {
          return new Response(null, {
            status: 304,
            headers: {
              etag: '"etag-1"',
              'x-ratelimit-remaining': '4000',
              'x-ratelimit-reset': String(Math.floor(now / 1000) + 3600),
            },
          });
        }
        return json(
          [
            {
              id: 777,
              account: { id: 99, login: 'Acme-Core', type: 'Organization' },
              created_at: '2026-01-01T00:00:00.000Z',
            },
            {
              id: 778,
              account: { id: 98, login: 'Evil-Org', type: 'Organization' },
              created_at: '2026-01-01T00:00:00.000Z',
            },
            {
              id: 779,
              account: { id: 97, login: 'acme-labs', type: 'User' },
              created_at: '2026-01-01T00:00:00.000Z',
            },
          ],
          200,
          {
            etag: '"etag-1"',
            'x-ratelimit-remaining': '4999',
            'x-ratelimit-reset': String(Math.floor(now / 1000) + 3600),
          },
        );
      }
      if (
        url === 'https://api.github.com/app/installations/777/access_tokens' &&
        (init?.method ?? 'POST') === 'POST'
      ) {
        return json({ token: 'installation-token-1' }, 201, {
          'x-ratelimit-remaining': '4500',
          'x-ratelimit-reset': String(Math.floor(now / 1000) + 3600),
        });
      }
      if (url === 'https://api.github.com/graphql' && (init?.method ?? 'GET') === 'POST') {
        const body = JSON.parse(String(init?.body ?? '{}')) as { variables?: { q?: string } };
        const q = body.variables?.q ?? '';
        const hasSince = q.includes('updated:>=');
        return json(
          {
            data: {
              search: {
                pageInfo: { hasNextPage: false, endCursor: null },
                nodes: hasSince
                  ? []
                  : [
                      {
                        __typename: 'Issue',
                        id: 'I_500',
                        number: 5,
                        title: 'Caught-up issue',
                        body: 'Found via GraphQL reconcile',
                        state: 'OPEN',
                        author: { __typename: 'User', login: 'Alice' },
                        repository: { nameWithOwner: 'acme-core/engine', isPrivate: false },
                        labels: { nodes: [{ name: 'bug' }] },
                        createdAt: '2026-06-04T00:00:00.000Z',
                        updatedAt: '2026-06-05T00:00:00.000Z',
                        closedAt: null,
                        url: 'https://github.com/acme-core/engine/issues/5',
                        comments: { nodes: [] },
                      },
                    ],
              },
            },
          },
          200,
          {
            'x-ratelimit-remaining': '4200',
            'x-ratelimit-reset': String(Math.floor(now / 1000) + 3600),
          },
        );
      }
      throw new Error(`Unexpected fetch: ${url} ${init?.method ?? 'GET'}`);
    }) as unknown as typeof fetch;

    const summary = await runScheduled(env, { now, fetchImpl });
    expect(summary.errors).toEqual({});
    expect(summary.budgetUsed).toBeLessThanOrEqual(35);

    const installs = await d1
      .prepare('SELECT github_org, installation_id FROM github_installations ORDER BY github_org')
      .all<{ github_org: string; installation_id: number }>();
    expect(installs.results).toEqual([{ github_org: 'acme-core', installation_id: 777 }]);

    const caughtUp = await d1
      .prepare('SELECT title, repo_full_name, github_org FROM threads WHERE uri = ?')
      .bind('gh:acme-core/engine#5')
      .first<Record<string, any>>();
    expect(caughtUp?.title).toBe('Caught-up issue');
    expect(caughtUp?.repo_full_name).toBe('acme-core/engine');

    const installTask = await d1
      .prepare("SELECT etag, next_run_at FROM sync_tasks WHERE task_key = 'gh:installations'")
      .first<{ etag: string; next_run_at: number }>();
    expect(installTask?.etag).toBe('"etag-1"');
    expect(installTask?.next_run_at).toBe(now + 60 * 60_000);
    const reconcileTask = await d1
      .prepare(
        "SELECT etag, cursor, next_run_at FROM sync_tasks WHERE task_key = 'gh:reconcile:acme-core/engine'",
      )
      .first<{ etag: string | null; cursor: string; next_run_at: number }>();
    expect(reconcileTask?.cursor).toBe(new Date(now).toISOString());
    expect(reconcileTask?.next_run_at).toBe(now + 60 * 60_000);

    // Next hour installation check returns 304 and GraphQL reconcile queries updated>=cursor.
    const now2 = now + 61 * 60_000;
    const summary2 = await runScheduled(env, { now: now2, fetchImpl });
    expect(summary2.errors).toEqual({});
    const installCalls = requests.filter(
      (request) => request.url === 'https://api.github.com/app/installations?per_page=100',
    );
    expect(installCalls).toHaveLength(2);
    expect(installCalls[1].ifNoneMatch).toBe('"etag-1"');
    const graphqlCalls = requests.filter(
      (request) => request.url === 'https://api.github.com/graphql',
    );
    expect(graphqlCalls).toHaveLength(2);
    const count = await d1.prepare('SELECT COUNT(*) AS c FROM threads').first<{ c: number }>();
    expect(count?.c).toBe(2);
    const reconcileAfterSecond = await d1
      .prepare("SELECT cursor FROM sync_tasks WHERE task_key = 'gh:reconcile:acme-core/engine'")
      .first<{ cursor: string }>();
    expect(reconcileAfterSecond?.cursor).toBe(new Date(now2).toISOString());
  });

  it('pauses P2 tasks until x-ratelimit-reset when x-ratelimit-remaining < 200', async () => {
    const { d1, close } = createTestDb();
    cleanups.push(close);
    const pem = await createPkcs8Pem();
    const now = Date.parse('2026-06-06T00:00:00.000Z');
    const resetAt = now + 15 * 60_000;
    await seedRecentRepoThread(d1, now);
    const env = createTestEnv(d1, { GITHUB_APP_ID: '1234', GITHUB_APP_PRIVATE_KEY: pem });
    let reconcileCalls = 0;
    const fetchImpl = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith('https://api.github.com/repos/') && url.endsWith('/.osdi/commits/main')) {
        return new Response(null, { status: 304 });
      }
      if (url === 'https://api.github.com/app/installations?per_page=100') {
        return json(
          [
            {
              id: 777,
              account: { id: 99, login: 'acme-core', type: 'Organization' },
              created_at: '2026-01-01T00:00:00.000Z',
            },
          ],
          200,
          {
            etag: '"etag-low"',
            'x-ratelimit-remaining': '120',
            'x-ratelimit-reset': String(Math.floor(resetAt / 1000)),
          },
        );
      }
      if (url === 'https://api.github.com/app') {
        return json({ slug: 'acme-app' }, 200, { 'x-ratelimit-remaining': '120' });
      }
      reconcileCalls++;
      throw new Error(`Unexpected P2 call after low rate limit: ${url}`);
    }) as unknown as typeof fetch;

    const summary = await runScheduled(env, { now, fetchImpl });
    expect(summary.errors).toEqual({});
    expect(reconcileCalls).toBe(0);
    const tasks = await d1
      .prepare(
        'SELECT task_key, next_run_at, status FROM sync_tasks WHERE priority = 2 ORDER BY task_key',
      )
      .all<{ task_key: string; next_run_at: number; status: string }>();
    expect(tasks.results.length).toBeGreaterThanOrEqual(2);
    for (const task of tasks.results) {
      expect(task.next_run_at).toBe(resetAt);
      expect(task.status).toBe('idle');
    }
  });
  it('paginates GitHub installations following Link headers before pruning stale rows and aborts pruning on partial budget', async () => {
    const { d1, close } = createTestDb();
    cleanups.push(close);
    const now = Date.parse('2026-06-07T00:00:00.000Z');
    const config = parseConfig(baseConfigInput());
    const env = createTestEnv(d1);
    const page2Url = 'https://api.github.com/app/installations?per_page=100&page=2';
    const fetchImpl = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith('https://api.github.com/repos/') && url.endsWith('/.osdi/commits/main')) {
        return new Response(null, { status: 304 });
      }
      if (url === 'https://api.github.com/app/installations?per_page=100') {
        return json(
          [
            {
              id: 777,
              account: { id: 99, login: 'Acme-Core', type: 'Organization' },
              created_at: '2026-01-01T00:00:00.000Z',
            },
          ],
          200,
          {
            etag: '"etag-paged"',
            link: `<${page2Url}>; rel="next", <${page2Url}>; rel="last"`,
            'x-ratelimit-remaining': '4999',
          },
        );
      }
      if (url === page2Url) {
        return json(
          [
            {
              id: 888,
              account: { id: 98, login: 'acme-labs', type: 'Organization' },
              created_at: '2026-01-01T00:00:00.000Z',
            },
          ],
          200,
        );
      }
      throw new Error(`Unexpected fetch: ${url}`);
    }) as unknown as typeof fetch;

    const ok = await syncGithubInstallations({
      env,
      config,
      jwt: 'test-jwt',
      budget: new SubrequestBudget(10, fetchImpl),
      now,
    });
    expect(ok.status).toBe('ok');
    expect(ok.synced).toBe(2);
    const rows = await d1
      .prepare('SELECT github_org, installation_id FROM github_installations ORDER BY github_org')
      .all<{ github_org: string; installation_id: number }>();
    expect(rows.results).toEqual([
      { github_org: 'acme-core', installation_id: 777 },
      { github_org: 'acme-labs', installation_id: 888 },
    ]);

    // If the second page cannot be fetched due to budget, stale rows must NOT be pruned.
    await d1.prepare("DELETE FROM github_installations WHERE github_org = 'acme-labs'").run();
    const partial = await syncGithubInstallations({
      env,
      config,
      jwt: 'test-jwt',
      budget: new SubrequestBudget(1, fetchImpl),
      now,
    });
    expect(partial.status).toBe('skipped');
    const afterPartial = await d1
      .prepare('SELECT github_org FROM github_installations ORDER BY github_org')
      .all<{ github_org: string }>();
    expect(afterPartial.results).toEqual([{ github_org: 'acme-core' }]);
  });

  it('caches public github_app_slug best-effort during installation sync', async () => {
    const { d1, close } = createTestDb();
    cleanups.push(close);
    const now = Date.parse('2026-06-09T00:00:00.000Z');
    const config = parseConfig(baseConfigInput());
    const env = createTestEnv(d1, { GITHUB_APP_SLUG: undefined });
    let appCalls = 0;
    const fetchImpl = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === 'https://api.github.com/app/installations?per_page=100') {
        return json(
          [
            {
              id: 777,
              account: { id: 99, login: 'acme-core', type: 'Organization' },
              created_at: '2026-01-01T00:00:00.000Z',
            },
          ],
          200,
          { etag: '"etag-slug"', 'x-ratelimit-remaining': '4999' },
        );
      }
      if (url === 'https://api.github.com/app') {
        appCalls++;
        return json({ slug: 'acme-osdi' }, 200, { 'x-ratelimit-remaining': '4998' });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    }) as unknown as typeof fetch;

    const result = await syncGithubInstallations({
      env,
      config,
      jwt: 'test-jwt',
      budget: new SubrequestBudget(10, fetchImpl),
      now,
    });
    expect(result.status).toBe('ok');
    expect(appCalls).toBe(1);
    const row = await d1
      .prepare("SELECT value, is_secret FROM system_kv WHERE key = 'github_app_slug'")
      .first<{ value: string; is_secret: number }>();
    expect(row).toEqual({ value: 'acme-osdi', is_secret: 0 });

    // Once cached, later installation syncs skip the /app lookup.
    const second = await syncGithubInstallations({
      env,
      config,
      jwt: 'test-jwt',
      budget: new SubrequestBudget(10, fetchImpl),
      now: now + 60_000,
    });
    expect(second.status).toBe('ok');
    expect(appCalls).toBe(1);

    // Best-effort /app failures never fail installation sync.
    await d1.prepare("DELETE FROM system_kv WHERE key = 'github_app_slug'").run();
    const failingFetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === 'https://api.github.com/app/installations?per_page=100') {
        return json([], 200, { etag: '"etag-fail"', 'x-ratelimit-remaining': '4999' });
      }
      if (url === 'https://api.github.com/app') {
        return json({ message: 'boom' }, 500, { 'x-ratelimit-remaining': '4998' });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    }) as unknown as typeof fetch;
    const bestEffort = await syncGithubInstallations({
      env,
      config,
      jwt: 'test-jwt',
      budget: new SubrequestBudget(10, failingFetch),
      now: now + 120_000,
    });
    expect(bestEffort.status).toBe('ok');
    const noRow = await d1
      .prepare("SELECT value FROM system_kv WHERE key = 'github_app_slug'")
      .first();
    expect(noRow).toBeNull();
  });

  it('caches installation access tokens per org within a cron run and does not advance cursor on budget-exhausted pages', async () => {
    const { d1, close } = createTestDb();
    cleanups.push(close);
    const now = Date.parse('2026-06-08T00:00:00.000Z');
    const env = createTestEnv(d1);
    await d1
      .prepare(
        `INSERT INTO github_installations (github_org, installation_id, account_id, suspended_at, installed_at, updated_at)
         VALUES ('acme-core', 777, 99, NULL, ?, ?)`,
      )
      .bind(now, now)
      .run();
    let tokenCalls = 0;
    const fetchImpl = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === 'https://api.github.com/app/installations/777/access_tokens') {
        tokenCalls++;
        return json({ token: 'cached-installation-token' }, 201, {
          'x-ratelimit-remaining': '4500',
        });
      }
      if (url === 'https://api.github.com/graphql') {
        return json(
          { data: { search: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] } } },
          200,
          { 'x-ratelimit-remaining': '4200' },
        );
      }
      throw new Error(`Unexpected fetch: ${url}`);
    }) as unknown as typeof fetch;
    const tokenCache = new Map<string, string>();
    const config = parseConfig(baseConfigInput());
    const budget = new SubrequestBudget(10, fetchImpl);
    for (const repoFullName of ['acme-core/engine', 'acme-core/other']) {
      const result = await syncGithubReconcile({
        env,
        config,
        jwt: 'test-jwt',
        org: 'acme-core',
        repoFullName,
        budget,
        now,
        tokenCache,
      });
      expect(result.status).toBe('ok');
    }
    expect(tokenCalls).toBe(1);

    // Budget exhaustion mid-pagination must keep the previous since cursor and ETag unchanged.
    const prevCursor = '2026-05-01T00:00:00.000Z';
    const pageFetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === 'https://api.github.com/app/installations/777/access_tokens') {
        return json({ token: 'fresh-token' }, 201, { 'x-ratelimit-remaining': '4500' });
      }
      if (url === 'https://api.github.com/graphql') {
        return json(
          {
            data: {
              search: {
                pageInfo: { hasNextPage: true, endCursor: 'cursor-page-2' },
                nodes: [
                  {
                    __typename: 'PullRequest',
                    id: 'PR_1',
                    number: 1,
                    title: 'PR 1',
                    body: '',
                    state: 'OPEN',
                    isDraft: false,
                    merged: false,
                    additions: 12,
                    deletions: 4,
                    changedFiles: 2,
                    author: { __typename: 'User', login: 'alice' },
                    repository: { nameWithOwner: 'acme-core/budget', isPrivate: false },
                    labels: { nodes: [] },
                    comments: { nodes: [] },
                    reviews: { nodes: [] },
                    createdAt: iso(now - 1000),
                    updatedAt: iso(now - 1000),
                  },
                ],
              },
            },
          },
          200,
          { 'x-ratelimit-remaining': '4200' },
        );
      }
      throw new Error(`Unexpected fetch: ${url}`);
    }) as unknown as typeof fetch;
    const exhausted = await syncGithubReconcile({
      env,
      config,
      jwt: 'test-jwt',
      org: 'acme-core',
      repoFullName: 'acme-core/budget',
      cursor: prevCursor,
      etag: '"old-etag"',
      budget: new SubrequestBudget(2, pageFetch),
      now,
    });
    expect(exhausted.status).toBe('skipped');
    expect(exhausted.cursor).toBe(prevCursor);
    expect(exhausted.etag).toBe('"old-etag"');
  });

  it('drops bot-authored issues/PRs and ingests PR LOC stats + reviews in one GraphQL call', async () => {
    const { d1, close } = createTestDb();
    cleanups.push(close);
    const now = Date.parse('2026-06-10T00:00:00.000Z');
    const env = createTestEnv(d1);
    await d1
      .prepare(
        `INSERT INTO github_installations (github_org, installation_id, account_id, suspended_at, installed_at, updated_at)
         VALUES ('acme-core', 777, 99, NULL, ?, ?)`,
      )
      .bind(now, now)
      .run();
    const config = parseConfig(baseConfigInput());
    let graphqlCalls = 0;
    const fetchImpl = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === 'https://api.github.com/app/installations/777/access_tokens') {
        return json({ token: 'installation-token' }, 201, { 'x-ratelimit-remaining': '4500' });
      }
      if (url === 'https://api.github.com/graphql') {
        graphqlCalls++;
        return json(
          {
            data: {
              search: {
                pageInfo: { hasNextPage: false, endCursor: null },
                nodes: [
                  {
                    __typename: 'Issue',
                    id: 'I_1',
                    number: 1,
                    title: 'Bot issue',
                    body: '',
                    state: 'OPEN',
                    author: { __typename: 'Bot', login: 'dependabot[bot]' },
                    repository: { nameWithOwner: 'acme-core/engine', isPrivate: false },
                    labels: { nodes: [] },
                    comments: { nodes: [] },
                    createdAt: iso(now - 1000),
                    updatedAt: iso(now - 1000),
                  },
                  {
                    __typename: 'PullRequest',
                    id: 'PR_2',
                    number: 2,
                    title: 'Human PR',
                    body: 'Fixes #1',
                    state: 'MERGED',
                    merged: true,
                    mergedAt: iso(now - 500),
                    mergedBy: { __typename: 'User', login: 'Bob' },
                    isDraft: false,
                    additions: 120,
                    deletions: 45,
                    changedFiles: 7,
                    headRefName: 'feat/graphql',
                    baseRefName: 'main',
                    author: { __typename: 'User', login: 'alice' },
                    repository: { nameWithOwner: 'acme-core/engine', isPrivate: false },
                    labels: { nodes: [{ name: 'feature' }] },
                    comments: { nodes: [] },
                    reviews: {
                      nodes: [
                        {
                          id: 'PRR_10',
                          databaseId: 10,
                          state: 'APPROVED',
                          body: 'LGTM',
                          submittedAt: iso(now - 600),
                          author: { __typename: 'User', login: 'bob' },
                        },
                      ],
                    },
                    createdAt: iso(now - 1000),
                    updatedAt: iso(now - 500),
                  },
                  {
                    __typename: 'PullRequest',
                    id: 'PR_3',
                    number: 3,
                    title: 'Bot PR',
                    body: '',
                    state: 'OPEN',
                    author: { __typename: 'Bot', login: 'renovate[bot]' },
                    repository: { nameWithOwner: 'acme-core/engine', isPrivate: false },
                    labels: { nodes: [] },
                    comments: { nodes: [] },
                    reviews: { nodes: [] },
                    createdAt: iso(now - 1000),
                    updatedAt: iso(now - 1000),
                  },
                ],
              },
            },
          },
          200,
          { 'x-ratelimit-remaining': '4200' },
        );
      }
      throw new Error(`Unexpected fetch: ${url}`);
    }) as unknown as typeof fetch;

    const result = await syncGithubReconcile({
      env,
      config,
      jwt: 'test-jwt',
      org: 'acme-core',
      repoFullName: 'acme-core/engine',
      budget: new SubrequestBudget(10, fetchImpl),
      now,
    });
    expect(result.status).toBe('ok');
    expect(result.processed).toBe(1);
    expect(graphqlCalls).toBe(1);
    const rows = await d1
      .prepare('SELECT uri, title FROM threads ORDER BY uri')
      .all<{ uri: string; title: string }>();
    expect(rows.results).toEqual([{ uri: 'gh:acme-core/engine#2', title: 'Human PR' }]);
    const prDetails = await d1
      .prepare(
        'SELECT additions, deletions, changed_files, merged_by FROM pr_details WHERE thread_uri = ?',
      )
      .bind('gh:acme-core/engine#2')
      .first<{ additions: number; deletions: number; changed_files: number; merged_by: string }>();
    expect(prDetails).toEqual({
      additions: 120,
      deletions: 45,
      changed_files: 7,
      merged_by: 'bob',
    });
  });
});
