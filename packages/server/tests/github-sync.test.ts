import { afterEach, describe, expect, it } from 'vitest';
import {
  applyIngestBatch,
  chunkIngestBatch,
  fetchGithubSyncBatch,
  MAX_FTS_BODY_BYTES,
  truncateBodyText,
} from '../src';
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

describe('Unified GitHub GraphQL sync + zero-safe PR stats ingest', () => {
  it('fetches public PRs with full LOC stats, reviews, comments, discussions, skips private/bots, and truncates 16 KB bodies', async () => {
    const now = Date.parse('2026-12-25T12:00:00.000Z');
    const longBody = '测'.repeat(8000); // > 24 KB UTF-8
    const queries: string[] = [];

    const fetchImpl = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      const payload = JSON.parse(String(init?.body ?? '{}')) as {
        query: string;
        variables: { q: string; cursor: string | null };
      };
      queries.push(payload.variables.q);
      if (payload.query.includes('type: DISCUSSION')) {
        return json({
          data: {
            search: {
              pageInfo: { hasNextPage: false, endCursor: null },
              nodes: [
                {
                  __typename: 'Discussion',
                  id: 'D_9',
                  number: 9,
                  title: 'How to configure OSDI Cloud?',
                  body: 'Question body',
                  closed: false,
                  createdAt: '2026-12-24T10:00:00.000Z',
                  updatedAt: '2026-12-24T11:00:00.000Z',
                  url: 'https://github.com/acme-core/engine/discussions/9',
                  author: { __typename: 'User', login: 'alice' },
                  repository: { nameWithOwner: 'acme-core/engine', isPrivate: false },
                  category: { slug: 'q-a', name: 'Q&A' },
                  labels: { nodes: [] },
                  comments: {
                    nodes: [
                      {
                        id: 'DC_1',
                        databaseId: 501,
                        body: 'Install the GitHub App.',
                        createdAt: '2026-12-24T10:30:00.000Z',
                        updatedAt: '2026-12-24T10:30:00.000Z',
                        url: 'https://github.com/acme-core/engine/discussions/9#discussioncomment-501',
                        isAnswer: true,
                        author: { __typename: 'User', login: 'bob' },
                      },
                    ],
                  },
                },
              ],
            },
          },
        });
      }
      return json({
        data: {
          search: {
            pageInfo: { hasNextPage: false, endCursor: null },
            nodes: [
              {
                __typename: 'PullRequest',
                id: 'PR_12',
                number: 12,
                title: 'Unified GraphQL sync',
                body: longBody,
                state: 'MERGED',
                merged: true,
                mergedAt: '2026-12-25T10:00:00.000Z',
                mergedBy: { __typename: 'User', login: 'Bob' },
                isDraft: false,
                additions: 2617,
                deletions: 1813,
                changedFiles: 24,
                headRefName: 'feat/sync',
                baseRefName: 'main',
                url: 'https://github.com/acme-core/engine/pull/12',
                author: {
                  __typename: 'User',
                  login: 'Alice',
                  avatarUrl: 'https://avatars.githubusercontent.com/u/1',
                },
                repository: { nameWithOwner: 'acme-core/engine', isPrivate: false },
                labels: { nodes: [{ name: 'enhancement' }] },
                comments: {
                  nodes: [
                    {
                      id: 'IC_1',
                      databaseId: 101,
                      body: 'Great PR!',
                      createdAt: '2026-12-25T09:00:00.000Z',
                      updatedAt: '2026-12-25T09:00:00.000Z',
                      url: 'https://github.com/acme-core/engine/pull/12#issuecomment-101',
                      author: { __typename: 'User', login: 'bob' },
                    },
                    {
                      id: 'IC_BOT',
                      databaseId: 102,
                      body: 'CI preview deployed',
                      createdAt: '2026-12-25T09:05:00.000Z',
                      updatedAt: '2026-12-25T09:05:00.000Z',
                      author: { __typename: 'Bot', login: 'cloudflare-pages[bot]' },
                    },
                  ],
                },
                reviews: {
                  nodes: [
                    {
                      id: 'PRR_1',
                      databaseId: 201,
                      state: 'APPROVED',
                      body: 'Ship it',
                      submittedAt: '2026-12-25T09:30:00.000Z',
                      author: { __typename: 'User', login: 'bob' },
                    },
                    {
                      id: 'PRR_PENDING',
                      databaseId: 202,
                      state: 'PENDING',
                      body: 'Draft note',
                      createdAt: '2026-12-25T09:40:00.000Z',
                      author: { __typename: 'User', login: 'bob' },
                    },
                  ],
                },
                createdAt: '2026-12-25T08:00:00.000Z',
                updatedAt: '2026-12-25T10:00:00.000Z',
              },
              {
                __typename: 'PullRequest',
                id: 'PR_SECRET',
                number: 99,
                title: 'Private repo PR',
                state: 'OPEN',
                author: { __typename: 'User', login: 'alice' },
                repository: { nameWithOwner: 'acme-core/secret', isPrivate: true },
                createdAt: '2026-12-25T08:00:00.000Z',
                updatedAt: '2026-12-25T10:00:00.000Z',
              },
              {
                __typename: 'Issue',
                id: 'I_BOT',
                number: 100,
                title: 'Dependabot alert',
                state: 'OPEN',
                author: { __typename: 'Bot', login: 'dependabot[bot]' },
                repository: { nameWithOwner: 'acme-core/engine', isPrivate: false },
                createdAt: '2026-12-25T08:00:00.000Z',
                updatedAt: '2026-12-25T10:00:00.000Z',
              },
            ],
          },
        },
      });
    }) as unknown as typeof fetch;

    const synced = await fetchGithubSyncBatch({
      org: 'acme-core',
      since: now - 7 * 86_400_000,
      token: 'ghs_test',
      fetchImpl,
      includeDiscussions: true,
      now,
    });

    expect(queries[0]).toContain('org:acme-core is:public updated:>=');
    expect(synced.threads).toHaveLength(2);
    const pr = synced.threads.find((t) => t.uri === 'gh:acme-core/engine#12');
    expect(pr?.pr_details).toEqual({
      author_login: 'alice',
      is_draft: false,
      merged: true,
      merged_at: Date.parse('2026-12-25T10:00:00.000Z'),
      merged_by: 'bob',
      additions: 2617,
      deletions: 1813,
      changed_files: 24,
      head_ref: 'feat/sync',
      base_ref: 'main',
    });
    expect(new TextEncoder().encode(pr?.body ?? '').length).toBeLessThanOrEqual(MAX_FTS_BODY_BYTES);
    expect(synced.comments.map((c) => c.id)).toEqual(['gh-ic:101', 'gh-rev:201', 'gh-dc:501']);

    // Apply via canonical applyIngestBatch and verify zero-clobber protection.
    const { d1, close } = createTestDb();
    cleanups.push(close);
    const env = createTestEnv(d1);
    for (const batch of chunkIngestBatch({
      org: 'acme-core',
      threads: synced.threads,
      comments: synced.comments,
    })) {
      const res = await applyIngestBatch(env, batch, { now });
      expect(res.status).toBe(200);
    }

    // Re-ingest same PR with zeroed LOC + null merged_by: existing non-zero stats must stay intact.
    const zeroOverwrite = await applyIngestBatch(
      env,
      {
        mode: 'ingest',
        org: 'acme-core',
        threads: [
          {
            ...pr!,
            pr_details: {
              ...pr!.pr_details!,
              additions: 0,
              deletions: 0,
              changed_files: 0,
              merged_by: null,
            },
          },
        ],
      },
      { now: now + 1000 },
    );
    expect(zeroOverwrite.status).toBe(200);

    const stored = await d1
      .prepare(
        'SELECT additions, deletions, changed_files, merged_by FROM pr_details WHERE thread_uri = ?',
      )
      .bind('gh:acme-core/engine#12')
      .first<{ additions: number; deletions: number; changed_files: number; merged_by: string }>();
    expect(stored).toEqual({
      additions: 2617,
      deletions: 1813,
      changed_files: 24,
      merged_by: 'bob',
    });

    const stats = await d1
      .prepare(
        "SELECT prs_merged, total_additions, total_deletions FROM contributor_stats WHERE github_login = 'alice' AND github_org = 'acme-core'",
      )
      .first<{ prs_merged: number; total_additions: number; total_deletions: number }>();
    expect(stats).toEqual({
      prs_merged: 1,
      total_additions: 2617,
      total_deletions: 1813,
    });

    const bobStats = await d1
      .prepare(
        "SELECT prs_reviewed, discussions_answered FROM contributor_stats WHERE github_login = 'bob' AND github_org = 'acme-core'",
      )
      .first<{ prs_reviewed: number; discussions_answered: number }>();
    expect(bobStats).toEqual({
      prs_reviewed: 1,
      discussions_answered: 1,
    });
  });

  it('chunks large batches respecting 25 threads / 100 comments limits and preserves UTF-8 boundaries', () => {
    const truncated = truncateBodyText('🚀'.repeat(100), 10);
    expect(new TextEncoder().encode(truncated).length).toBeLessThanOrEqual(10);
    expect(truncated).toBe('🚀🚀');

    const threads = Array.from({ length: 30 }, (_, index) => ({
      uri: `gh:acme-core/engine#${index + 1}`,
      kind: 'issue' as const,
      github_org: 'acme-core',
      repo_full_name: 'acme-core/engine',
      external_id: `acme-core/engine#${index + 1}`,
      number: index + 1,
      title: `Issue ${index + 1}`,
      body: '',
      state: 'open',
      author_handle: 'alice',
      author_github_login: 'alice',
      is_bot: false,
      labels: [],
      url: `https://github.com/acme-core/engine/issues/${index + 1}`,
      created_at: 1,
      updated_at: 1,
      closed_at: null,
    }));
    const comments = Array.from({ length: 120 }, (_, index) => ({
      id: `gh-ic:${index + 1}`,
      thread_uri: 'gh:acme-core/engine#1',
      kind: 'comment' as const,
      author_handle: 'alice',
      author_github_login: 'alice',
      is_bot: false,
      body: 'hi',
      created_at: 1,
      updated_at: 1,
    }));
    const chunks = chunkIngestBatch({ org: 'acme-core', threads, comments });
    expect(chunks).toHaveLength(4);
    expect(chunks[0].threads).toHaveLength(25);
    expect(chunks[1].threads).toHaveLength(5);
    expect(chunks[2].comments).toHaveLength(100);
    expect(chunks[3].comments).toHaveLength(20);
  });
});
