import { afterEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app';
import { recomputeContributor } from '../src/lib/recompute';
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
    kind: string;
    repo?: string | null;
    channel?: string | null;
    number?: number | null;
    title?: string;
    authorHandle?: string;
    authorLogin: string | null;
    createdAt?: number;
    updatedAt?: number;
    closedAt?: number | null;
  },
) {
  const t = row.createdAt ?? Date.parse('2026-05-01T00:00:00.000Z');
  await db
    .prepare(
      `INSERT INTO threads
        (uri, kind, github_org, repo_full_name, channel_id, external_id, number, title, body, state,
         author_handle, author_github_login, is_bot, labels_json, comment_count, url, meta_json,
         content_hash, created_at, updated_at, closed_at)
       VALUES (?, ?, 'acme-core', ?, ?, ?, ?, ?, '', 'open', ?, ?, 0, '[]', 0, ?, NULL, 'seed', ?, ?, ?)`,
    )
    .bind(
      row.uri,
      row.kind,
      row.repo ?? null,
      row.channel ?? null,
      row.uri,
      row.number ?? null,
      row.title ?? row.uri,
      row.authorHandle ?? row.authorLogin ?? 'ghost',
      row.authorLogin,
      `https://example.test/${row.uri}`,
      t,
      row.updatedAt ?? t,
      row.closedAt ?? null,
    )
    .run();
}

async function seedComment(
  db: D1Database,
  row: {
    id: string;
    threadUri: string;
    kind: string;
    authorLogin: string;
    authorHandle?: string;
    isBot?: number;
    isAnswer?: number;
    body?: string;
  },
) {
  const t = Date.parse('2026-05-02T00:00:00.000Z');
  await db
    .prepare(
      `INSERT INTO thread_comments
        (id, thread_uri, kind, author_handle, author_github_login, is_bot, body, review_state, is_answer, url, content_hash, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, NULL, 'seed', ?, ?)`,
    )
    .bind(
      row.id,
      row.threadUri,
      row.kind,
      row.authorHandle ?? row.authorLogin,
      row.authorLogin,
      row.isBot ?? 0,
      row.body ?? 'reply body',
      row.isAnswer ?? 0,
      t,
      t,
    )
    .run();
}

async function seedContributionReplies(db: D1Database) {
  // Threads authored by alice, bob, carol, dave.
  await seedThread(db, {
    uri: 'gh:acme-core/engine#1',
    kind: 'issue',
    repo: 'acme-core/engine',
    number: 1,
    authorLogin: 'alice',
  });
  await seedThread(db, {
    uri: 'gh:acme-core/engine#2',
    kind: 'issue',
    repo: 'acme-core/engine',
    number: 2,
    authorLogin: 'bob',
  });
  await seedThread(db, {
    uri: 'gh:acme-core/engine#3',
    kind: 'issue',
    repo: 'acme-core/engine',
    number: 3,
    authorLogin: 'bob',
  });
  await seedThread(db, {
    uri: 'disc:acme-core/engine#4',
    kind: 'discussion',
    repo: 'acme-core/engine',
    number: 4,
    authorLogin: 'carol',
  });
  await seedThread(db, {
    uri: 'disc:acme-core/engine#5',
    kind: 'discussion',
    repo: 'acme-core/engine',
    number: 5,
    authorLogin: 'carol',
  });
  await seedThread(db, {
    uri: 'discord:5001',
    kind: 'discord_post',
    channel: '200',
    authorLogin: 'alice',
  });
  await seedThread(db, {
    uri: 'discord:5002',
    kind: 'discord_post',
    channel: '200',
    authorLogin: 'dave',
  });

  // Alice replies to two distinct issues (2 comments on issue #2 count once), skips self.
  await seedComment(db, {
    id: 'gh-ic:1',
    threadUri: 'gh:acme-core/engine#2',
    kind: 'comment',
    authorLogin: 'alice',
  });
  await seedComment(db, {
    id: 'gh-ic:2',
    threadUri: 'gh:acme-core/engine#2',
    kind: 'comment',
    authorLogin: 'alice',
  });
  await seedComment(db, {
    id: 'gh-ic:3',
    threadUri: 'gh:acme-core/engine#3',
    kind: 'comment',
    authorLogin: 'alice',
  });
  await seedComment(db, {
    id: 'gh-ic:self',
    threadUri: 'gh:acme-core/engine#1',
    kind: 'comment',
    authorLogin: 'alice',
  });
  await seedComment(db, {
    id: 'gh-ic:bot',
    threadUri: 'gh:acme-core/engine#3',
    kind: 'comment',
    authorLogin: 'dependabot[bot]',
    isBot: 1,
  });

  // Bob self-replies (must not count) and replies to one community discussion.
  await seedComment(db, {
    id: 'gh-ic:bob-self',
    threadUri: 'gh:acme-core/engine#2',
    kind: 'comment',
    authorLogin: 'bob',
  });
  await seedComment(db, {
    id: 'gh-dc:bob',
    threadUri: 'disc:acme-core/engine#5',
    kind: 'discussion_comment',
    authorLogin: 'bob',
  });

  // Alice answers community threads across Discussions and Discord Forums (regardless of solved).
  await seedComment(db, {
    id: 'gh-dc:1',
    threadUri: 'disc:acme-core/engine#4',
    kind: 'discussion_comment',
    authorLogin: 'alice',
  });
  await seedComment(db, {
    id: 'gh-dc:2',
    threadUri: 'disc:acme-core/engine#5',
    kind: 'discussion_comment',
    authorLogin: 'alice',
  });
  await seedComment(db, {
    id: 'discord-msg:1',
    threadUri: 'discord:5002',
    kind: 'discord_reply',
    authorLogin: 'alice',
  });
  await seedComment(db, {
    id: 'discord-msg:2',
    threadUri: 'discord:5002',
    kind: 'discord_reply',
    authorLogin: 'alice',
  });
  await seedComment(db, {
    id: 'discord-msg:self',
    threadUri: 'discord:5001',
    kind: 'discord_reply',
    authorLogin: 'alice',
  });
  await seedComment(db, {
    id: 'discord-msg:dave-self',
    threadUri: 'discord:5002',
    kind: 'discord_reply',
    authorLogin: 'dave',
  });
  await seedComment(db, {
    id: 'discord-msg:bot',
    threadUri: 'discord:5002',
    kind: 'discord_reply',
    authorLogin: 'ci[bot]',
    isBot: 1,
  });
}

