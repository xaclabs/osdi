import { dayUtc, isBotLogin } from './util';

export interface ContributorBucket {
  githubOrg: string;
  githubLogin: string;
}

export interface RollupBucket {
  day: string;
  githubOrg: string;
  repoFullName: string;
}

export interface TouchedState {
  contributors: Map<string, ContributorBucket>;
  rollups: Map<string, RollupBucket>;
  threads: Set<string>;
  /** key: `${githubOrg}:${login}` */
  avatars: Map<string, string>;
}

export function createTouched(): TouchedState {
  return {
    contributors: new Map(),
    rollups: new Map(),
    threads: new Set(),
    avatars: new Map(),
  };
}

function contributorKey(org: string, login: string): string {
  return `${org}\u0000${login}`;
}

function rollupKey(day: string, org: string, repo: string): string {
  return `${day}\u0000${org}\u0000${repo}`;
}

export function addContributorBucket(
  touched: TouchedState,
  githubOrg: string,
  githubLogin: string | null | undefined,
): void {
  if (!githubLogin) return;
  const org = githubOrg.toLowerCase();
  const login = githubLogin.toLowerCase();
  touched.contributors.set(contributorKey(org, login), { githubOrg: org, githubLogin: login });
}

export function addRollupBucket(
  touched: TouchedState,
  day: string,
  githubOrg: string,
  repoFullName: string | null | undefined,
): void {
  const org = githubOrg.toLowerCase();
  const repo = (repoFullName ?? '').toLowerCase();
  touched.rollups.set(rollupKey(day, org, repo), { day, githubOrg: org, repoFullName: repo });
}

export function addAvatarHint(
  touched: TouchedState,
  githubOrg: string,
  login: string,
  avatarUrl: string | null | undefined,
): void {
  if (!avatarUrl) return;
  touched.avatars.set(`${githubOrg.toLowerCase()}:${login.toLowerCase()}`, avatarUrl);
}

export interface ThreadTouchInput {
  uri: string;
  githubOrg: string;
  repoFullName?: string | null;
  authorGithubLogin?: string | null;
  createdAt: number;
  updatedAt: number;
  closedAt?: number | null;
}

export function touchThread(touched: TouchedState, thread: ThreadTouchInput): void {
  touched.threads.add(thread.uri);
  addContributorBucket(touched, thread.githubOrg, thread.authorGithubLogin);
  addRollupBucket(touched, dayUtc(thread.createdAt), thread.githubOrg, thread.repoFullName ?? '');
  if (thread.closedAt)
    addRollupBucket(touched, dayUtc(thread.closedAt), thread.githubOrg, thread.repoFullName ?? '');
}

export interface CommentTouchInput {
  threadUri: string;
  kind: string;
  authorGithubLogin?: string | null;
  createdAt: number;
  updatedAt: number;
}

export function touchComment(
  touched: TouchedState,
  comment: CommentTouchInput,
  threadOrg: string,
  threadRepoFullName: string | null | undefined,
): void {
  touched.threads.add(comment.threadUri);
  addContributorBucket(touched, threadOrg, comment.authorGithubLogin);
  if (comment.kind === 'pr_review') {
    addRollupBucket(touched, dayUtc(comment.createdAt), threadOrg, threadRepoFullName ?? '');
  }
}

export interface PrTouchInput {
  threadUri: string;
  githubOrg: string;
  repoFullName: string;
  authorLogin: string;
  merged?: number | boolean | null;
  mergedAt?: number | null;
  createdAt?: number;
  updatedAt?: number;
}

export function touchPrDetails(touched: TouchedState, pr: PrTouchInput): void {
  touched.threads.add(pr.threadUri);
  addContributorBucket(touched, pr.githubOrg, pr.authorLogin);
  if (pr.merged && pr.mergedAt) {
    addRollupBucket(touched, dayUtc(pr.mergedAt), pr.githubOrg, pr.repoFullName);
  }
}

