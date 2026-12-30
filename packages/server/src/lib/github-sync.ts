/**
 * Canonical GitHub GraphQL sync engine shared by self-hosted Cron, OSDI Cloud
 * Edge Queue consumers, and backfill/cleanup scripts.
 *
 * Emits normalized payloads matching `POST /api/internal/ingest/batch` so
 * every sync path converges on a single ingestion contract with complete PR
 * line-of-code stats, reviews, comments, and strict public/non-bot guardrails.
 */
import { isBotLogin, toMs, toMsOrNull } from './util';

export const GITHUB_GRAPHQL_URL = 'https://api.github.com/graphql';
export const MAX_FTS_BODY_BYTES = 16 * 1024;
export const DEFAULT_INGEST_MAX_THREADS = 25;
export const DEFAULT_INGEST_MAX_COMMENTS = 100;

export class GithubSyncHttpError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly resetAt: number | null = null,
  ) {
    super(message);
    this.name = 'GithubSyncHttpError';
  }
}

export interface IngestPrDetailsPayload {
  author_login: string;
  is_draft: boolean;
  merged: boolean;
  merged_at: number | null;
  merged_by: string | null;
  additions: number;
  deletions: number;
  changed_files: number;
  head_ref: string | null;
  base_ref: string | null;
}

export interface IngestCommentPayload {
  id: string;
  thread_uri: string;
  kind: 'comment' | 'pr_review' | 'discussion_comment' | 'discord_reply';
  author_handle: string;
  author_github_login: string | null;
  is_bot: boolean;
  body: string;
  review_state?: string | null;
  is_answer?: boolean;
  url?: string | null;
  created_at: number;
  updated_at: number;
}

export interface IngestThreadPayload {
  uri: string;
  kind: 'pr' | 'issue' | 'discussion' | 'discord_post';
  github_org: string;
  repo_full_name: string | null;
  channel_id?: string | null;
  external_id: string;
  number: number | null;
  title: string;
  body: string;
  state: string;
  author_handle: string;
  author_github_login: string | null;
  author_avatar_url?: string | null;
  is_bot: boolean;
  labels: string[];
  url: string;
  meta?: Record<string, unknown> | null;
  created_at: number;
  updated_at: number;
  closed_at: number | null;
  pr_details?: IngestPrDetailsPayload;
}

export interface IngestBatchPayload {
  mode: 'ingest';
  org: string;
  recompute?: boolean;
  threads: IngestThreadPayload[];
  comments: IngestCommentPayload[];
}

export interface FetchGithubSyncBatchOptions {
  org: string;
  /** Optional `owner/repo` scope. When omitted, queries all accessible public repos in `org`. */
  repoFullName?: string | null;
  /** Inclusive lower bound on `updatedAt` (ISO timestamp or ms epoch). */
  since?: string | number | null;
  /** GitHub App installation token or PAT (required by GitHub GraphQL API). */
  token: string;
  fetchImpl?: typeof fetch;
  /** GraphQL endpoint override (defaults to `https://api.github.com/graphql`). */
  graphqlUrl?: string;
  /** Max pages to fetch for issues/PRs (default 4). */
  maxPages?: number;
  /** Items per page (1..50, default 25). */
  pageSize?: number;
  /** Also fetch GitHub Discussions best-effort (default false). */
  includeDiscussions?: boolean;
  /** Max pages to fetch for discussions when enabled (default 2). */
  maxDiscussionPages?: number;
  /** UTF-8 byte cap for stored thread/comment bodies (default 16 KB). */
  maxBodyBytes?: number;
  /** User-Agent header value (default `osdi-server`). */
  userAgent?: string;
  /** Reference clock in ms epoch. */
  now?: number;
}

export interface FetchGithubSyncBatchResult {
  org: string;
  threads: IngestThreadPayload[];
  comments: IngestCommentPayload[];
  pagesFetched: number;
  hasNextPage: boolean;
  endCursor: string | null;
  rateLimited: boolean;
  resetAt: number | null;
  budgetExhausted: boolean;
}

interface GraphqlAuthor {
  __typename?: string | null;
  login?: string | null;
  avatarUrl?: string | null;
}