describe('contribution reply metrics (issues, discussions, Discord forums)', () => {
  it('recomputes distinct-thread issues_replied, discord_posts_opened, and community_replied', async () => {
    const { d1, close } = createTestDb();
    cleanups.push(close);
    await seedContributionReplies(d1);
    const now = Date.parse('2026-05-10T00:00:00.000Z');

    await recomputeContributor(d1, { githubOrg: 'acme-core', githubLogin: 'alice' }, now);
    await recomputeContributor(d1, { githubOrg: 'acme-core', githubLogin: 'bob' }, now);
    await recomputeContributor(d1, { githubOrg: 'acme-core', githubLogin: 'dave' }, now);

    const alice = await d1
      .prepare(
        "SELECT * FROM contributor_stats WHERE github_login = 'alice' AND github_org = 'acme-core'",
      )
      .first<Record<string, number>>();
    expect(alice).toMatchObject({
      issues_opened: 1,
      issues_replied: 2,
      discord_posts_opened: 1,
      community_replied: 3,
      discussions_opened: 0,
      discussions_answered: 0,
    });

    const bob = await d1
      .prepare(
        "SELECT * FROM contributor_stats WHERE github_login = 'bob' AND github_org = 'acme-core'",
      )
      .first<Record<string, number>>();
    expect(bob).toMatchObject({
      issues_opened: 2,
      issues_replied: 0,
      discord_posts_opened: 0,
      community_replied: 1,
    });

    const dave = await d1
      .prepare(
        "SELECT * FROM contributor_stats WHERE github_login = 'dave' AND github_org = 'acme-core'",
      )
      .first<Record<string, number>>();
    expect(dave).toMatchObject({
      discord_posts_opened: 1,
      community_replied: 0,
    });
  });

  it('exposes new metrics in contributors list, detail, proof, and SVG card', async () => {
    const { d1, close } = createTestDb();
    cleanups.push(close);
    await seedContributionReplies(d1);
    const now = Date.parse('2026-05-10T00:00:00.000Z');
    for (const login of ['alice', 'bob', 'dave']) {
      await recomputeContributor(d1, { githubOrg: 'acme-core', githubLogin: login }, now);
    }
    const env = createTestEnv(d1);
    const app = createApp();

    const listRes = await app.request('/api/v1/contributors?org=acme-core', { method: 'GET' }, env);
    expect(listRes.status).toBe(200);
    const list = (await listRes.json()) as {
      contributors: Array<Record<string, unknown>>;
    };
    const aliceSummary = list.contributors.find((entry) => entry.github_login === 'alice');
    expect(aliceSummary).toMatchObject({
      issues_replied: 2,
      discord_posts_opened: 1,
      community_replied: 3,
    });

    const detailRes = await app.request('/api/v1/contributors/alice', { method: 'GET' }, env);
    expect(detailRes.status).toBe(200);
    const detail = (await detailRes.json()) as {
      totals: Record<string, unknown>;
      orgs: Array<Record<string, unknown>>;
    };
    expect(detail.totals).toMatchObject({
      issues_replied: 2,
      discord_posts_opened: 1,
      community_replied: 3,
    });
    expect(detail.orgs[0]).toMatchObject({
      issues_replied: 2,
      discord_posts_opened: 1,
      community_replied: 3,
    });

    const proofRes = await app.request('/c/alice/proof.json', { method: 'GET' }, env);
    expect(proofRes.status).toBe(200);
    const proof = (await proofRes.json()) as {
      stats: Record<string, unknown>;
      orgs: Array<Record<string, unknown>>;
    };
    expect(proof.stats).toMatchObject({
      issues_replied: 2,
      discord_posts_opened: 1,
      community_replied: 3,
    });
    expect(proof.orgs[0]).toMatchObject({
      issues_replied: 2,
      discord_posts_opened: 1,
      community_replied: 3,
    });

    const cardRes = await app.request('/c/alice/card.svg', { method: 'GET' }, env);
    expect(cardRes.status).toBe(200);
    const svg = await cardRes.text();
    // Issues KPI = issues_opened (1) + issues_replied (2) = 3; Q&A KPI = community_replied (3).
    expect(svg).toContain('font-weight="800" fill="#000000">3</text>');
  });
});
