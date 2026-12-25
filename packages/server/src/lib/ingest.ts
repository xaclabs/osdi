import { contentHash } from './crypto';
import type { ExtractedLink } from './links';

export interface ThreadInput {
  uri: string;
  kind: 'issue' | 'pr' | 'discussion' | 'discord_post' | string;
  githubOrg: string;
  repoFullName?: string | null;
  channelId?: string | null;
  externalId: string;
  number?: number | null;
  title: string;
  body: string;
  state: string;
  authorHandle: string;
  authorGithubLogin?: string | null;
  isBot?: boolean | number;
  labels?: string[];
  url: string;
  meta?: unknown;
  createdAt: number;
  updatedAt: number;
  closedAt?: number | null;
}

export interface ThreadUpsertOptions {
  /** Discord reply sync must never wipe an already-known opening post with an empty body. */
  preserveEmptyBody?: boolean;
}

export async function buildThreadUpsert(
  db: D1Database,
  thread: ThreadInput,
  options: ThreadUpsertOptions = {},
): Promise<D1PreparedStatement> {
  const org = thread.githubOrg.toLowerCase();
  const repo = thread.repoFullName?.toLowerCase() ?? null;
  const authorLogin = thread.authorGithubLogin?.toLowerCase() ?? null;
  const labels = thread.labels ?? [];
  const metaJson =
    thread.meta === undefined || thread.meta === null ? null : JSON.stringify(thread.meta);
  const hash = await contentHash({
    kind: thread.kind,
    githubOrg: org,
    repoFullName: repo,
    channelId: thread.channelId ?? null,
    number: thread.number ?? null,
    title: thread.title,
    body: thread.body ?? '',
    state: thread.state,
    labels,
    url: thread.url,
    authorHandle: thread.authorHandle,
    authorGithubLogin: authorLogin,
    isBot: thread.isBot ? 1 : 0,
    closedAt: thread.closedAt ?? null,
    updatedAt: thread.updatedAt,
    meta: thread.meta ?? null,
  });
  const bodyUpdate = options.preserveEmptyBody
    ? "body = CASE WHEN excluded.body != '' THEN excluded.body ELSE threads.body END"
    : 'body = excluded.body';

  return db
    .prepare(
      `INSERT INTO threads (
         uri, kind, github_org, repo_full_name, channel_id, external_id, number,
         title, body, state, author_handle, author_github_login, is_bot, labels_json,
         comment_count, url, meta_json, content_hash, created_at, updated_at, closed_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(uri) DO UPDATE SET
         kind = excluded.kind,
         github_org = excluded.github_org,
         repo_full_name = COALESCE(excluded.repo_full_name, threads.repo_full_name),
         channel_id = COALESCE(excluded.channel_id, threads.channel_id),
         external_id = excluded.external_id,
         number = COALESCE(excluded.number, threads.number),
         title = excluded.title,
         ${bodyUpdate},
         state = CASE WHEN threads.state = 'merged' AND excluded.state = 'closed' THEN threads.state ELSE excluded.state END,
         author_handle = excluded.author_handle,
         author_github_login = COALESCE(excluded.author_github_login, threads.author_github_login),
         is_bot = excluded.is_bot,
         labels_json = excluded.labels_json,
         url = excluded.url,
         meta_json = COALESCE(excluded.meta_json, threads.meta_json),
         content_hash = excluded.content_hash,
         created_at = MIN(threads.created_at, excluded.created_at),
         updated_at = MAX(threads.updated_at, excluded.updated_at),
         closed_at = excluded.closed_at
       WHERE threads.content_hash != excluded.content_hash`,
    )
    .bind(
      thread.uri,
      thread.kind,
      org,
      repo,
      thread.channelId ?? null,
      thread.externalId,
      thread.number ?? null,
      thread.title,
      thread.body ?? '',
      thread.state,
      thread.authorHandle,
      authorLogin,
      thread.isBot ? 1 : 0,
      JSON.stringify(labels),
      thread.url,
      metaJson,
      hash,
      thread.createdAt,
      thread.updatedAt,
      thread.closedAt ?? null,
    );
}

export interface PrDetailsInput {
  threadUri: string;
  githubOrg: string;
  repoFullName: string;
  authorLogin: string;
  isDraft?: boolean | number;
  merged?: boolean | number;
  mergedAt?: number | null;
  mergedBy?: string | null;
  additions?: number;
  deletions?: number;
  changedFiles?: number;
  headRef?: string | null;
  baseRef?: string | null;
  /** When true (e.g. issue_comment parent), insert minimal row only if absent and never overwrite. */
  partial?: boolean;
}