interface GraphqlCommentNode {
  id?: string | null;
  databaseId?: number | null;
  body?: string | null;
  createdAt?: string | null;
  updatedAt?: string | null;
  url?: string | null;
  isAnswer?: boolean | null;
  author?: GraphqlAuthor | null;
}

interface GraphqlReviewNode {
  id?: string | null;
  databaseId?: number | null;
  state?: string | null;
  body?: string | null;
  createdAt?: string | null;
  submittedAt?: string | null;
  url?: string | null;
  author?: GraphqlAuthor | null;
}

interface GraphqlSearchNode {
  __typename?: string | null;
  id?: string | null;
  number?: number | null;
  title?: string | null;
  body?: string | null;
  state?: string | null;
  closed?: boolean | null;
  createdAt?: string | null;
  updatedAt?: string | null;
  closedAt?: string | null;
  mergedAt?: string | null;
  merged?: boolean | null;
  isDraft?: boolean | null;
  additions?: number | null;
  deletions?: number | null;
  changedFiles?: number | null;
  headRefName?: string | null;
  baseRefName?: string | null;
  mergedBy?: GraphqlAuthor | null;
  url?: string | null;
  author?: GraphqlAuthor | null;
  repository?: {
    nameWithOwner?: string | null;
    isPrivate?: boolean | null;
  } | null;
  category?: {
    slug?: string | null;
    name?: string | null;
  } | null;
  labels?: {
    nodes?: Array<{ name?: string | null } | null> | null;
  } | null;
  comments?: {
    nodes?: Array<GraphqlCommentNode | null> | null;
  } | null;
  reviews?: {
    nodes?: Array<GraphqlReviewNode | null> | null;
  } | null;
}

interface GraphqlSearchResponse {
  data?: {
    search?: {
      pageInfo?: {
        hasNextPage?: boolean | null;
        endCursor?: string | null;
      } | null;
      nodes?: Array<GraphqlSearchNode | null> | null;
    } | null;
  } | null;
  errors?: Array<{
    type?: string | null;
    message?: string | null;
  }> | null;
}

const GITHUB_ISSUE_SEARCH_QUERY = `
query($q: String!, $first: Int!, $cursor: String) {
  search(query: $q, type: ISSUE, first: $first, after: $cursor) {
    pageInfo { hasNextPage endCursor }
    nodes {
      __typename
      ... on Issue {
        id
        number
        title
        body
        state
        createdAt
        updatedAt
        closedAt
        url
        author { __typename login avatarUrl }
        repository { nameWithOwner isPrivate }
        labels(first: 20) { nodes { name } }
        comments(first: 100) {
          nodes {
            id
            databaseId
            body
            createdAt
            updatedAt
            url
            author { __typename login }
          }
        }
      }
      ... on PullRequest {
        id
        number
        title
        body
        state
        createdAt
        updatedAt
        closedAt
        mergedAt
        merged
        isDraft
        additions
        deletions
        changedFiles
        headRefName
        baseRefName
        mergedBy { __typename login }
        url
        author { __typename login avatarUrl }
        repository { nameWithOwner isPrivate }
        labels(first: 20) { nodes { name } }
        comments(first: 100) {
          nodes {
            id
            databaseId
            body
            createdAt
            updatedAt
            url
            author { __typename login }
          }
        }
        reviews(first: 50) {
          nodes {
            id
            databaseId
            state
            body
            createdAt
            submittedAt
            url
            author { __typename login }
          }
        }
      }
    }
  }
}`;

const GITHUB_DISCUSSION_SEARCH_QUERY = `
query($q: String!, $first: Int!, $cursor: String) {
  search(query: $q, type: DISCUSSION, first: $first, after: $cursor) {
    pageInfo { hasNextPage endCursor }
    nodes {
      __typename
      ... on Discussion {
        id
        number
        title
        body
        closed
        createdAt
        updatedAt
        url
        author { __typename login avatarUrl }
        repository { nameWithOwner isPrivate }
        category { slug name }
        labels(first: 20) { nodes { name } }
        comments(first: 100) {
          nodes {
            id
            databaseId
            body
            createdAt
            updatedAt
            url
            isAnswer
            author { __typename login }
          }
        }
      }
    }
  }
}`;