export async function recomputeThreadCounters(
  db: D1Database,
  threadUris: Iterable<string>,
): Promise<void> {
  const uris = Array.from(new Set(threadUris));
  if (uris.length === 0) return;
  const chunkSize = 50;
  for (let offset = 0; offset < uris.length; offset += chunkSize) {
    const chunk = uris.slice(offset, offset + chunkSize);
    const placeholders = chunk.map(() => '?').join(',');
    const threadStmt = db
      .prepare(
        `SELECT t.uri, t.created_at,
           (SELECT COUNT(*) FROM thread_comments c WHERE c.thread_uri = t.uri) AS comment_count
         FROM threads t WHERE t.uri IN (${placeholders})`,
      )
      .bind(...chunk);
    const prStmt = db
      .prepare(
        `SELECT pd.thread_uri, pd.author_login, t.created_at,
           (SELECT COUNT(*) FROM thread_comments c
            WHERE c.thread_uri = pd.thread_uri
              AND c.kind = 'pr_review'
              AND c.is_bot = 0
              AND UPPER(COALESCE(c.review_state, '')) != 'DISMISSED'
              AND (c.author_github_login IS NULL OR LOWER(c.author_github_login) != LOWER(pd.author_login))) AS review_count,
           (SELECT MIN(c.created_at) FROM thread_comments c
            WHERE c.thread_uri = pd.thread_uri
              AND c.is_bot = 0
              AND c.kind IN ('comment', 'pr_review')
              AND c.created_at >= t.created_at
              AND c.author_github_login IS NOT NULL
              AND LOWER(c.author_github_login) != LOWER(pd.author_login)) AS first_at
         FROM pr_details pd JOIN threads t ON t.uri = pd.thread_uri
         WHERE pd.thread_uri IN (${placeholders})`,
      )
      .bind(...chunk);
    const [threadResult, prResult] = (await db.batch([threadStmt, prStmt])) as unknown as Array<{
      results?: Array<Record<string, unknown>>;
    }>;
    const updateStatements: D1PreparedStatement[] = [];
    for (const row of threadResult?.results ?? []) {
      updateStatements.push(
        db
          .prepare('UPDATE threads SET comment_count = ? WHERE uri = ?')
          .bind(Number(row.comment_count ?? 0), String(row.uri)),
      );
    }
    for (const row of prResult?.results ?? []) {
      const firstAt =
        row.first_at === null || row.first_at === undefined ? null : Number(row.first_at);
      const createdAt = Number(row.created_at ?? 0);
      const firstResponseMs = firstAt !== null ? Math.max(0, firstAt - createdAt) : null;
      updateStatements.push(
        db
          .prepare(
            'UPDATE pr_details SET review_count = ?, first_response_ms = ? WHERE thread_uri = ?',
          )
          .bind(Number(row.review_count ?? 0), firstResponseMs, String(row.thread_uri)),
      );
    }
    if (updateStatements.length > 0) await db.batch(updateStatements);
  }
}

