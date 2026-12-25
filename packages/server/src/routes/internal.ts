import type { Context } from 'hono';
import { z } from 'zod';
import { getConfig, isAllowedOrg, type OSDIConfig, type OSDIEnv } from '../config';
import { authenticateInternal, type InternalAuth } from '../lib/auth';
import {
  buildCommentUpsert,
  buildLinkStatements,
  buildPrDetailsUpsert,
  buildThreadUpsert,
  type CommentInput,
  type PrDetailsInput,
  type ThreadInput,
} from '../lib/ingest';
import { extractThreadLinks } from '../lib/links';
import {
  addAvatarHint,
  collectAllBuckets,
  createTouched,
  recomputeContributor,
  recomputeRollup,
  recomputeThreadCounters,
  recomputeTouched,
  type TouchedState,
  touchComment,
  touchPrDetails,
  touchThread,
} from '../lib/recompute';
import { sanitizeLabels, toMs, toMsOrNull, validationErrorBody } from '../lib/util';

const optionalTimestamp = z
  .union([z.number(), z.string()])
  .optional()
  .transform((value) => (value === undefined ? undefined : toMs(value)));
const nullableTimestamp = z
  .union([z.number(), z.string(), z.null()])
  .optional()
  .transform((value) => (value === null || value === undefined ? null : toMsOrNull(value)));
const boolish = z
  .union([z.boolean(), z.number()])
  .optional()
  .transform((value) => Boolean(value));

const lowerNullable = z
  .string()
  .nullable()
  .optional()
  .transform((value) => (value ? value.toLowerCase() : null));

const BatchPrDetailsSchema = z
  .object({
    author_login: lowerNullable,
    is_draft: boolish,
    merged: boolish,
    merged_at: nullableTimestamp,
    merged_by: lowerNullable,
    additions: z.number().int().optional(),
    deletions: z.number().int().optional(),
    changed_files: z.number().int().optional(),
    head_ref: z.string().nullable().optional(),
    base_ref: z.string().nullable().optional(),
  })
  .passthrough();

const BatchCommentSchema = z
  .object({
    id: z.string().min(1),
    thread_uri: z.string().min(1).optional(),
    kind: z.string().optional().default('comment'),
    author_handle: z.string().optional().default(''),
    author_github_login: lowerNullable,
    author_avatar_url: z.string().nullable().optional(),
    is_bot: boolish,
    body: z.string().optional().default(''),
    review_state: z.string().nullable().optional(),
    is_answer: boolish,
    url: z.string().nullable().optional(),
    created_at: optionalTimestamp,
    updated_at: optionalTimestamp,
  })
  .passthrough();

const BatchThreadSchema = z
  .object({
    uri: z.string().min(1),
    kind: z.string().optional().default('issue'),
    github_org: z
      .string()
      .min(1)
      .transform((value) => value.toLowerCase()),
    repo_full_name: lowerNullable,
    channel_id: z.string().nullable().optional(),
    external_id: z.string().optional(),
    number: z.number().int().nullable().optional(),
    title: z.string().optional().default(''),
    body: z.string().optional().default(''),
    state: z.string().optional().default('open'),
    author_handle: z.string().optional().default(''),
    author_github_login: lowerNullable,
    author_avatar_url: z.string().nullable().optional(),
    is_bot: boolish,
    labels: z.array(z.union([z.string(), z.object({ name: z.string() }).passthrough()])).optional(),
    url: z.string().optional(),
    meta: z.unknown().optional(),
    created_at: optionalTimestamp,
    updated_at: optionalTimestamp,
    closed_at: nullableTimestamp,
    pr_details: BatchPrDetailsSchema.optional(),
    comments: z.array(BatchCommentSchema).optional(),
  })
  .passthrough();

const ContributorTargetSchema = z.preprocess(
  (value) => {
    if (value && typeof value === 'object') {
      const obj = value as Record<string, unknown>;
      return {
        ...obj,
        github_login: obj.github_login ?? obj.login,
        github_org: obj.github_org ?? obj.org,
      };
    }
    return value;
  },
  z
    .object({ github_login: z.string().min(1), github_org: z.string().min(1) })
    .passthrough()
    .transform((value) => ({
      githubLogin: value.github_login.toLowerCase(),
      githubOrg: value.github_org.toLowerCase(),
    })),
);