/** UTF-8 byte-safe truncation matching the 16 KB FTS5 guard. */
export function truncateBodyText(body: string, maxBytes: number = MAX_FTS_BODY_BYTES): string {
  if (!body) return '';
  const encoder = new TextEncoder();
  const bytes = encoder.encode(body);
  if (bytes.length <= maxBytes) return body;
  let end = maxBytes;
  while (end > 0 && (bytes[end] & 0xc0) === 0x80) end -= 1;
  return new TextDecoder().decode(bytes.slice(0, end));
}

function isBotGraphqlAuthor(author: GraphqlAuthor | null | undefined): boolean {
  if (!author) return false;
  if (typeof author.__typename === 'string' && author.__typename.toLowerCase() === 'bot') {
    return true;
  }
  return isBotLogin(author.login);
}

function normalizeLogin(author: GraphqlAuthor | null | undefined): string | null {
  if (!author || typeof author.login !== 'string') return null;
  const trimmed = author.login.trim().toLowerCase();
  return trimmed.length > 0 ? trimmed : null;
}

function normalizeHandle(author: GraphqlAuthor | null | undefined): string {
  if (author && typeof author.login === 'string' && author.login.trim().length > 0) {
    return author.login.trim();
  }
  return 'ghost';
}

function extractLabels(labels: GraphqlSearchNode['labels']): string[] {
  const nodes = labels?.nodes;
  if (!Array.isArray(nodes)) return [];
  const out: string[] = [];
  for (const node of nodes) {
    const name = typeof node?.name === 'string' ? node.name.trim() : '';
    if (name) out.push(name);
  }
  return Array.from(new Set(out));
}

function inspectRateLimit(
  response: Response,
  now: number,
): { rateLimited: boolean; resetAt: number | null } {
  const remainingHeader = response.headers.get('x-ratelimit-remaining');
  const resetHeader = response.headers.get('x-ratelimit-reset');
  const resetSeconds = resetHeader !== null ? Number(resetHeader) : Number.NaN;
  const parsedResetAt =
    Number.isFinite(resetSeconds) && resetSeconds > 0 ? resetSeconds * 1000 : null;
  if (remainingHeader === null) return { rateLimited: false, resetAt: parsedResetAt };
  const remaining = Number(remainingHeader);
  if (!Number.isFinite(remaining) || remaining >= 200) {
    return { rateLimited: false, resetAt: parsedResetAt };
  }
  return { rateLimited: true, resetAt: parsedResetAt ?? now + 10 * 60 * 1000 };
}

function formatSinceQualifier(since: string | number | null | undefined): string | null {
  if (since === null || since === undefined || since === '') return null;
  const ms = toMsOrNull(since);
  if (ms === null) return null;
  return new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');
}

function buildSearchQuery(
  org: string,
  repoFullName: string | null,
  sinceIso: string | null,
): string {
  const parts = [repoFullName ? `repo:${repoFullName}` : `org:${org}`, 'is:public'];
  if (sinceIso) parts.push(`updated:>=${sinceIso}`);
  parts.push('sort:updated-desc');
  return parts.join(' ');
}

function isBudgetExhaustedError(error: unknown): boolean {
  return Boolean(
    error &&
      typeof error === 'object' &&
      'name' in error &&
      (error as { name?: unknown }).name === 'BudgetExhaustedError',
  );
}

function isForbiddenGraphqlError(
  errors: Array<{ type?: string | null; message?: string | null }> | null | undefined,
): boolean {
  if (!Array.isArray(errors) || errors.length === 0) return false;
  return errors.every((entry) => {
    const type = String(entry?.type ?? '').toUpperCase();
    const message = String(entry?.message ?? '').toLowerCase();
    return (
      type === 'FORBIDDEN' ||
      type === 'INSUFFICIENT_SCOPES' ||
      message.includes('resource not accessible') ||
      message.includes('forbidden')
    );
  });
}