export async function recomputeContributor(
  db: D1Database,
  bucket: ContributorBucket,
  now: number,
  avatarUrl?: string | null,
): Promise<void> {
  const { githubOrg, githubLogin } = bucket;
  const threadStmt = db
    .prepare(
      `SELECT
         COALESCE(SUM(CASE WHEN kind = 'pr' THEN 1 ELSE 0 END), 0) AS prs_opened,
         COALESCE(SUM(CASE WHEN kind = 'issue' THEN 1 ELSE 0 END), 0) AS issues_opened,
         COALESCE(SUM(CASE WHEN kind = 'discussion' THEN 1 ELSE 0 END), 0) AS discussions_opened,
         COALESCE(SUM(CASE WHEN kind = 'discord_post' THEN 1 ELSE 0 END), 0) AS discord_posts_opened,
         MIN(created_at) AS min_created,
         MAX(updated_at) AS max_updated,
         COALESCE(MAX(is_bot), 0) AS max_bot
       FROM threads
       WHERE github_org = ? AND author_github_login = ?`,
    )
    .bind(githubOrg, githubLogin);

  const mergedStmt = db
    .prepare(
      `SELECT
         COUNT(*) AS prs_merged,
         COALESCE(SUM(pd.additions), 0) AS total_additions,
         COALESCE(SUM(pd.deletions), 0) AS total_deletions,
         MAX(pd.merged_at) AS max_merged_at,
         COALESCE(MAX(t.is_bot), 0) AS max_bot
       FROM pr_details pd
       JOIN threads t ON t.uri = pd.thread_uri
       WHERE pd.github_org = ? AND pd.author_login = ? AND pd.merged = 1`,
    )
    .bind(githubOrg, githubLogin);

  const commentStmt = db
    .prepare(
      `SELECT
         COALESCE(SUM(CASE WHEN c.kind = 'pr_review'
           AND c.is_bot = 0
           AND UPPER(COALESCE(c.review_state, '')) != 'DISMISSED'
           AND (pd.author_login IS NULL OR LOWER(c.author_github_login) != LOWER(pd.author_login))
           THEN 1 ELSE 0 END), 0) AS prs_reviewed,
         COALESCE(SUM(CASE WHEN c.kind = 'discussion_comment' AND c.is_answer = 1 THEN 1 ELSE 0 END), 0) AS discussions_answered,
         COUNT(DISTINCT CASE
           WHEN t.kind = 'issue'
             AND c.kind = 'comment'
             AND c.is_bot = 0
             AND (t.author_github_login IS NULL OR LOWER(c.author_github_login) != LOWER(t.author_github_login))
           THEN c.thread_uri
           ELSE NULL
         END) AS issues_replied,
         COUNT(DISTINCT CASE
           WHEN ((t.kind = 'discussion' AND c.kind = 'discussion_comment')
              OR (t.kind = 'discord_post' AND c.kind = 'discord_reply'))
             AND c.is_bot = 0
             AND (t.author_github_login IS NULL OR LOWER(c.author_github_login) != LOWER(t.author_github_login))
           THEN c.thread_uri
           ELSE NULL
         END) AS community_replied,
         MIN(c.created_at) AS min_created,
         MAX(c.updated_at) AS max_updated,
         COALESCE(MAX(c.is_bot), 0) AS max_bot
       FROM thread_comments c
       JOIN threads t ON t.uri = c.thread_uri
       LEFT JOIN pr_details pd ON pd.thread_uri = c.thread_uri
       WHERE t.github_org = ? AND c.author_github_login = ?`,
    )
    .bind(githubOrg, githubLogin);

  const [threadResult, mergedResult, commentResult] = (await db.batch([
    threadStmt,
    mergedStmt,
    commentStmt,
  ])) as unknown as Array<{ results?: Array<Record<string, any>> }>;
  const threadRow = threadResult?.results?.[0] as
    | {
        prs_opened: number;
        issues_opened: number;
        discussions_opened: number;
        discord_posts_opened: number;
        min_created: number | null;
        max_updated: number | null;
        max_bot: number;
      }
    | undefined;
  const mergedRow = mergedResult?.results?.[0] as
    | {
        prs_merged: number;
        total_additions: number;
        total_deletions: number;
        max_merged_at: number | null;
        max_bot: number;
      }
    | undefined;
  const commentRow = commentResult?.results?.[0] as
    | {
        prs_reviewed: number;
        discussions_answered: number;
        issues_replied: number;
        community_replied: number;
        min_created: number | null;
        max_updated: number | null;
        max_bot: number;
      }
    | undefined;

  const minTimes = [threadRow?.min_created, commentRow?.min_created].filter(
    (value): value is number => typeof value === 'number' && Number.isFinite(value),
  );
  const maxTimes = [
    threadRow?.max_updated,
    mergedRow?.max_merged_at,
    commentRow?.max_updated,
  ].filter((value): value is number => typeof value === 'number' && Number.isFinite(value));

  if (minTimes.length === 0 && maxTimes.length === 0) {
    await db
      .prepare('DELETE FROM contributor_stats WHERE github_login = ? AND github_org = ?')
      .bind(githubLogin, githubOrg)
      .run();
    return;
  }

  const firstSeenAt = minTimes.length > 0 ? Math.min(...minTimes) : now;
  const lastActiveAt = maxTimes.length > 0 ? Math.max(...maxTimes) : firstSeenAt;
  const isBot =
    isBotLogin(githubLogin) ||
    Number(threadRow?.max_bot ?? 0) === 1 ||
    Number(mergedRow?.max_bot ?? 0) === 1 ||
    Number(commentRow?.max_bot ?? 0) === 1
      ? 1
      : 0;
  const resolvedAvatar =
    avatarUrl ?? `https://avatars.githubusercontent.com/${encodeURIComponent(githubLogin)}`;

  await db
    .prepare(
      `INSERT INTO contributor_stats (
         github_login, github_org, is_bot, avatar_url,
         prs_opened, prs_merged, prs_reviewed, issues_opened,
         discussions_opened, discussions_answered,
         issues_replied, discord_posts_opened, community_replied,
         total_additions, total_deletions,
         first_seen_at, last_active_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(github_login, github_org) DO UPDATE SET
         is_bot = excluded.is_bot,
         avatar_url = COALESCE(excluded.avatar_url, contributor_stats.avatar_url),
         prs_opened = excluded.prs_opened,
         prs_merged = excluded.prs_merged,
         prs_reviewed = excluded.prs_reviewed,
         issues_opened = excluded.issues_opened,
         discussions_opened = excluded.discussions_opened,
         discussions_answered = excluded.discussions_answered,
         issues_replied = excluded.issues_replied,
         discord_posts_opened = excluded.discord_posts_opened,
         community_replied = excluded.community_replied,
         total_additions = excluded.total_additions,
         total_deletions = excluded.total_deletions,
         first_seen_at = excluded.first_seen_at,
         last_active_at = excluded.last_active_at,
         updated_at = excluded.updated_at`,
    )
    .bind(
      githubLogin,
      githubOrg,
      isBot,
      resolvedAvatar,
      Number(threadRow?.prs_opened ?? 0),
      Number(mergedRow?.prs_merged ?? 0),
      Number(commentRow?.prs_reviewed ?? 0),
      Number(threadRow?.issues_opened ?? 0),
      Number(threadRow?.discussions_opened ?? 0),
      Number(commentRow?.discussions_answered ?? 0),
      Number(commentRow?.issues_replied ?? 0),
      Number(threadRow?.discord_posts_opened ?? 0),
      Number(commentRow?.community_replied ?? 0),
      Number(mergedRow?.total_additions ?? 0),
      Number(mergedRow?.total_deletions ?? 0),
      firstSeenAt,
      lastActiveAt,
      now,
    )
    .run();
}

