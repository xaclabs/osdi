import { afterEach, describe, expect, it } from 'vitest';
import {
  recomputeContributor,
  recomputeRollup,
  recomputeThreadCounters,
} from '../src/lib/recompute';
import { createTestDb } from './helpers/d1';

const cleanups: Array<() => void> = [];
afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()!();
});

describe('recompute SQL hardening', () => {
  it('excludes bots, dismissed reviews, self-reviews, and null-author comments from review/TTFR aggregates', async () => {
    const { d1, close } = createTestDb();
    cleanups.push(close);
    const t0 = Date.parse('2026-05-10T00:00:00.000Z');
    const uri = 'gh:acme-core/engine#200';
    await d1
      .prepare(
        `INSERT INTO threads
          (uri, kind, github_org, repo_full_name, channel_id, external_id, number, title, body, state,
           author_handle, author_github_login, is_bot, labels_json, comment_count, url, meta_json,
           content_hash, created_at, updated_at, closed_at)
         VALUES (?, 'pr', 'acme-core', 'acme-core/engine', NULL, 'acme-core/engine#200', 200, 'PR', 'body', 'open',
                 'alice', 'alice', 0, '[]', 0, 'https://example.test/pr/200', NULL, 'seed', ?, ?, NULL)`,
      )
      .bind(uri, t0, t0)
      .run();
    await d1
      .prepare(
        `INSERT INTO pr_details
          (thread_uri, github_org, repo_full_name, author_login, merged, additions, deletions, changed_files)
         VALUES (?, 'acme-core', 'acme-core/engine', 'alice', 0, 1, 0, 1)`,
      )
      .bind(uri)
      .run();

    const insertComment = async (
      id: string,
      kind: string,
      login: string | null,
      isBot: number,
      reviewState: string | null,
      createdAt: number,
    ) => {
      await d1
        .prepare(
          `INSERT INTO thread_comments
            (id, thread_uri, kind, author_handle, author_github_login, is_bot, body, review_state, is_answer, url, content_hash, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, 'body', ?, 0, NULL, 'seed', ?, ?)`,
        )
        .bind(id, uri, kind, login ?? 'ghost', login, isBot, reviewState, createdAt, createdAt)
        .run();
    };
    await insertComment('c1', 'comment', null, 0, null, t0 + 100); // null author must not define TTFR
    await insertComment('c2', 'comment', 'alice', 0, null, t0 + 200); // self comment must not define TTFR
    await insertComment('c3', 'comment', 'dependabot[bot]', 1, null, t0 + 300); // bot must not define TTFR
    await insertComment('r1', 'pr_review', 'dependabot[bot]', 1, 'APPROVED', t0 + 400); // bot review
    await insertComment('r2', 'pr_review', 'bob', 0, 'DISMISSED', t0 + 6000); // dismissed review
    await insertComment('r3', 'pr_review', 'alice', 0, 'COMMENTED', t0 + 600); // self review
    await insertComment('r4', 'pr_review', 'bob', 0, 'APPROVED', t0 + 5000); // only valid review

    await recomputeThreadCounters(d1, [uri]);
    const pr = await d1
      .prepare('SELECT review_count, first_response_ms FROM pr_details WHERE thread_uri = ?')
      .bind(uri)
      .first<{ review_count: number; first_response_ms: number }>();
    expect(pr?.review_count).toBe(1);
    expect(pr?.first_response_ms).toBe(5000);

    await recomputeContributor(d1, { githubOrg: 'acme-core', githubLogin: 'bob' }, t0 + 10_000);
    const bob = await d1
      .prepare(
        "SELECT prs_reviewed FROM contributor_stats WHERE github_login = 'bob' AND github_org = 'acme-core'",
      )
      .first<{ prs_reviewed: number }>();
    expect(bob?.prs_reviewed).toBe(1);

    await recomputeRollup(d1, {
      day: '2026-05-10',
      githubOrg: 'acme-core',
      repoFullName: 'acme-core/engine',
    });
    const rollup = await d1
      .prepare(
        "SELECT pr_reviews, prs_opened FROM activity_rollups WHERE day = '2026-05-10' AND github_org = 'acme-core' AND repo_full_name = 'acme-core/engine'",
      )
      .first<{ pr_reviews: number; prs_opened: number }>();
    expect(rollup).toMatchObject({ pr_reviews: 1, prs_opened: 1 });
  });
});