const RollupTargetSchema = z.preprocess(
  (value) => {
    if (value && typeof value === 'object') {
      const obj = value as Record<string, unknown>;
      return {
        ...obj,
        github_org: obj.github_org ?? obj.org,
        repo_full_name: obj.repo_full_name ?? obj.repo ?? '',
      };
    }
    return value;
  },
  z
    .object({
      day: z.string().min(1),
      github_org: z.string().min(1),
      repo_full_name: z.string().optional().default(''),
    })
    .passthrough()
    .transform((value) => ({
      day: value.day,
      githubOrg: value.github_org.toLowerCase(),
      repoFullName: value.repo_full_name.toLowerCase(),
    })),
);

const RecomputeTargetsSchema = z.object({
  threads: z.array(z.string().min(1)).optional().default([]),
  contributors: z.array(ContributorTargetSchema).optional().default([]),
  days: z.array(RollupTargetSchema).optional().default([]),
});

const BatchSchema = z
  .object({
    mode: z.enum(['ingest', 'recompute']).optional().default('ingest'),
    recompute: z.boolean().optional().default(true),
    org: z
      .string()
      .optional()
      .transform((value) => (value ? value.toLowerCase() : undefined)),
    threads: z.array(BatchThreadSchema).max(25).optional().default([]),
    comments: z.array(BatchCommentSchema).max(100).optional().default([]),
    targets: RecomputeTargetsSchema.optional(),
    recompute_targets: RecomputeTargetsSchema.optional(),
  })
  .passthrough();

async function authenticateInternalRequest(
  c: Context<{ Bindings: OSDIEnv }>,
  env: OSDIEnv,
  config: ReturnType<typeof getConfig>,
): Promise<InternalAuth | null> {
  const auth = await authenticateInternal(c.req.raw, env, config, env.OSDI_FETCH);
  if (!auth) return null;
  return auth;
}

export interface ApplyIngestBatchOptions {
  config?: OSDIConfig;
  scopedOrgs?: string[] | null;
  now?: number;
}

export interface ApplyIngestBatchResult {
  status: 200 | 400 | 403;
  body: Record<string, unknown>;
}

/**
 * Canonical batch ingestion & recompute writer shared by
 * `POST /api/internal/ingest/batch`, self-hosted GitHub Cron reconcile,
 * OSDI Cloud Edge Queue consumers, and CLI/cleanup scripts.
 */