export async function recomputeRollup(db: D1Database, bucket: RollupBucket): Promise<void> {
  const { day, githubOrg, repoFullName } = bucket;
  const start = Date.parse(`${day}T00:00:00.000Z`);
  const end = start + 86_400_000;
  if (!Number.isFinite(start)) return;
  const repoClause =
    repoFullName === ''
      ? "(t.repo_full_name IS NULL OR t.repo_full_name = '')"
      : 't.repo_full_name = ?';
  const repoParams: string[] = repoFullName === '' ? [] : [repoFullName];

  const threadsStmt = db
    .prepare(
      `SELECT
         COALESCE(SUM(CASE WHEN t.kind = 'pr' AND t.is_bot = 0 AND t.created_at >= ? AND t.created_at < ? THEN 1 ELSE 0 END), 0) AS prs_opened,
         COALESCE(SUM(CASE WHEN t.kind = 'issue' AND t.is_bot = 0 AND t.created_at >= ? AND t.created_at < ? THEN 1 ELSE 0 END), 0) AS issues_opened,
         COALESCE(SUM(CASE WHEN t.kind = 'discussion' AND t.is_bot = 0 AND t.created_at >= ? AND t.created_at < ? THEN 1 ELSE 0 END), 0) AS discussions,
         COALESCE(SUM(CASE WHEN t.kind = 'discord_post' AND t.is_bot = 0 AND t.created_at >= ? AND t.created_at < ? THEN 1 ELSE 0 END), 0) AS community_posts,
         COALESCE(SUM(CASE WHEN t.kind = 'issue' AND t.is_bot = 0 AND t.closed_at >= ? AND t.closed_at < ? THEN 1 ELSE 0 END), 0) AS issues_closed
       FROM threads t
       WHERE t.github_org = ? AND ${repoClause}`,
    )
    .bind(start, end, start, end, start, end, start, end, start, end, githubOrg, ...repoParams);

  const eventsStmt = db
    .prepare(
      `SELECT
         (SELECT COUNT(*) FROM pr_details pd JOIN threads t ON t.uri = pd.thread_uri
          WHERE pd.github_org = ? AND pd.merged = 1 AND t.is_bot = 0
            AND pd.merged_at >= ? AND pd.merged_at < ? AND ${repoClause}) AS prs_merged,
         (SELECT COUNT(*) FROM thread_comments c JOIN threads t ON t.uri = c.thread_uri
          LEFT JOIN pr_details pd ON pd.thread_uri = c.thread_uri
          WHERE t.github_org = ? AND c.kind = 'pr_review' AND c.is_bot = 0
            AND UPPER(COALESCE(c.review_state, '')) != 'DISMISSED'
            AND (pd.author_login IS NULL OR LOWER(c.author_github_login) != LOWER(pd.author_login))
            AND c.created_at >= ? AND c.created_at < ? AND ${repoClause}) AS pr_reviews`,
    )
    .bind(githubOrg, start, end, ...repoParams, githubOrg, start, end, ...repoParams);

  const [threadsResult, eventsResult] = (await db.batch([
    threadsStmt,
    eventsStmt,
  ])) as unknown as Array<{
    results?: Array<Record<string, unknown>>;
  }>;
  const threadsRow = threadsResult?.results?.[0] ?? {};
  const eventsRow = eventsResult?.results?.[0] ?? {};
  const prsOpened = Number(threadsRow.prs_opened ?? 0);
  const issuesOpened = Number(threadsRow.issues_opened ?? 0);
  const discussions = Number(threadsRow.discussions ?? 0);
  const communityPosts = Number(threadsRow.community_posts ?? 0);
  const issuesClosed = Number(threadsRow.issues_closed ?? 0);
  const prsMerged = Number(eventsRow.prs_merged ?? 0);
  const prReviews = Number(eventsRow.pr_reviews ?? 0);

  if (
    prsOpened +
      prsMerged +
      prReviews +
      issuesOpened +
      issuesClosed +
      discussions +
      communityPosts ===
    0
  ) {
    await db
      .prepare(
        'DELETE FROM activity_rollups WHERE day = ? AND github_org = ? AND repo_full_name = ?',
      )
      .bind(day, githubOrg, repoFullName)
      .run();
    return;
  }

  await db
    .prepare(
      `INSERT INTO activity_rollups (
         day, github_org, repo_full_name,
         prs_opened, prs_merged, pr_reviews, issues_opened, issues_closed, discussions, community_posts
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(day, github_org, repo_full_name) DO UPDATE SET
         prs_opened = excluded.prs_opened,
         prs_merged = excluded.prs_merged,
         pr_reviews = excluded.pr_reviews,
         issues_opened = excluded.issues_opened,
         issues_closed = excluded.issues_closed,
         discussions = excluded.discussions,
         community_posts = excluded.community_posts`,
    )
    .bind(
      day,
      githubOrg,
      repoFullName,
      prsOpened,
      prsMerged,
      prReviews,
      issuesOpened,
      issuesClosed,
      discussions,
      communityPosts,
    )
    .run();
}