export function buildPrDetailsUpsert(db: D1Database, pr: PrDetailsInput): D1PreparedStatement {
  const values = [
    pr.threadUri,
    pr.githubOrg.toLowerCase(),
    pr.repoFullName.toLowerCase(),
    pr.authorLogin.toLowerCase(),
    pr.isDraft ? 1 : 0,
    pr.merged ? 1 : 0,
    pr.mergedAt ?? null,
    pr.mergedBy?.toLowerCase() ?? null,
    pr.additions ?? 0,
    pr.deletions ?? 0,
    pr.changedFiles ?? 0,
    pr.headRef ?? null,
    pr.baseRef ?? null,
  ];
  if (pr.partial) {
    return db
      .prepare(
        `INSERT INTO pr_details (
           thread_uri, github_org, repo_full_name, author_login, is_draft, merged, merged_at, merged_by,
           additions, deletions, changed_files, review_count, first_response_ms, head_ref, base_ref
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, NULL, ?, ?)
         ON CONFLICT(thread_uri) DO NOTHING`,
      )
      .bind(...values);
  }
  return db
    .prepare(
      `INSERT INTO pr_details (
         thread_uri, github_org, repo_full_name, author_login, is_draft, merged, merged_at, merged_by,
         additions, deletions, changed_files, review_count, first_response_ms, head_ref, base_ref
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, NULL, ?, ?)
       ON CONFLICT(thread_uri) DO UPDATE SET
         github_org = excluded.github_org,
         repo_full_name = excluded.repo_full_name,
         author_login = excluded.author_login,
         is_draft = excluded.is_draft,
         merged = excluded.merged,
         merged_at = excluded.merged_at,
         merged_by = COALESCE(excluded.merged_by, pr_details.merged_by),
         additions = CASE
           WHEN excluded.additions = 0 AND excluded.deletions = 0 AND excluded.changed_files = 0
           THEN pr_details.additions
           ELSE excluded.additions
         END,
         deletions = CASE
           WHEN excluded.additions = 0 AND excluded.deletions = 0 AND excluded.changed_files = 0
           THEN pr_details.deletions
           ELSE excluded.deletions
         END,
         changed_files = CASE
           WHEN excluded.additions = 0 AND excluded.deletions = 0 AND excluded.changed_files = 0
           THEN pr_details.changed_files
           ELSE excluded.changed_files
         END,
         head_ref = COALESCE(excluded.head_ref, pr_details.head_ref),
         base_ref = COALESCE(excluded.base_ref, pr_details.base_ref)`,
    )
    .bind(...values);
}

export interface CommentInput {
  id: string;
  threadUri: string;
  kind: 'comment' | 'pr_review' | 'discussion_comment' | 'discord_reply' | string;
  authorHandle: string;
  authorGithubLogin?: string | null;
  isBot?: boolean | number;
  body: string;
  reviewState?: string | null;
  isAnswer?: boolean | number;
  url?: string | null;
  createdAt: number;
  updatedAt: number;
}

export async function buildCommentUpsert(
  db: D1Database,
  comment: CommentInput,
): Promise<D1PreparedStatement> {
  const authorLogin = comment.authorGithubLogin?.toLowerCase() ?? null;
  const hash = await contentHash({
    threadUri: comment.threadUri,
    body: comment.body,
    kind: comment.kind,
    authorHandle: comment.authorHandle,
    authorLogin,
    isBot: comment.isBot ? 1 : 0,
    reviewState: comment.reviewState ?? null,
    isAnswer: comment.isAnswer ? 1 : 0,
    url: comment.url ?? null,
    updatedAt: comment.updatedAt,
  });
  return db
    .prepare(
      `INSERT INTO thread_comments (
         id, thread_uri, kind, author_handle, author_github_login, is_bot, body,
         review_state, is_answer, url, content_hash, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         thread_uri = excluded.thread_uri,
         kind = excluded.kind,
         author_handle = excluded.author_handle,
         author_github_login = COALESCE(excluded.author_github_login, thread_comments.author_github_login),
         is_bot = excluded.is_bot,
         body = excluded.body,
         review_state = excluded.review_state,
         is_answer = excluded.is_answer,
         url = excluded.url,
         content_hash = excluded.content_hash,
         updated_at = MAX(thread_comments.updated_at, excluded.updated_at)
       WHERE thread_comments.content_hash != excluded.content_hash`,
    )
    .bind(
      comment.id,
      comment.threadUri,
      comment.kind,
      comment.authorHandle,
      authorLogin,
      comment.isBot ? 1 : 0,
      comment.body ?? '',
      comment.reviewState ?? null,
      comment.isAnswer ? 1 : 0,
      comment.url ?? null,
      hash,
      comment.createdAt,
      comment.updatedAt,
    );
}

export function buildLinkStatements(db: D1Database, links: ExtractedLink[]): D1PreparedStatement[] {
  return links.map((link) =>
    db
      .prepare(
        `INSERT OR IGNORE INTO thread_links (from_uri, to_uri, relation, detected_at)
         VALUES (?, ?, ?, ?)`,
      )
      .bind(link.fromUri, link.toUri, link.relation, link.detectedAt),
  );
}