export async function applyIngestBatch(
  env: OSDIEnv,
  rawBody: unknown,
  options: ApplyIngestBatchOptions = {},
): Promise<ApplyIngestBatchResult> {
  const config = options.config ?? getConfig(env);
  const scopedOrgs = options.scopedOrgs ?? null;
  const parsed = BatchSchema.safeParse(rawBody);
  if (!parsed.success) {
    return {
      status: 400,
      body: validationErrorBody(parsed.error.issues) as Record<string, unknown>,
    };
  }
  const batch = parsed.data;

  const nestedCommentCount = batch.threads.reduce(
    (sum, thread) => sum + (thread.comments?.length ?? 0),
    0,
  );
  if (nestedCommentCount + batch.comments.length > 100) {
    return { status: 400, body: { ok: false, error: 'too_many_comments', max: 100 } };
  }

  const orgAllowed = (org: string): boolean => {
    const normalized = org.toLowerCase();
    if (!isAllowedOrg(config, normalized)) return false;
    if (scopedOrgs && !scopedOrgs.includes(normalized)) return false;
    return true;
  };
  const scopedConfigOrgs = scopedOrgs
    ? config.orgs.filter((org) => scopedOrgs.includes(org))
    : config.orgs;
  const now = options.now ?? Date.now();

  if (batch.mode === 'recompute') {
    if (batch.org && !orgAllowed(batch.org)) {
      return { status: 403, body: { ok: false, error: 'org_not_allowed' } };
    }
    const targets = batch.targets ?? batch.recompute_targets;
    let threadsRecomputed = 0;
    let contributorsRecomputed = 0;
    let rollupsRecomputed = 0;
    if (
      targets &&
      (targets.threads.length > 0 || targets.contributors.length > 0 || targets.days.length > 0)
    ) {
      if (targets.threads.length > 0) {
        const normalizedThreads = Array.from(new Set(targets.threads.map((u) => u.toLowerCase())));
        const placeholders = normalizedThreads.map(() => '?').join(',');
        const threadRows = await env.DB.prepare(
          `SELECT uri, github_org FROM threads WHERE uri IN (${placeholders})`,
        )
          .bind(...normalizedThreads)
          .all<{ uri: string; github_org: string }>();
        for (const row of threadRows.results ?? []) {
          if (!orgAllowed(row.github_org)) {
            return { status: 403, body: { ok: false, error: 'org_not_allowed' } };
          }
        }
        await recomputeThreadCounters(env.DB, normalizedThreads);
        threadsRecomputed = normalizedThreads.length;
      }
      for (const contributor of targets.contributors) {
        if (!orgAllowed(contributor.githubOrg)) {
          return { status: 403, body: { ok: false, error: 'org_not_allowed' } };
        }
        await recomputeContributor(env.DB, contributor, now);
        contributorsRecomputed++;
      }
      for (const rollup of targets.days) {
        if (!orgAllowed(rollup.githubOrg)) {
          return { status: 403, body: { ok: false, error: 'org_not_allowed' } };
        }
        await recomputeRollup(env.DB, rollup);
        rollupsRecomputed++;
      }
    } else {
      const orgs = batch.org ? [batch.org] : scopedConfigOrgs;
      const touched = await collectAllBuckets(env.DB, orgs);
      await recomputeTouched(env.DB, touched, now);
      threadsRecomputed = touched.threads.size;
      contributorsRecomputed = touched.contributors.size;
      rollupsRecomputed = touched.rollups.size;
    }
    return {
      status: 200,
      body: {
        ok: true,
        mode: 'recompute',
        recomputed: {
          threads: threadsRecomputed,
          contributors: contributorsRecomputed,
          rollups: rollupsRecomputed,
        },
      },
    };
  }

  const droppedThreadUris = new Set(
    batch.threads.filter((thread) => thread.is_bot).map((thread) => thread.uri.toLowerCase()),
  );
  const threads = batch.threads
    .filter((thread) => !thread.is_bot)
    .map((thread) => ({
      ...thread,
      comments: (thread.comments ?? []).filter((comment) => !comment.is_bot),
    }));
  const comments = batch.comments.filter(
    (comment) =>
      !comment.is_bot &&
      !(comment.thread_uri && droppedThreadUris.has(comment.thread_uri.toLowerCase())),
  );
  const acceptedNestedCommentCount = threads.reduce(
    (sum, thread) => sum + (thread.comments?.length ?? 0),
    0,
  );

  const statements: D1PreparedStatement[] = [];
  const touched: TouchedState = createTouched();
  const threadInfo = new Map<string, { org: string; repo: string | null }>();

  const addComment = async (
    comment: z.infer<typeof BatchCommentSchema>,
    threadUri: string,
    org: string,
    repo: string | null,
  ) => {
    const id = comment.id.toLowerCase();
    const createdAt = comment.created_at ?? now;
    const updatedAt = comment.updated_at ?? createdAt;
    const login = comment.author_github_login ?? null;
    const authorHandle = comment.author_handle || login || 'unknown';
    const input: CommentInput = {
      id,
      threadUri,
      kind: comment.kind || 'comment',
      authorHandle,
      authorGithubLogin: login,
      isBot: comment.is_bot,
      body: comment.body ?? '',
      reviewState: comment.review_state ? comment.review_state.toUpperCase() : null,
      isAnswer: comment.is_answer,
      url: comment.url ?? null,
      createdAt,
      updatedAt,
    };
    statements.push(await buildCommentUpsert(env.DB, input));
    touchComment(
      touched,
      { threadUri, kind: input.kind, authorGithubLogin: login, createdAt, updatedAt },
      org,
      repo,
    );
    const links = extractThreadLinks(threadUri, repo, input.body, now);
    if (links.length > 0) statements.push(...buildLinkStatements(env.DB, links));
  };

  for (const thread of threads) {
    const org = thread.github_org;
    if (!orgAllowed(org))
      return { status: 403, body: { ok: false, error: 'org_not_allowed', org } };
    const uri = thread.uri.toLowerCase();
    const repo = thread.repo_full_name ?? null;
    const login = thread.author_github_login ?? null;
    if (thread.author_avatar_url && login) {
      addAvatarHint(touched, org, login, thread.author_avatar_url);
    }
    const authorHandle = thread.author_handle || login || 'unknown';
    const createdAt = thread.created_at ?? now;
    const updatedAt = thread.updated_at ?? createdAt;
    const closedAt = thread.closed_at ?? null;
    const labels = sanitizeLabels(thread.labels ?? []);
    const threadInput: ThreadInput = {
      uri,
      kind: thread.kind,
      githubOrg: org,
      repoFullName: repo,
      channelId: thread.channel_id ?? null,
      externalId: (thread.external_id ?? uri).toLowerCase(),
      number: thread.number ?? null,
      title: thread.title ?? '',
      body: thread.body ?? '',
      state: thread.state ?? 'open',
      authorHandle,
      authorGithubLogin: login,
      isBot: thread.is_bot,
      labels,
      url: thread.url ?? '',
      meta: thread.meta ?? null,
      createdAt,
      updatedAt,
      closedAt,
    };
    statements.push(await buildThreadUpsert(env.DB, threadInput));
    threadInfo.set(uri, { org, repo });
    touchThread(touched, {
      uri,
      githubOrg: org,
      repoFullName: repo,
      authorGithubLogin: login,
      createdAt,
      updatedAt,
      closedAt: closedAt ?? null,
    });
    if (thread.kind === 'pr' || thread.pr_details) {
      const pd = thread.pr_details;
      const prInput: PrDetailsInput = {
        threadUri: uri,
        githubOrg: org,
        repoFullName: repo ?? '',
        authorLogin: pd?.author_login ?? login ?? authorHandle.toLowerCase(),
        isDraft: pd?.is_draft ?? false,
        merged: pd?.merged ?? false,
        mergedAt: pd?.merged_at ?? null,
        mergedBy: pd?.merged_by ?? null,
        additions: pd?.additions ?? 0,
        deletions: pd?.deletions ?? 0,
        changedFiles: pd?.changed_files ?? 0,
        headRef: pd?.head_ref ?? null,
        baseRef: pd?.base_ref ?? null,
        partial: !pd,
      };
      statements.push(buildPrDetailsUpsert(env.DB, prInput));
      touchPrDetails(touched, {
        threadUri: uri,
        githubOrg: org,
        repoFullName: repo ?? '',
        authorLogin: prInput.authorLogin,
        merged: prInput.merged,
        mergedAt: prInput.mergedAt,
      });
    }
    const links = extractThreadLinks(uri, repo, `${thread.title ?? ''}\n${thread.body ?? ''}`, now);
    if (links.length > 0) statements.push(...buildLinkStatements(env.DB, links));
    for (const comment of thread.comments ?? []) {
      await addComment(comment, uri, org, repo);
    }
  }

  for (const comment of comments) {
    if (!comment.thread_uri) {
      return { status: 400, body: { ok: false, error: 'missing_thread_uri' } };
    }
    const threadUri = comment.thread_uri.toLowerCase();
    let info = threadInfo.get(threadUri);
    if (!info) {
      const row = await env.DB.prepare(
        'SELECT uri, github_org, repo_full_name FROM threads WHERE uri = ?',
      )
        .bind(threadUri)
        .first<{ uri: string; github_org: string; repo_full_name: string | null }>();
      if (!row) {
        return {
          status: 400,
          body: { ok: false, error: 'thread_not_found', thread_uri: threadUri },
        };
      }
      info = {
        org: row.github_org.toLowerCase(),
        repo: row.repo_full_name ? row.repo_full_name.toLowerCase() : null,
      };
      threadInfo.set(threadUri, info);
    }
    if (!orgAllowed(info.org)) {
      return { status: 403, body: { ok: false, error: 'org_not_allowed', org: info.org } };
    }
    await addComment(comment, threadUri, info.org, info.repo);
  }

  if (statements.length > 0) await env.DB.batch(statements);
  if (
    batch.recompute !== false &&
    (touched.threads.size > 0 || touched.contributors.size > 0 || touched.rollups.size > 0)
  ) {
    await recomputeTouched(env.DB, touched, now);
  }

  return {
    status: 200,
    body: {
      ok: true,
      mode: 'ingest',
      threads: threads.length,
      comments: acceptedNestedCommentCount + comments.length,
      recomputed: batch.recompute !== false,
    },
  };
}

export async function handleInternalIngestBatch(
  c: Context<{ Bindings: OSDIEnv }>,
): Promise<Response> {
  const env = c.env;
  const config = getConfig(env);
  const auth = await authenticateInternalRequest(c, env, config);
  if (!auth) return c.json({ ok: false, error: 'unauthorized' }, 401);

  const scopedOrgs: string[] | null =
    auth.kind === 'github_oidc'
      ? [auth.org.toLowerCase()]
      : auth.kind === 'cloud' && auth.allowedOrgs
        ? auth.allowedOrgs.map((org) => org.trim().toLowerCase()).filter(Boolean)
        : null;

  let rawBody: unknown;
  try {
    rawBody = await c.req.json();
  } catch {
    return c.json({ ok: false, error: 'invalid_json' }, 400);
  }

  const result = await applyIngestBatch(env, rawBody, { config, scopedOrgs });
  return c.json(result.body, result.status);
}