export async function recomputeTouched(
  db: D1Database,
  touched: TouchedState,
  now: number = Date.now(),
): Promise<void> {
  await recomputeThreadCounters(db, touched.threads);
  for (const bucket of touched.contributors.values()) {
    const avatar = touched.avatars.get(`${bucket.githubOrg}:${bucket.githubLogin}`) ?? null;
    await recomputeContributor(db, bucket, now, avatar);
  }
  for (const bucket of touched.rollups.values()) {
    await recomputeRollup(db, bucket);
  }
}

export async function collectAllBuckets(db: D1Database, orgs: string[]): Promise<TouchedState> {
  const touched = createTouched();
  if (orgs.length === 0) return touched;
  const placeholders = orgs.map(() => '?').join(',');

  const threadRows = await db
    .prepare(
      `SELECT uri, github_org, repo_full_name, author_github_login, is_bot, created_at, updated_at, closed_at
       FROM threads WHERE github_org IN (${placeholders})`,
    )
    .bind(...orgs)
    .all<{
      uri: string;
      github_org: string;
      repo_full_name: string | null;
      author_github_login: string | null;
      is_bot: number;
      created_at: number;
      updated_at: number;
      closed_at: number | null;
    }>();
  const threadMap = new Map<string, { org: string; repo: string | null }>();
  for (const row of threadRows.results ?? []) {
    threadMap.set(row.uri, { org: row.github_org, repo: row.repo_full_name });
    touchThread(touched, {
      uri: row.uri,
      githubOrg: row.github_org,
      repoFullName: row.repo_full_name,
      authorGithubLogin: row.author_github_login,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      closedAt: row.closed_at,
    });
  }

  const prRows = await db
    .prepare(
      `SELECT pd.thread_uri, pd.github_org, pd.repo_full_name, pd.author_login, pd.merged, pd.merged_at
       FROM pr_details pd JOIN threads t ON t.uri = pd.thread_uri WHERE pd.github_org IN (${placeholders})`,
    )
    .bind(...orgs)
    .all<{
      thread_uri: string;
      github_org: string;
      repo_full_name: string;
      author_login: string;
      merged: number;
      merged_at: number | null;
    }>();
  for (const row of prRows.results ?? []) {
    touchPrDetails(touched, {
      threadUri: row.thread_uri,
      githubOrg: row.github_org,
      repoFullName: row.repo_full_name,
      authorLogin: row.author_login,
      merged: row.merged,
      mergedAt: row.merged_at,
    });
  }

  const commentRows = await db
    .prepare(
      `SELECT c.thread_uri, c.kind, c.author_github_login, c.created_at, c.updated_at
       FROM thread_comments c JOIN threads t ON t.uri = c.thread_uri WHERE t.github_org IN (${placeholders})`,
    )
    .bind(...orgs)
    .all<{
      thread_uri: string;
      kind: string;
      author_github_login: string | null;
      created_at: number;
      updated_at: number;
    }>();
  for (const row of commentRows.results ?? []) {
    const thread = threadMap.get(row.thread_uri);
    if (!thread) continue;
    touchComment(
      touched,
      {
        threadUri: row.thread_uri,
        kind: row.kind,
        authorGithubLogin: row.author_github_login,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
      },
      thread.org,
      thread.repo,
    );
  }

  return touched;
}
