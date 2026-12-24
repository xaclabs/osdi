import { afterEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app';
import type { OSDIEnv } from '../src/config';
import { applyOrgConfig, OrgConfigConflictError } from '../src/lib/org-sync';
import type { CompiledOrgConfig } from '../src/lib/yaml-config';
import { createTestDb } from './helpers/d1';
import { createTestEnv, TEST_ADMIN_TOKEN } from './helpers/env';

const cleanups: Array<() => void> = [];
afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()!();
});

function compiledConfig(
  org: string,
  sources: Array<{ channel_id: string; space_id?: string; name?: string }> = [],
  commit = 'abc123',
): CompiledOrgConfig {
  const now = Date.now();
  return {
    schema_version: 1,
    github_org: org,
    commit_sha: commit,
    compiled_at: now,
    organization: {
      display_name: `${org} org`,
      description: 'Open source',
      website: '',
      discussion_repo: `${org}/.osdi`,
      manage_org_members: false,
      prune_unmanaged_labels: false,
    },
    sources: sources.map((source, index) => ({
      provider: 'discord',
      name: source.name ?? `source-${index}`,
      space_id: source.space_id ?? 'guild-1',
      channel_id: source.channel_id,
      kind: 'forum',
      group_key: 'sig-dx',
    })),
    members: [
      {
        key: 'alice',
        name: 'Alice Chen',
        github_login: 'alice',
        identities: { discord: '98765' },
        org_role: 'owner',
        bio: 'Runtime lead',
      },
    ],
    groups: [
      {
        key: 'sig-dx',
        kind: 'sig',
        description: 'DX',
        leads: ['alice'],
        members: ['alice'],
      },
    ],
    repos: [
      {
        name: 'engine',
        full_name: `${org}/engine`,
        description: 'Core engine',
        homepage: '',
        topics: ['go'],
        archived: false,
        owner_groups: ['sig-dx'],
        settings: {
          has_issues: true,
          has_discussions: false,
          has_wiki: false,
          has_projects: false,
          allow_squash_merge: true,
          allow_merge_commit: false,
          allow_rebase_merge: true,
          delete_branch_on_merge: true,
        },
        labels: [{ name: 'bug', color: 'd73a4a', description: 'Bug' }],
        team_permissions: {},
      },
    ],
  };
}