function normalizeNode(
  node: GraphqlSearchNode,
  org: string,
  expectedRepo: string | null,
  isDiscussion: boolean,
  cutoffMs: number | null,
  maxBodyBytes: number,
  now: number,
): { thread: IngestThreadPayload; comments: IngestCommentPayload[] } | null {
  if (!node || typeof node !== 'object') return null;
  if (node.repository?.isPrivate === true) return null;
  const repoFullName =
    typeof node.repository?.nameWithOwner === 'string'
      ? node.repository.nameWithOwner.trim().toLowerCase()
      : '';
  if (!repoFullName?.startsWith(`${org}/`)) return null;
  if (expectedRepo && repoFullName !== expectedRepo) return null;
  if (isBotGraphqlAuthor(node.author)) return null;

  const number =
    typeof node.number === 'number' && Number.isFinite(node.number)
      ? Math.trunc(node.number)
      : null;
  if (number === null || number <= 0) return null;

  const createdAt = toMs(node.createdAt, now);
  const updatedAt = toMs(node.updatedAt, createdAt);
  if (cutoffMs !== null && updatedAt < cutoffMs) return null;

  const typename = String(node.__typename ?? '').toLowerCase();
  const kind: 'pr' | 'issue' | 'discussion' =
    isDiscussion || typename === 'discussion'
      ? 'discussion'
      : typename === 'pullrequest' ||
          node.merged === true ||
          node.mergedAt ||
          (typeof node.id === 'string' && node.id.startsWith('PR_'))
        ? 'pr'
        : 'issue';

  const uri =
    kind === 'discussion' ? `disc:${repoFullName}#${number}` : `gh:${repoFullName}#${number}`;
  const authorLogin = normalizeLogin(node.author);
  const authorHandle = normalizeHandle(node.author);
  const avatarUrl =
    typeof node.author?.avatarUrl === 'string' && node.author.avatarUrl.trim().length > 0
      ? node.author.avatarUrl.trim()
      : null;
  const labels = extractLabels(node.labels);
  const body = truncateBodyText(String(node.body ?? ''), maxBodyBytes);
  const closedAt = toMsOrNull(node.closedAt);

  let state: string;
  let prDetails: IngestPrDetailsPayload | undefined;
  let meta: Record<string, unknown> | null = null;
  let url = typeof node.url === 'string' && node.url.trim().length > 0 ? node.url.trim() : '';

  if (kind === 'pr') {
    const merged =
      node.merged === true ||
      Boolean(node.mergedAt) ||
      String(node.state ?? '').toUpperCase() === 'MERGED';
    const mergedAt = toMsOrNull(node.mergedAt);
    const rawState = String(node.state ?? '').toUpperCase();
    state = merged ? 'merged' : rawState === 'CLOSED' ? 'closed' : 'open';
    const isDraft = node.isDraft === true;
    meta = { draft: isDraft };
    if (!url) url = `https://github.com/${repoFullName}/pull/${number}`;
    prDetails = {
      author_login: authorLogin ?? authorHandle.toLowerCase(),
      is_draft: isDraft,
      merged,
      merged_at: mergedAt,
      merged_by: normalizeLogin(node.mergedBy),
      additions:
        typeof node.additions === 'number' && Number.isFinite(node.additions)
          ? Math.max(0, Math.trunc(node.additions))
          : 0,
      deletions:
        typeof node.deletions === 'number' && Number.isFinite(node.deletions)
          ? Math.max(0, Math.trunc(node.deletions))
          : 0,
      changed_files:
        typeof node.changedFiles === 'number' && Number.isFinite(node.changedFiles)
          ? Math.max(0, Math.trunc(node.changedFiles))
          : 0,
      head_ref: typeof node.headRefName === 'string' && node.headRefName ? node.headRefName : null,
      base_ref: typeof node.baseRefName === 'string' && node.baseRefName ? node.baseRefName : null,
    };
  } else if (kind === 'discussion') {
    state =
      node.closed === true || String(node.state ?? '').toUpperCase() === 'CLOSED'
        ? 'closed'
        : 'open';
    if (node.category?.slug || node.category?.name) {
      meta = {
        ...(node.category.slug ? { category_slug: node.category.slug } : {}),
        ...(node.category.name ? { category_name: node.category.name } : {}),
      };
    }
    if (!url) url = `https://github.com/${repoFullName}/discussions/${number}`;
  } else {
    state = String(node.state ?? '').toUpperCase() === 'CLOSED' ? 'closed' : 'open';
    if (!url) url = `https://github.com/${repoFullName}/issues/${number}`;
  }

  const thread: IngestThreadPayload = {
    uri,
    kind,
    github_org: org,
    repo_full_name: repoFullName,
    external_id: `${repoFullName}#${number}`,
    number,
    title: String(node.title ?? ''),
    body,
    state,
    author_handle: authorHandle,
    author_github_login: authorLogin,
    ...(avatarUrl ? { author_avatar_url: avatarUrl } : {}),
    is_bot: false,
    labels,
    url,
    ...(meta ? { meta } : {}),
    created_at: createdAt,
    updated_at: updatedAt,
    closed_at: kind === 'pr' ? (prDetails?.merged_at ?? closedAt) : closedAt,
    ...(prDetails ? { pr_details: prDetails } : {}),
  };

  const comments: IngestCommentPayload[] = [];
  const commentPrefix = kind === 'discussion' ? 'gh-dc:' : 'gh-ic:';
  const commentKind: 'comment' | 'discussion_comment' =
    kind === 'discussion' ? 'discussion_comment' : 'comment';

  for (const rawComment of node.comments?.nodes ?? []) {
    if (!rawComment || typeof rawComment !== 'object') continue;
    if (isBotGraphqlAuthor(rawComment.author)) continue;
    const rawId =
      typeof rawComment.databaseId === 'number' && rawComment.databaseId > 0
        ? String(rawComment.databaseId)
        : typeof rawComment.id === 'string'
          ? rawComment.id.trim()
          : '';
    if (!rawId) continue;
    const id = rawId.startsWith('gh-')
      ? rawId.toLowerCase()
      : `${commentPrefix}${rawId.toLowerCase()}`;
    const cCreatedAt = toMs(rawComment.createdAt, createdAt);
    const cUpdatedAt = toMs(rawComment.updatedAt, cCreatedAt);
    comments.push({
      id,
      thread_uri: uri,
      kind: commentKind,
      author_handle: normalizeHandle(rawComment.author),
      author_github_login: normalizeLogin(rawComment.author),
      is_bot: false,
      body: truncateBodyText(String(rawComment.body ?? ''), maxBodyBytes),
      is_answer: rawComment.isAnswer === true,
      url: typeof rawComment.url === 'string' && rawComment.url ? rawComment.url : null,
      created_at: cCreatedAt,
      updated_at: cUpdatedAt,
    });
  }

  if (kind === 'pr') {
    for (const rawReview of node.reviews?.nodes ?? []) {
      if (!rawReview || typeof rawReview !== 'object') continue;
      if (isBotGraphqlAuthor(rawReview.author)) continue;
      const reviewState = String(rawReview.state ?? '')
        .trim()
        .toUpperCase();
      if (reviewState === 'PENDING') continue;
      const rawId =
        typeof rawReview.databaseId === 'number' && rawReview.databaseId > 0
          ? String(rawReview.databaseId)
          : typeof rawReview.id === 'string'
            ? rawReview.id.trim()
            : '';
      if (!rawId) continue;
      const id = rawId.startsWith('gh-') ? rawId.toLowerCase() : `gh-rev:${rawId.toLowerCase()}`;
      const rCreatedAt = toMs(rawReview.submittedAt ?? rawReview.createdAt, createdAt);
      comments.push({
        id,
        thread_uri: uri,
        kind: 'pr_review',
        author_handle: normalizeHandle(rawReview.author),
        author_github_login: normalizeLogin(rawReview.author),
        is_bot: false,
        body: truncateBodyText(String(rawReview.body ?? ''), maxBodyBytes),
        review_state: reviewState || null,
        is_answer: false,
        url: typeof rawReview.url === 'string' && rawReview.url ? rawReview.url : null,
        created_at: rCreatedAt,
        updated_at: rCreatedAt,
      });
    }
  }

  return { thread, comments };
}