describe('removed POST /api/internal/config', () => {
  it('returns 404 for the removed internal config endpoint', async () => {
    const { d1, close } = createTestDb();
    cleanups.push(close);
    const env = createTestEnv(d1);
    const app = createApp();
    for (const token of ['', TEST_ADMIN_TOKEN, 'wrong-token']) {
      const res = await app.request(
        '/api/internal/config',
        {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            ...(token ? { authorization: `Bearer ${token}` } : {}),
          },
          body: JSON.stringify(compiledConfig('acme-core')),
        },
        env,
      );
      expect(res.status).toBe(404);
    }
  });

  it('persists compiled config via applyOrgConfig and emits config.synced', async () => {
    const { d1, close } = createTestDb();
    cleanups.push(close);
    const env = createTestEnv(d1);
    const config = compiledConfig('Acme-Core', [{ channel_id: 'chan-1' }]);
    config.sources[0].provider = 'Discord';
    config.sources[0].group_key = 'SIG-DX';
    config.sources[0].space_id = ' guild-1 ';
    config.sources[0].channel_id = ' chan-1 ';
    const result = await applyOrgConfig(env, config, { now: 1000 });
    expect(result).toMatchObject({
      ok: true,
      github_org: 'acme-core',
      commit_sha: 'abc123',
      sources: 1,
      members: 1,
    });

    const configRow = await d1
      .prepare('SELECT * FROM org_configs WHERE github_org = ?')
      .bind('acme-core')
      .first<Record<string, any>>();
    expect(configRow?.commit_sha).toBe('abc123');
    const ir = JSON.parse(configRow!.ir_json);
    expect(ir.github_org).toBe('acme-core');
    const members = JSON.parse(configRow!.members_json);
    expect(members[0].github_login).toBe('alice');
    expect(members[0].org_role).toBe('owner');

    const source = await d1
      .prepare(
        'SELECT * FROM ingest_sources WHERE provider = ? AND space_id = ? AND channel_id = ?',
      )
      .bind('discord', 'guild-1', 'chan-1')
      .first<Record<string, any>>();
    expect(source?.github_org).toBe('acme-core');

    const task = await d1
      .prepare(
        "SELECT status, cursor, error_count, last_error FROM sync_tasks WHERE task_key = 'github:config:acme-core'",
      )
      .first<Record<string, any>>();
    expect(task).toMatchObject({
      status: 'idle',
      cursor: 'abc123',
      error_count: 0,
      last_error: null,
    });

    const audit = await d1
      .prepare('SELECT * FROM events WHERE event_type = ? AND github_org = ?')
      .bind('config.synced', 'acme-core')
      .all();
    expect(audit.results.length).toBe(1);
  });

  it('isolates org namespaces, rejects cross-org source conflicts, and prunes only own stale sources', async () => {
    const { d1, close } = createTestDb();
    cleanups.push(close);
    const env = createTestEnv(d1);

    await applyOrgConfig(
      env,
      compiledConfig('acme-core', [{ channel_id: 'chan-a1', space_id: 'guild-a' }], 'sha-a1'),
    );

    await expect(
      applyOrgConfig(
        env,
        compiledConfig('acme-labs', [{ channel_id: 'chan-a1', space_id: 'guild-a' }], 'sha-b1'),
      ),
    ).rejects.toBeInstanceOf(OrgConfigConflictError);
    expect(
      await d1
        .prepare('SELECT COUNT(*) AS c FROM org_configs WHERE github_org = ?')
        .bind('acme-labs')
        .first<{ c: number }>(),
    ).toEqual({ c: 0 });

    await applyOrgConfig(
      env,
      compiledConfig('acme-labs', [{ channel_id: 'chan-b1', space_id: 'guild-b' }], 'sha-b2'),
    );
    const sourceOwners = await d1
      .prepare('SELECT channel_id, github_org FROM ingest_sources ORDER BY channel_id')
      .all<{ channel_id: string; github_org: string }>();
    expect(sourceOwners.results).toEqual([
      { channel_id: 'chan-a1', github_org: 'acme-core' },
      { channel_id: 'chan-b1', github_org: 'acme-labs' },
    ]);

    await applyOrgConfig(
      env,
      compiledConfig('acme-core', [{ channel_id: 'chan-a2', space_id: 'guild-a2' }], 'sha-a2'),
    );
    const after = await d1
      .prepare('SELECT channel_id, github_org FROM ingest_sources ORDER BY channel_id')
      .all<{ channel_id: string; github_org: string }>();
    expect(after.results).toEqual([
      { channel_id: 'chan-a2', github_org: 'acme-core' },
      { channel_id: 'chan-b1', github_org: 'acme-labs' },
    ]);
    const labConfig = await d1
      .prepare('SELECT commit_sha FROM org_configs WHERE github_org = ?')
      .bind('acme-labs')
      .first<{ commit_sha: string }>();
    expect(labConfig?.commit_sha).toBe('sha-b2');
  });
});

describe('POST /api/internal/ingest/batch', () => {
  const t0 = Date.parse('2026-04-20T00:00:00.000Z');

  async function postBatch(
    env: OSDIEnv,
    app: ReturnType<typeof createApp>,
    body: unknown,
    token = TEST_ADMIN_TOKEN,
  ) {
    return app.request(
      '/api/internal/ingest/batch',
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...(token ? { authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify(body),
      },
      env,
    );
  }

  it('enforces limits and supports two-phase backfill recompute (fast ingest -> recompute mode)', async () => {
    const { d1, close } = createTestDb();
    cleanups.push(close);
    const env = createTestEnv(d1);
    const app = createApp();

    expect((await postBatch(env, app, {}, '')).status).toBe(401);
    const tooManyThreads = await postBatch(env, app, {
      threads: Array.from({ length: 26 }, (_, index) => ({
        uri: `gh:acme-core/engine#${index + 1}`,
        kind: 'issue',
        github_org: 'acme-core',
        title: 'x',
        created_at: t0,
      })),
    });
    expect(tooManyThreads.status).toBe(400);
    const tooManyComments = await postBatch(env, app, {
      comments: Array.from({ length: 101 }, (_, index) => ({
        id: `gh-ic:${index + 1}`,
        thread_uri: 'gh:acme-core/engine#1',
        created_at: t0,
      })),
    });
    expect(tooManyComments.status).toBe(400);

    const batch = {
      recompute: false,
      threads: [
        {
          uri: 'gh:acme-core/engine#100',
          kind: 'pr',
          github_org: 'Acme-Core',
          repo_full_name: 'Acme-Core/Engine',
          number: 100,
          title: 'Add backfill support',
          body: 'Fixes #99',
          state: 'merged',
          author_handle: 'Alice',
          author_github_login: 'Alice',
          labels: ['enhancement'],
          url: 'https://github.com/Acme-Core/Engine/pull/100',
          created_at: t0,
          updated_at: t0 + 2000,
          pr_details: {
            author_login: 'Alice',
            merged: true,
            merged_at: t0 + 1500,
            additions: 20,
            deletions: 5,
            changed_files: 2,
          },
          comments: [
            {
              id: 'gh-ic:500',
              kind: 'comment',
              author_handle: 'Bob',
              author_github_login: 'Bob',
              body: 'Looks good',
              created_at: t0 + 1000,
              updated_at: t0 + 1000,
            },
          ],
        },
        {
          uri: 'gh:acme-core/engine#101',
          kind: 'issue',
          github_org: 'acme-core',
          repo_full_name: 'acme-core/engine',
          number: 101,
          title: 'Triage item',
          body: 'Issue body',
          state: 'open',
          author_handle: 'Alice',
          author_github_login: 'Alice',
          labels: ['bug'],
          url: 'https://github.com/acme-core/engine/issues/101',
          created_at: t0,
          updated_at: t0,
        },
      ],
      comments: [
        {
          id: 'gh-ic:501',
          thread_uri: 'gh:acme-core/engine#101',
          kind: 'comment',
          author_handle: 'Carol',
          author_github_login: 'Carol',
          body: 'Triage note',
          created_at: t0 + 2000,
          updated_at: t0 + 2000,
        },
      ],
    };
    const fast = await postBatch(env, app, batch);
    expect(fast.status).toBe(200);
    expect((await d1.prepare('SELECT COUNT(*) AS c FROM threads').first<{ c: number }>())?.c).toBe(
      2,
    );
    expect(
      (await d1.prepare('SELECT COUNT(*) AS c FROM thread_comments').first<{ c: number }>())?.c,
    ).toBe(2);
    expect(
      (await d1.prepare('SELECT COUNT(*) AS c FROM thread_links').first<{ c: number }>())?.c,
    ).toBe(1);
    // Fast phase skips expensive recomputation.
    expect(
      (await d1.prepare('SELECT COUNT(*) AS c FROM contributor_stats').first<{ c: number }>())?.c,
    ).toBe(0);
    expect(
      (await d1.prepare('SELECT COUNT(*) AS c FROM activity_rollups').first<{ c: number }>())?.c,
    ).toBe(0);

    const recompute = await postBatch(env, app, { mode: 'recompute', org: 'acme-core' });
    expect(recompute.status).toBe(200);
    const recomputeBody = (await recompute.json()) as {
      mode: string;
      recomputed: { contributors: number; rollups: number };
    };
    expect(recomputeBody.mode).toBe('recompute');
    expect(recomputeBody.recomputed.contributors).toBeGreaterThanOrEqual(3);

    const alice = await d1
      .prepare('SELECT * FROM contributor_stats WHERE github_login = ? AND github_org = ?')
      .bind('alice', 'acme-core')
      .first<Record<string, any>>();
    expect(alice?.prs_opened).toBe(1);
    expect(alice?.prs_merged).toBe(1);
    expect(alice?.issues_opened).toBe(1);
    expect(alice?.total_additions).toBe(20);
    expect(alice?.total_deletions).toBe(5);

    const rollup = await d1
      .prepare(
        'SELECT * FROM activity_rollups WHERE day = ? AND github_org = ? AND repo_full_name = ?',
      )
      .bind('2026-04-20', 'acme-core', 'acme-core/engine')
      .first<Record<string, any>>();
    expect(rollup?.prs_opened).toBe(1);
    expect(rollup?.prs_merged).toBe(1);
    expect(rollup?.issues_opened).toBe(1);

    const prThread = await d1
      .prepare('SELECT comment_count FROM threads WHERE uri = ?')
      .bind('gh:acme-core/engine#100')
      .first<{ comment_count: number }>();
    expect(prThread?.comment_count).toBe(1);
    const prDetails = await d1
      .prepare('SELECT * FROM pr_details WHERE thread_uri = ?')
      .bind('gh:acme-core/engine#100')
      .first<Record<string, any>>();
    expect(prDetails?.first_response_ms).toBe(1000);

    // Targeted recompute mode recomputes only the named contributor/day buckets.
    const targeted = await postBatch(env, app, {
      mode: 'recompute',
      targets: {
        contributors: [{ github_login: 'Alice', github_org: 'Acme-Core' }],
        days: [{ day: '2026-04-20', github_org: 'acme-core', repo_full_name: 'acme-core/engine' }],
      },
    });
    expect(targeted.status).toBe(200);
    const targetedBody = (await targeted.json()) as {
      recomputed: { contributors: number; rollups: number };
    };
    expect(targetedBody.recomputed).toEqual({ threads: 0, contributors: 1, rollups: 1 });

    // Cross-org requests forbidden for allowlist enforcement.
    const disallowed = await postBatch(env, app, {
      threads: [
        {
          uri: 'gh:evil/engine#1',
          kind: 'issue',
          github_org: 'evil-org',
          title: 'x',
          created_at: t0,
        },
      ],
    });
    expect(disallowed.status).toBe(403);
  });

  it('drops bot-authored threads, nested comments, and top-level comments before DB writes', async () => {
    const { d1, close } = createTestDb();
    cleanups.push(close);
    const env = createTestEnv(d1);
    const app = createApp();
    const res = await postBatch(env, app, {
      recompute: false,
      threads: [
        {
          uri: 'gh:acme-core/engine#200',
          kind: 'issue',
          github_org: 'acme-core',
          repo_full_name: 'acme-core/engine',
          title: 'Bot thread',
          author_handle: 'dependabot[bot]',
          author_github_login: 'dependabot[bot]',
          is_bot: true,
          created_at: t0,
          updated_at: t0,
          comments: [
            {
              id: 'gh-ic:2000',
              kind: 'comment',
              author_handle: 'dependabot[bot]',
              author_github_login: 'dependabot[bot]',
              is_bot: true,
              body: 'Bot nested comment',
              created_at: t0,
              updated_at: t0,
            },
            {
              id: 'gh-ic:2001',
              kind: 'comment',
              author_handle: 'alice',
              author_github_login: 'alice',
              is_bot: false,
              body: 'Human on bot thread',
              created_at: t0,
              updated_at: t0,
            },
          ],
        },
        {
          uri: 'gh:acme-core/engine#201',
          kind: 'issue',
          github_org: 'acme-core',
          repo_full_name: 'acme-core/engine',
          title: 'Human thread',
          author_handle: 'alice',
          author_github_login: 'alice',
          is_bot: false,
          created_at: t0,
          updated_at: t0,
          comments: [
            {
              id: 'gh-ic:2002',
              kind: 'comment',
              author_handle: 'dependabot[bot]',
              author_github_login: 'dependabot[bot]',
              is_bot: true,
              body: 'Bot nested comment on human thread',
              created_at: t0,
              updated_at: t0,
            },
            {
              id: 'gh-ic:2003',
              kind: 'comment',
              author_handle: 'bob',
              author_github_login: 'bob',
              is_bot: false,
              body: 'Human nested comment',
              created_at: t0,
              updated_at: t0,
            },
          ],
        },
      ],
      comments: [
        {
          id: 'gh-ic:2004',
          thread_uri: 'gh:acme-core/engine#201',
          kind: 'comment',
          author_handle: 'dependabot[bot]',
          author_github_login: 'dependabot[bot]',
          is_bot: true,
          body: 'Bot top-level comment',
          created_at: t0,
          updated_at: t0,
        },
        {
          id: 'gh-ic:2005',
          thread_uri: 'gh:acme-core/engine#201',
          kind: 'comment',
          author_handle: 'carol',
          author_github_login: 'carol',
          is_bot: false,
          body: 'Human top-level comment',
          created_at: t0,
          updated_at: t0,
        },
        {
          id: 'gh-ic:2006',
          thread_uri: 'gh:acme-core/engine#200',
          kind: 'comment',
          author_handle: 'dave',
          author_github_login: 'dave',
          is_bot: false,
          body: 'Human comment on dropped bot thread',
          created_at: t0,
          updated_at: t0,
        },
      ],
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { threads: number; comments: number };
    expect(body.threads).toBe(1);
    expect(body.comments).toBe(2);
    const threads = await d1.prepare('SELECT uri FROM threads ORDER BY uri').all<{ uri: string }>();
    expect(threads.results).toEqual([{ uri: 'gh:acme-core/engine#201' }]);
    const comments = await d1
      .prepare('SELECT id FROM thread_comments ORDER BY id')
      .all<{ id: string }>();
    expect(comments.results).toEqual([{ id: 'gh-ic:2003' }, { id: 'gh-ic:2005' }]);
  });
});