async function runGraphqlSearchPages(params: {
  query: string;
  searchText: string;
  isDiscussion: boolean;
  org: string;
  expectedRepo: string | null;
  cutoffMs: number | null;
  token: string;
  fetchImpl: typeof fetch;
  graphqlUrl: string;
  maxPages: number;
  pageSize: number;
  maxBodyBytes: number;
  userAgent: string;
  now: number;
  threadsByUri: Map<string, IngestThreadPayload>;
  commentsById: Map<string, IngestCommentPayload>;
}): Promise<{
  pagesFetched: number;
  hasNextPage: boolean;
  endCursor: string | null;
  rateLimited: boolean;
  resetAt: number | null;
  budgetExhausted: boolean;
}> {
  let cursor: string | null = null;
  let pagesFetched = 0;
  let hasNextPage = false;
  let rateLimited = false;
  let resetAt: number | null = null;
  let budgetExhausted = false;

  for (let page = 0; page < params.maxPages; page += 1) {
    let response: Response;
    try {
      response = await params.fetchImpl(params.graphqlUrl, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${params.token}`,
          Accept: 'application/vnd.github+json',
          'Content-Type': 'application/json',
          'User-Agent': params.userAgent,
        },
        body: JSON.stringify({
          query: params.query,
          variables: {
            q: params.searchText,
            first: params.pageSize,
            cursor,
          },
        }),
      });
    } catch (error) {
      if (isBudgetExhaustedError(error)) {
        budgetExhausted = true;
        break;
      }
      throw error;
    }

    const rate = inspectRateLimit(response, params.now);
    if (rate.rateLimited) {
      rateLimited = true;
      resetAt = rate.resetAt;
    }
    if (!response.ok) {
      if (params.isDiscussion && (response.status === 403 || response.status === 404)) {
        break;
      }
      throw new GithubSyncHttpError(
        `GitHub GraphQL search failed: HTTP ${response.status}`,
        response.status,
        rate.resetAt,
      );
    }

    const payload = (await response.json()) as GraphqlSearchResponse;
    if (Array.isArray(payload.errors) && payload.errors.length > 0) {
      if (params.isDiscussion && isForbiddenGraphqlError(payload.errors)) {
        break;
      }
      const isRateError = payload.errors.some(
        (entry) => String(entry?.type ?? '').toUpperCase() === 'RATE_LIMITED',
      );
      if (isRateError) {
        rateLimited = true;
        resetAt = resetAt ?? params.now + 10 * 60 * 1000;
        break;
      }
      if (!payload.data?.search) {
        const message = payload.errors
          .map((entry) => entry?.message)
          .filter(Boolean)
          .join('; ');
        throw new GithubSyncHttpError(
          `GitHub GraphQL search error: ${message || 'unknown_error'}`,
          502,
          rate.resetAt,
        );
      }
    }

    pagesFetched += 1;
    const search = payload.data?.search;
    const nodes = Array.isArray(search?.nodes) ? search.nodes : [];
    for (const node of nodes) {
      if (!node) continue;
      const normalized = normalizeNode(
        node,
        params.org,
        params.expectedRepo,
        params.isDiscussion,
        params.cutoffMs,
        params.maxBodyBytes,
        params.now,
      );
      if (!normalized) continue;
      params.threadsByUri.set(normalized.thread.uri, normalized.thread);
      for (const comment of normalized.comments) {
        params.commentsById.set(comment.id, comment);
      }
    }

    hasNextPage = search?.pageInfo?.hasNextPage === true;
    cursor =
      typeof search?.pageInfo?.endCursor === 'string' && search.pageInfo.endCursor
        ? search.pageInfo.endCursor
        : null;
    if (!hasNextPage || !cursor || rateLimited) break;
  }

  return {
    pagesFetched,
    hasNextPage,
    endCursor: cursor,
    rateLimited,
    resetAt,
    budgetExhausted,
  };
}

/**
 * Fetches public, non-bot GitHub Issues, PRs (with full additions/deletions/
 * changed_files/merged_by/reviews/comments), and optional Discussions via
 * GitHub's GraphQL API, normalized for `applyIngestBatch` / `/api/internal/ingest/batch`.
 */
export async function fetchGithubSyncBatch(
  options: FetchGithubSyncBatchOptions,
): Promise<FetchGithubSyncBatchResult> {
  const org = options.org.trim().toLowerCase();
  const expectedRepo = options.repoFullName?.trim().toLowerCase() || null;
  const now = options.now ?? Date.now();
  const fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
  const graphqlUrl = options.graphqlUrl ?? GITHUB_GRAPHQL_URL;
  const maxPages = Math.max(1, Math.floor(options.maxPages ?? 4));
  const pageSize = Math.max(1, Math.min(50, Math.floor(options.pageSize ?? 25)));
  const maxBodyBytes = Math.max(256, Math.floor(options.maxBodyBytes ?? MAX_FTS_BODY_BYTES));
  const userAgent = options.userAgent ?? 'osdi-server';
  const sinceIso = formatSinceQualifier(options.since);
  const cutoffMs =
    options.since !== null && options.since !== undefined ? toMsOrNull(options.since) : null;
  const searchText = buildSearchQuery(org, expectedRepo, sinceIso);

  const threadsByUri = new Map<string, IngestThreadPayload>();
  const commentsById = new Map<string, IngestCommentPayload>();

  const issueResult = await runGraphqlSearchPages({
    query: GITHUB_ISSUE_SEARCH_QUERY,
    searchText,
    isDiscussion: false,
    org,
    expectedRepo,
    cutoffMs,
    token: options.token,
    fetchImpl,
    graphqlUrl,
    maxPages,
    pageSize,
    maxBodyBytes,
    userAgent,
    now,
    threadsByUri,
    commentsById,
  });

  let pagesFetched = issueResult.pagesFetched;
  let rateLimited = issueResult.rateLimited;
  let resetAt = issueResult.resetAt;
  let budgetExhausted = issueResult.budgetExhausted;

  if (options.includeDiscussions && !rateLimited && !budgetExhausted) {
    const discResult = await runGraphqlSearchPages({
      query: GITHUB_DISCUSSION_SEARCH_QUERY,
      searchText,
      isDiscussion: true,
      org,
      expectedRepo,
      cutoffMs,
      token: options.token,
      fetchImpl,
      graphqlUrl,
      maxPages: Math.max(1, Math.floor(options.maxDiscussionPages ?? 2)),
      pageSize,
      maxBodyBytes,
      userAgent,
      now,
      threadsByUri,
      commentsById,
    });
    pagesFetched += discResult.pagesFetched;
    if (discResult.rateLimited) {
      rateLimited = true;
      resetAt = discResult.resetAt ?? resetAt;
    }
    if (discResult.budgetExhausted) budgetExhausted = true;
  }

  return {
    org,
    threads: Array.from(threadsByUri.values()),
    comments: Array.from(commentsById.values()),
    pagesFetched,
    hasNextPage: issueResult.hasNextPage,
    endCursor: issueResult.endCursor,
    rateLimited,
    resetAt,
    budgetExhausted,
  };
}

/**
 * Splits normalized threads and comments into valid `/api/internal/ingest/batch`
 * chunks (<= 25 threads, <= 100 comments per request), always emitting thread
 * batches before standalone comment batches so `thread_uri` lookups succeed.
 */
export function chunkIngestBatch(params: {
  org: string;
  threads: readonly IngestThreadPayload[];
  comments?: readonly IngestCommentPayload[];
  maxThreads?: number;
  maxComments?: number;
  recompute?: boolean;
}): IngestBatchPayload[] {
  const org = params.org.trim().toLowerCase();
  const maxThreads = Math.max(
    1,
    Math.min(DEFAULT_INGEST_MAX_THREADS, params.maxThreads ?? DEFAULT_INGEST_MAX_THREADS),
  );
  const maxComments = Math.max(
    1,
    Math.min(DEFAULT_INGEST_MAX_COMMENTS, params.maxComments ?? DEFAULT_INGEST_MAX_COMMENTS),
  );
  const recompute = params.recompute ?? true;
  const batches: IngestBatchPayload[] = [];
  const threads = params.threads ?? [];
  const comments = params.comments ?? [];

  for (let i = 0; i < threads.length; i += maxThreads) {
    batches.push({
      mode: 'ingest',
      org,
      recompute,
      threads: threads.slice(i, i + maxThreads),
      comments: [],
    });
  }
  for (let i = 0; i < comments.length; i += maxComments) {
    batches.push({
      mode: 'ingest',
      org,
      recompute,
      threads: [],
      comments: comments.slice(i, i + maxComments),
    });
  }

  return batches;
}
