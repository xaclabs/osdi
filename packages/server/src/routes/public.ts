import { createRoute, type OpenAPIHono, z } from '@hono/zod-openapi';
import type { Context } from 'hono';
import { getConfig } from '../config';
import { edgeCached } from '../lib/cache';
import { fetchContributorProfile } from '../lib/contributor';
import { canonicalizeJson, signPayload } from '../lib/crypto';
import {
  ensureSigningKeys,
  getPublicSigningJwk,
  getSystemValue,
  isSigningKeyConfigured,
  validateGithubAppConfig,
} from '../lib/secrets';
import {
  type CommentRow,
  type EventRow,
  type ReleaseRow,
  serializeComment,
  serializeEvent,
  serializeRelease,
  serializeThread,
  type ThreadRow,
} from '../lib/serialize';
import { renderContributorCardSvg } from '../lib/svg';
import { clampInt, escapeLike, parseJson, parseSince, sanitizeSearchQuery } from '../lib/util';
import type { AppEnv } from '../types';
import {
  ContextResponseSchema,
  ContributorDetailResponseSchema,
  ContributorProofResponseSchema,
  ContributorsResponseSchema,
  ErrorSchema,
  EventsResponseSchema,
  HealthResponseSchema,
  MetaResponseSchema,
  OrgSnapshotResponseSchema,
  PublicKeyJwkResponseSchema,
  PulseResponseSchema,
  ThreadsResponseSchema,
  TriageResponseSchema,
} from './public-schemas';

const jsonOk = <T extends z.ZodTypeAny>(description: string, schema: T) => ({
  description,
  content: { 'application/json': { schema } },
});
const jsonError = (description: string) => jsonOk(description, ErrorSchema);
const jsonNotFound = jsonError('Not found');
const jsonBadRequest = jsonError('Bad request');

const threadsQuerySchema = z.object({
  q: z
    .string()
    .describe('Full-text search query across thread titles, bodies, and comments')
    .optional(),
  org: z.string().describe('Filter by GitHub organization slug (case-insensitive)').optional(),
  repo: z
    .string()
    .describe('Filter by repository full name (org/repo) or short name within the org')
    .optional(),
  kind: z
    .string()
    .describe('Comma-separated thread kinds to include (issue, pr, discussion, discord_post)')
    .optional(),
  source: z
    .string()
    .describe('Alias for kind, accepting legacy source names such as discord')
    .optional(),
  state: z.string().describe('Filter by thread state (open, closed, merged)').optional(),
  label: z.string().describe('Filter by an exact GitHub label name').optional(),
  author: z.string().describe('Filter by author handle or GitHub login').optional(),
  since: z
    .string()
    .describe('Only include threads updated at or after this ISO-8601 date or epoch-ms timestamp')
    .optional(),
  limit: z.string().describe('Maximum number of threads to return (1-100, default 20)').optional(),
  offset: z
    .string()
    .describe('Number of matching threads to skip for pagination (default 0)')
    .optional(),
});

const contextQuerySchema = z.object({
  uri: z
    .string()
    .min(1)
    .describe('Canonical thread URI (for example gh:org/repo#123 or discord:1000)'),
});

const triageQuerySchema = z.object({
  org: z.string().describe('Filter by GitHub organization slug (case-insensitive)').optional(),
  repo: z
    .string()
    .describe('Filter by repository full name (org/repo) or short name within the org')
    .optional(),
  since: z
    .string()
    .describe('Only include threads updated at or after this ISO-8601 date or epoch-ms timestamp')
    .optional(),
  limit: z
    .string()
    .describe('Maximum number of items per triage list (1-200, default 50)')
    .optional(),
  unanswered: z
    .string()
    .describe('When true, return only unanswered community posts (1/true/yes)')
    .optional(),
});

const eventsQuerySchema = z.object({
  org: z.string().describe('Filter by GitHub organization slug (case-insensitive)').optional(),
  type: z
    .string()
    .describe('Event type or dot-prefixed namespace prefix (for example team or team.edited)')
    .optional(),
  since: z
    .string()
    .describe(
      'Only include events that occurred at or after this ISO-8601 date or epoch-ms timestamp',
    )
    .optional(),
  limit: z.string().describe('Maximum number of events to return (1-200, default 50)').optional(),
  offset: z
    .string()
    .describe('Number of matching events to skip for pagination (default 0)')
    .optional(),
});

const pulseQuerySchema = z.object({
  org: z.string().describe('Filter by GitHub organization slug (case-insensitive)').optional(),
  days: z.string().describe('Number of trailing days to aggregate (1-365, default 365)').optional(),
});

const contributorsQuerySchema = z.object({
  org: z.string().describe('Filter by GitHub organization slug (case-insensitive)').optional(),
  q: z.string().describe('Case-insensitive substring filter on GitHub login').optional(),
  include_bots: z.string().describe('Include bot accounts when set to 1, true, or yes').optional(),
  limit: z
    .string()
    .describe('Maximum number of contributors to return (1-100, default 20)')
    .optional(),
  offset: z
    .string()
    .describe('Number of matching contributors to skip for pagination (default 0)')
    .optional(),
});

const contributorDetailQuerySchema = z.object({
  org: z
    .string()
    .describe('Optional GitHub organization slug to scope totals, roles, and recent facts')
    .optional(),
});

function buildThreadFilters(c: Context<AppEnv>, alias = 't') {
  const clauses: string[] = [];
  const params: (string | number)[] = [];
  const org = c.req.query('org')?.trim().toLowerCase();
  let repo = c.req.query('repo')?.trim().toLowerCase();
  if (repo && !repo.includes('/') && org) repo = `${org}/${repo}`;
  const rawKind = (c.req.query('kind') ?? c.req.query('source') ?? '').trim().toLowerCase();
  const kinds = rawKind
    .split(',')
    .map((kind) => {
      const trimmed = kind.trim();
      return trimmed === 'discord' ? 'discord_post' : trimmed;
    })
    .filter(Boolean);
  const state = c.req.query('state')?.trim().toLowerCase();
  const label = c.req.query('label')?.trim();
  const author = c.req.query('author')?.trim().toLowerCase();
  const sinceMs = parseSince(c.req.query('since'));

  if (org) {
    clauses.push(`${alias}.github_org = ?`);
    params.push(org);
  }
  if (repo) {
    clauses.push(`${alias}.repo_full_name = ?`);
    params.push(repo);
  }
  if (kinds.length > 0) {
    clauses.push(`${alias}.kind IN (${kinds.map(() => '?').join(',')})`);
    params.push(...kinds);
  }
  if (state) {
    clauses.push(`${alias}.state = ?`);
    params.push(state);
  }
  if (label) {
    clauses.push(
      `EXISTS (SELECT 1 FROM json_each(${alias}.labels_json) WHERE json_each.value = ?)`,
    );
    params.push(label);
  }
  if (author) {
    clauses.push(`(LOWER(${alias}.author_handle) = ? OR ${alias}.author_github_login = ?)`);
    params.push(author, author);
  }
  if (sinceMs !== null) {
    clauses.push(`${alias}.updated_at >= ?`);
    params.push(sinceMs);
  }
  return { clauses, params, org, repo, kinds, state, label, author, sinceMs };
}

async function loadThreadsPage(
  db: D1Database,
  options: {
    clauses: string[];
    params: (string | number)[];
    q?: string;
    limit: number;
    offset: number;
  },
): Promise<{ threads: ThreadRow[]; total: number }> {
  const clauses = [...options.clauses];
  const params = [...options.params];
  const q = sanitizeSearchQuery(options.q ?? '');
  if (q.length > 0) {
    const terms = q.split(/\s+/).filter(Boolean);
    const ftsTerms = terms
      .filter((term) => term.length >= 3)
      .map((term) => `"${term.replace(/"/g, '""')}"`);
    if (ftsTerms.length > 0) {
      const matchExpr = ftsTerms.join(' AND ');
      clauses.push(
        `(t.rowid IN (SELECT rowid FROM threads_fts WHERE threads_fts MATCH ?)
          OR t.uri IN (
            SELECT c.thread_uri FROM thread_comments c
            WHERE c.rowid IN (SELECT rowid FROM comments_fts WHERE comments_fts MATCH ?)
          ))`,
      );
      params.push(matchExpr, matchExpr);
    }
    for (const shortTerm of terms.filter((term) => term.length < 3)) {
      const pattern = `%${escapeLike(shortTerm)}%`;
      clauses.push(
        `(t.title LIKE ? ESCAPE '\\' OR t.body LIKE ? ESCAPE '\\' OR EXISTS (
          SELECT 1 FROM thread_comments c WHERE c.thread_uri = t.uri AND c.body LIKE ? ESCAPE '\\'
        ))`,
      );
      params.push(pattern, pattern, pattern);
    }
  }
  const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
  const countRow = await db
    .prepare(`SELECT COUNT(*) AS count FROM threads t ${where}`)
    .bind(...params)
    .first<{ count: number }>();
  const rows = await db
    .prepare(`SELECT t.* FROM threads t ${where} ORDER BY t.updated_at DESC LIMIT ? OFFSET ?`)
    .bind(...params, options.limit, options.offset)
    .all<ThreadRow>();
  return { threads: rows.results ?? [], total: Number(countRow?.count ?? 0) };
}

export function registerPublicRoutes(app: OpenAPIHono<AppEnv>): void {
  // 1. GET /api/v1/meta
  app.openapi(
    createRoute({
      method: 'get',
      path: '/api/v1/meta',
      tags: ['public'],
      summary: 'Site metadata and hosted GitHub Orgs',
      responses: { 200: jsonOk('Site metadata', MetaResponseSchema), 400: jsonBadRequest },
    }),
    async (c) =>
      edgeCached(c, 60, async () => {
        const config = getConfig(c.env);
        const rows = await c.env.DB.prepare(
          'SELECT github_org, commit_sha, pushed_at FROM org_configs ORDER BY github_org',
        ).all<{ github_org: string; commit_sha: string; pushed_at: number }>();
        const byOrg = new Map(
          (rows.results ?? []).map((row) => [row.github_org.toLowerCase(), row]),
        );
        return c.json(
          {
            site_name: config.site_name,
            public_url: config.public_url,
            events_mode: config.events.mode,
            orgs: config.orgs.map((org) => ({
              github_org: org,
              commit_sha: byOrg.get(org)?.commit_sha ?? null,
              pushed_at: byOrg.get(org)?.pushed_at ?? null,
            })),
            generated_at: Date.now(),
          },
          200,
        );
      }),
  );

  // 2. GET /api/v1/orgs/:org
  app.openapi(
    createRoute({
      method: 'get',
      path: '/api/v1/orgs/{org}',
      tags: ['public'],
      summary: 'Organization governance structure synced from <org>/.osdi',
      request: {
        params: z.object({
          org: z.string().describe('GitHub organization slug (case-insensitive)'),
        }),
      },
      responses: {
        200: jsonOk('Org governance snapshot', OrgSnapshotResponseSchema),
        400: jsonBadRequest,
        404: jsonNotFound,
      },
    }),
    async (c) =>
      edgeCached(c, 60, async () => {
        const org = (c.req.param('org') ?? '').toLowerCase();
        const row = await c.env.DB.prepare('SELECT * FROM org_configs WHERE github_org = ?')
          .bind(org)
          .first<{
            github_org: string;
            commit_sha: string;
            ir_json: string;
            members_json: string;
            pushed_at: number;
          }>();
        if (!row) return c.json({ error: 'org_not_found' }, 404);
        const ir = parseJson<Record<string, any>>(row.ir_json, {});
        const fallbackMembers = parseJson<unknown[]>(row.members_json, []);
        const repos: Array<Record<string, any>> = Array.isArray(ir.repos) ? ir.repos : [];
        const labelMap = new Map<string, { name: string; color?: string; description?: string }>();
        for (const repo of repos) {
          if (!Array.isArray(repo.labels)) continue;
          for (const label of repo.labels) {
            if (
              label &&
              typeof label === 'object' &&
              typeof label.name === 'string' &&
              !labelMap.has(label.name)
            ) {
              labelMap.set(label.name, {
                name: label.name,
                color: typeof label.color === 'string' ? label.color : undefined,
                description: typeof label.description === 'string' ? label.description : undefined,
              });
            }
          }
        }
        return c.json(
          {
            github_org: row.github_org,
            commit_sha: row.commit_sha,
            pushed_at: row.pushed_at,
            organization: ir.organization ?? {},
            sources: Array.isArray(ir.sources) ? ir.sources : [],
            members: Array.isArray(ir.members) ? ir.members : fallbackMembers,
            groups: Array.isArray(ir.groups) ? ir.groups : [],
            repos,
            labels: Array.from(labelMap.values()),
          },
          200,
        );
      }),
  );

  // 3. GET /api/v1/threads
  app.openapi(
    createRoute({
      method: 'get',
      path: '/api/v1/threads',
      tags: ['public'],
      summary:
        'Unified thread list and full-text search (FTS5 trigram + short-query LIKE fallback)',
      request: { query: threadsQuerySchema },
      responses: { 200: jsonOk('Threads', ThreadsResponseSchema), 400: jsonBadRequest },
    }),
    async (c) =>
      edgeCached(c, 30, async () => {
        const filters = buildThreadFilters(c);
        const limit = clampInt(c.req.query('limit'), 20, 1, 100);
        const offset = clampInt(c.req.query('offset'), 0, 0, 100000);
        const q = c.req.query('q') ?? '';
        const page = await loadThreadsPage(c.env.DB, {
          clauses: filters.clauses,
          params: filters.params,
          q,
          limit,
          offset,
        });
        return c.json(
          {
            threads: page.threads.map(serializeThread),
            total: page.total,
            query: {
              q: q.trim() || null,
              org: filters.org ?? null,
              repo: filters.repo ?? null,
              kind: filters.kinds.length > 0 ? filters.kinds : null,
              state: filters.state ?? null,
              label: filters.label ?? null,
              author: filters.author ?? null,
              since: filters.sinceMs,
            },
            limit,
            offset,
          },
          200,
        );
      }),
  );

  // 4. GET /api/v1/context?uri=...
  app.openapi(
    createRoute({
      method: 'get',
      path: '/api/v1/context',
      tags: ['public'],
      summary: 'AI context bundle for one thread URI',
      request: { query: contextQuerySchema },
      responses: {
        200: jsonOk('Context bundle', ContextResponseSchema),
        400: jsonBadRequest,
        404: jsonNotFound,
      },
    }),
    async (c) =>
      edgeCached(c, 30, async () => {
        const rawUri = c.req.query('uri');
        if (!rawUri) return c.json({ error: 'missing_uri' }, 404);
        const uri = rawUri.trim().toLowerCase();
        const thread = await c.env.DB.prepare('SELECT * FROM threads WHERE uri = ?')
          .bind(uri)
          .first<ThreadRow>();
        if (!thread) return c.json({ error: 'thread_not_found' }, 404);
        const commentRows = await c.env.DB.prepare(
          'SELECT * FROM thread_comments WHERE thread_uri = ? ORDER BY created_at ASC LIMIT 500',
        )
          .bind(uri)
          .all<CommentRow>();
        const outboundRows = await c.env.DB.prepare(
          'SELECT from_uri, to_uri, relation, detected_at FROM thread_links WHERE from_uri = ? ORDER BY detected_at DESC',
        )
          .bind(uri)
          .all<{ from_uri: string; to_uri: string; relation: string; detected_at: number }>();
        const inboundRows = await c.env.DB.prepare(
          'SELECT from_uri, to_uri, relation, detected_at FROM thread_links WHERE to_uri = ? ORDER BY detected_at DESC',
        )
          .bind(uri)
          .all<{ from_uri: string; to_uri: string; relation: string; detected_at: number }>();

        const configRow = await c.env.DB.prepare(
          'SELECT ir_json FROM org_configs WHERE github_org = ?',
        )
          .bind(thread.github_org)
          .first<{ ir_json: string }>();
        const ir = parseJson<Record<string, any>>(configRow?.ir_json, {});
        const ownerKeys = new Set<string>();
        const repos: Array<Record<string, any>> = Array.isArray(ir.repos) ? ir.repos : [];
        for (const repo of repos) {
          if (
            thread.repo_full_name &&
            String(repo.full_name ?? '').toLowerCase() === thread.repo_full_name.toLowerCase() &&
            Array.isArray(repo.owner_groups)
          ) {
            for (const key of repo.owner_groups) if (typeof key === 'string') ownerKeys.add(key);
          }
        }
        if (thread.channel_id && Array.isArray(ir.sources)) {
          for (const source of ir.sources as Array<Record<string, any>>) {
            if (
              String(source.channel_id ?? '') === thread.channel_id &&
              typeof source.group_key === 'string'
            ) {
              ownerKeys.add(source.group_key);
            }
          }
        }
        const groups: Array<Record<string, any>> = Array.isArray(ir.groups) ? ir.groups : [];
        const responsibleGroups = groups.filter((group) => ownerKeys.has(String(group.key)));

        return c.json(
          {
            thread: serializeThread(thread),
            comments: (commentRows.results ?? []).map(serializeComment),
            links: {
              outbound: outboundRows.results ?? [],
              inbound: inboundRows.results ?? [],
            },
            responsible_groups: responsibleGroups,
          },
          200,
        );
      }),
  );

  // 5. GET /api/v1/triage
  app.openapi(
    createRoute({
      method: 'get',
      path: '/api/v1/triage',
      tags: ['public'],
      summary:
        'Loop Engineering triage: unanswered community posts, unlabeled issues, pending PR reviews',
      request: { query: triageQuerySchema },
      responses: { 200: jsonOk('Triage lists', TriageResponseSchema), 400: jsonBadRequest },
    }),
    async (c) =>
      edgeCached(c, 60, async () => {
        const base = buildThreadFilters(c);
        const limit = clampInt(c.req.query('limit'), 50, 1, 200);
        const onlyUnanswered = ['1', 'true', 'yes'].includes(
          (c.req.query('unanswered') ?? '').trim().toLowerCase(),
        );
        const baseClauses = base.clauses;
        const baseParams = base.params;
        const runList = async (extraClause: string, extraParams: (string | number)[] = []) => {
          const clauses = [...baseClauses, extraClause];
          const rows = await c.env.DB.prepare(
            `SELECT t.* FROM threads t WHERE ${clauses.join(' AND ')} ORDER BY t.updated_at DESC LIMIT ?`,
          )
            .bind(...baseParams, ...extraParams, limit)
            .all<ThreadRow>();
          return (rows.results ?? []).map(serializeThread);
        };
        const unanswered = await runList(
          `t.kind = 'discord_post' AND t.state != 'closed' AND t.is_bot = 0
           AND NOT EXISTS (
             SELECT 1 FROM thread_comments c
             WHERE c.thread_uri = t.uri AND c.kind = 'discord_reply' AND c.is_bot = 0
           )`,
        );
        if (onlyUnanswered) {
          return c.json(
            {
              generated_at: Date.now(),
              unanswered_community: unanswered,
              unlabeled_issues: [],
              pending_reviews: [],
            },
            200,
          );
        }
        const unlabeled = await runList(
          `t.kind = 'issue' AND t.state = 'open'
           AND (t.labels_json IS NULL OR t.labels_json IN ('[]', ''))`,
        );
        const pendingReviews = await runList(
          `t.kind = 'pr' AND t.state = 'open' AND t.is_bot = 0
           AND EXISTS (
             SELECT 1 FROM pr_details pd
             WHERE pd.thread_uri = t.uri AND pd.merged = 0 AND pd.is_draft = 0 AND pd.review_count = 0
           )`,
        );
        return c.json(
          {
            generated_at: Date.now(),
            unanswered_community: unanswered,
            unlabeled_issues: unlabeled,
            pending_reviews: pendingReviews,
          },
          200,
        );
      }),
  );

  // 6. GET /api/v1/events
  app.openapi(
    createRoute({
      method: 'get',
      path: '/api/v1/events',
      tags: ['public'],
      summary: 'Optional audit events stream (governance default, off returns enabled:false)',
      request: { query: eventsQuerySchema },
      responses: { 200: jsonOk('Events', EventsResponseSchema), 400: jsonBadRequest },
    }),
    async (c) =>
      edgeCached(c, 30, async () => {
        const config = getConfig(c.env);
        if (config.events.mode === 'off') {
          return c.json({ enabled: false, events: [] }, 200);
        }
        const clauses: string[] = [];
        const params: (string | number)[] = [];
        const org = c.req.query('org')?.trim().toLowerCase();
        const type = c.req.query('type')?.trim();
        const sinceMs = parseSince(c.req.query('since'));
        if (org) {
          clauses.push('github_org = ?');
          params.push(org);
        }
        if (type) {
          clauses.push("(event_type = ? OR event_type LIKE ? ESCAPE '\\')");
          params.push(type, `${escapeLike(type)}.%`);
        }
        if (sinceMs !== null) {
          clauses.push('occurred_at >= ?');
          params.push(sinceMs);
        }
        const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
        const limit = clampInt(c.req.query('limit'), 50, 1, 200);
        const offset = clampInt(c.req.query('offset'), 0, 0, 100000);
        const countRow = await c.env.DB.prepare(`SELECT COUNT(*) AS count FROM events ${where}`)
          .bind(...params)
          .first<{ count: number }>();
        const rows = await c.env.DB.prepare(
          `SELECT * FROM events ${where} ORDER BY occurred_at DESC LIMIT ? OFFSET ?`,
        )
          .bind(...params, limit, offset)
          .all<EventRow>();
        return c.json(
          {
            enabled: true,
            mode: config.events.mode,
            events: (rows.results ?? []).map(serializeEvent),
            total: Number(countRow?.count ?? 0),
            limit,
            offset,
          },
          200,
        );
      }),
  );

  // 7. GET /api/v1/stats/pulse
  app.openapi(
    createRoute({
      method: 'get',
      path: '/api/v1/stats/pulse',
      tags: ['public'],
      summary: 'Org Pulse dashboard statistics from pre-aggregated rollups',
      request: { query: pulseQuerySchema },
      responses: { 200: jsonOk('Pulse statistics', PulseResponseSchema), 400: jsonBadRequest },
    }),
    async (c) =>
      edgeCached(c, 120, async () => {
        const org = c.req.query('org')?.trim().toLowerCase() || null;
        const now = Date.now();
        const days = clampInt(c.req.query('days'), 365, 1, 365);
        const where = org ? 'WHERE github_org = ?' : '';
        const orgClause = org ? 'AND github_org = ?' : '';
        const params = org ? [org] : [];
        const cutoffDay = new Date(now - days * 86_400_000).toISOString().slice(0, 10);
        const seriesParams = org ? [cutoffDay, org] : [cutoffDay];
        const db = c.env.DB;
        const [totalsResult, seriesResult, activeResult, ttfrCountResult, releaseResult] =
          (await db.batch([
            db
              .prepare(
                `SELECT
                 COALESCE(SUM(prs_opened), 0) AS prs_opened,
                 COALESCE(SUM(prs_merged), 0) AS prs_merged,
                 COALESCE(SUM(pr_reviews), 0) AS pr_reviews,
                 COALESCE(SUM(issues_opened), 0) AS issues_opened,
                 COALESCE(SUM(issues_closed), 0) AS issues_closed,
                 COALESCE(SUM(discussions), 0) AS discussions,
                 COALESCE(SUM(community_posts), 0) AS community_posts
               FROM activity_rollups ${where}`,
              )
              .bind(...params),
            db
              .prepare(
                `SELECT day,
                 SUM(prs_opened) AS prs_opened,
                 SUM(prs_merged) AS prs_merged,
                 SUM(pr_reviews) AS pr_reviews,
                 SUM(issues_opened) AS issues_opened,
                 SUM(issues_closed) AS issues_closed,
                 SUM(discussions) AS discussions,
                 SUM(community_posts) AS community_posts
               FROM activity_rollups
               WHERE day >= ? ${orgClause}
               GROUP BY day ORDER BY day ASC`,
              )
              .bind(...seriesParams),
            db
              .prepare(
                `SELECT
                 COUNT(DISTINCT CASE WHEN last_active_at >= ? THEN github_login END) AS days_30,
                 COUNT(DISTINCT CASE WHEN last_active_at >= ? THEN github_login END) AS days_90
               FROM contributor_stats WHERE is_bot = 0 ${orgClause}`,
              )
              .bind(now - 30 * 86_400_000, now - 90 * 86_400_000, ...params),
            db
              .prepare(
                `SELECT COUNT(*) AS count FROM pr_details
               WHERE first_response_ms IS NOT NULL ${org ? 'AND github_org = ?' : ''}`,
              )
              .bind(...params),
            db
              .prepare(`SELECT * FROM releases ${where} ORDER BY published_at DESC LIMIT 8`)
              .bind(...params),
          ])) as unknown as Array<{ results?: Array<Record<string, unknown>> }>;

        const totalsRow = totalsResult?.results?.[0];
        const totals = {
          prs_opened: Number(totalsRow?.prs_opened ?? 0),
          prs_merged: Number(totalsRow?.prs_merged ?? 0),
          pr_reviews: Number(totalsRow?.pr_reviews ?? 0),
          issues_opened: Number(totalsRow?.issues_opened ?? 0),
          issues_closed: Number(totalsRow?.issues_closed ?? 0),
          discussions: Number(totalsRow?.discussions ?? 0),
          community_posts: Number(totalsRow?.community_posts ?? 0),
        };
        const activeRow = activeResult?.results?.[0];
        const ttfrCount = Number(ttfrCountResult?.results?.[0]?.count ?? 0);
        let ttfrMedian: number | null = null;
        if (ttfrCount > 0) {
          const offset = Math.floor((ttfrCount - 1) / 2);
          const medianRows = await db
            .prepare(
              `SELECT first_response_ms FROM pr_details
               WHERE first_response_ms IS NOT NULL ${org ? 'AND github_org = ?' : ''}
               ORDER BY first_response_ms ASC LIMIT 2 OFFSET ?`,
            )
            .bind(...params, offset)
            .all<{ first_response_ms: number }>();
          const values = (medianRows.results ?? [])
            .map((row) => Number(row.first_response_ms))
            .filter((value) => Number.isFinite(value));
          if (ttfrCount % 2 === 1) {
            if (values.length >= 1) ttfrMedian = values[0];
          } else if (values.length >= 2) {
            ttfrMedian = Math.round((values[0] + values[1]) / 2);
          }
        }
        return c.json(
          {
            generated_at: now,
            org,
            totals,
            series: (seriesResult?.results ?? []).map((row) => ({
              day: String(row.day),
              prs_opened: Number(row.prs_opened ?? 0),
              prs_merged: Number(row.prs_merged ?? 0),
              pr_reviews: Number(row.pr_reviews ?? 0),
              issues_opened: Number(row.issues_opened ?? 0),
              issues_closed: Number(row.issues_closed ?? 0),
              discussions: Number(row.discussions ?? 0),
              community_posts: Number(row.community_posts ?? 0),
            })),
            active_contributors: {
              days_30: Number(activeRow?.days_30 ?? 0),
              days_90: Number(activeRow?.days_90 ?? 0),
            },
            merge_rate: totals.prs_opened > 0 ? totals.prs_merged / totals.prs_opened : 0,
            ttfr_median_ms: ttfrMedian,
            releases: (releaseResult?.results ?? []).map((row) =>
              serializeRelease(row as unknown as ReleaseRow),
            ),
          },
          200,
        );
      }),
  );

  // 8. GET /api/v1/contributors
  app.openapi(
    createRoute({
      method: 'get',
      path: '/api/v1/contributors',
      tags: ['public'],
      summary: 'Public contributor leaderboard',
      request: { query: contributorsQuerySchema },
      responses: {
        200: jsonOk('Contributor leaderboard', ContributorsResponseSchema),
        400: jsonBadRequest,
      },
    }),
    async (c) =>
      edgeCached(c, 120, async () => {
        const org = c.req.query('org')?.trim().toLowerCase() || null;
        const q = c.req.query('q')?.trim().toLowerCase() ?? '';
        const includeBots = ['1', 'true', 'yes'].includes(
          (c.req.query('include_bots') ?? '').toLowerCase(),
        );
        const limit = clampInt(c.req.query('limit'), 20, 1, 100);
        const offset = clampInt(c.req.query('offset'), 0, 0, 100000);
        const clauses: string[] = [];
        const params: (string | number)[] = [];
        if (!includeBots) clauses.push('is_bot = 0');
        if (org) {
          clauses.push('github_org = ?');
          params.push(org);
        }
        if (q) {
          clauses.push("github_login LIKE ? ESCAPE '\\'");
          params.push(`%${escapeLike(q)}%`);
        }
        const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
        const countRow = await c.env.DB.prepare(
          `SELECT COUNT(DISTINCT github_login) AS count FROM contributor_stats ${where}`,
        )
          .bind(...params)
          .first<{ count: number }>();
        const rows = await c.env.DB.prepare(
          `SELECT
             github_login,
             MAX(is_bot) AS is_bot,
             MAX(avatar_url) AS avatar_url,
             SUM(prs_opened) AS prs_opened,
             SUM(prs_merged) AS prs_merged,
             SUM(prs_reviewed) AS prs_reviewed,
             SUM(issues_opened) AS issues_opened,
             SUM(discussions_opened) AS discussions_opened,
             SUM(discussions_answered) AS discussions_answered,
             SUM(issues_replied) AS issues_replied,
             SUM(discord_posts_opened) AS discord_posts_opened,
             SUM(community_replied) AS community_replied,
             SUM(total_additions) AS total_additions,
             SUM(total_deletions) AS total_deletions,
             MIN(first_seen_at) AS first_seen_at,
             MAX(last_active_at) AS last_active_at,
             GROUP_CONCAT(DISTINCT github_org) AS orgs
           FROM contributor_stats ${where}
           GROUP BY github_login
           ORDER BY SUM(prs_merged) DESC, SUM(prs_opened) DESC, github_login ASC
           LIMIT ? OFFSET ?`,
        )
          .bind(...params, limit, offset)
          .all<Record<string, unknown>>();
        return c.json(
          {
            contributors: (rows.results ?? []).map((row) => ({
              github_login: String(row.github_login),
              is_bot: Number(row.is_bot) === 1,
              avatar_url: row.avatar_url ?? null,
              prs_opened: Number(row.prs_opened ?? 0),
              prs_merged: Number(row.prs_merged ?? 0),
              prs_reviewed: Number(row.prs_reviewed ?? 0),
              issues_opened: Number(row.issues_opened ?? 0),
              discussions_opened: Number(row.discussions_opened ?? 0),
              discussions_answered: Number(row.discussions_answered ?? 0),
              issues_replied: Number(row.issues_replied ?? 0),
              discord_posts_opened: Number(row.discord_posts_opened ?? 0),
              community_replied: Number(row.community_replied ?? 0),
              total_additions: Number(row.total_additions ?? 0),
              total_deletions: Number(row.total_deletions ?? 0),
              first_seen_at: Number(row.first_seen_at ?? 0),
              last_active_at: Number(row.last_active_at ?? 0),
              orgs: String(row.orgs ?? '')
                .split(',')
                .filter(Boolean)
                .sort(),
            })),
            total: Number(countRow?.count ?? 0),
            limit,
            offset,
            org,
            include_bots: includeBots,
          },
          200,
        );
      }),
  );

  // 9. GET /api/v1/contributors/:login
  app.openapi(
    createRoute({
      method: 'get',
      path: '/api/v1/contributors/{login}',
      tags: ['public'],
      summary: 'Single contributor multi-dimensional details, roles, and recent facts',
      request: {
        params: z.object({
          login: z.string().describe('GitHub login of the contributor (case-insensitive)'),
        }),
        query: contributorDetailQuerySchema,
      },
      responses: {
        200: jsonOk('Contributor detail', ContributorDetailResponseSchema),
        400: jsonBadRequest,
        404: jsonNotFound,
      },
    }),
    async (c) =>
      edgeCached(c, 120, async () => {
        const login = (c.req.param('login') ?? '').toLowerCase();
        const org = c.req.query('org')?.trim().toLowerCase() || undefined;
        const profile = await fetchContributorProfile(c.env.DB, login, org);
        if (!profile.found) return c.json({ error: 'contributor_not_found' }, 404);
        return c.json({ ...profile, login: profile.login }, 200);
      }),
  );

  // 10. GET /c/:login/proof.json (Ed25519 signed proof)
  app.openapi(
    createRoute({
      method: 'get',
      path: '/c/{login}/proof.json',
      tags: ['public'],
      summary: 'Ed25519 signed verifiable contribution proof JSON',
      request: {
        params: z.object({
          login: z
            .string()
            .describe('GitHub login of the contributor to sign a proof for (case-insensitive)'),
        }),
      },
      responses: {
        200: jsonOk('Signed contributor proof', ContributorProofResponseSchema),
        400: jsonBadRequest,
        404: jsonNotFound,
      },
    }),
    async (c) =>
      edgeCached(c, 300, async () => {
        const login = (c.req.param('login') ?? '').toLowerCase();
        const profile = await fetchContributorProfile(c.env.DB, login);
        if (!profile.found) return c.json({ error: 'contributor_not_found' }, 404);
        const config = getConfig(c.env);
        const keys = await ensureSigningKeys(c.env);
        const generatedAt = Date.now();
        const verification = {
          algorithm: 'EdDSA',
          curve: 'Ed25519',
          encoding: 'base64url',
          canonicalization: 'json-canonical',
          public_key_url: `${config.public_url}/.well-known/osdi-pubkey.json`,
        };
        const proofBase = {
          version: 1,
          type: 'osdi.contributor_proof',
          subject: {
            github_login: profile.login,
            avatar_url: profile.avatar_url,
          },
          site: {
            name: config.site_name,
            public_url: config.public_url,
          },
          generated_at: generatedAt,
          stats: {
            ...profile.totals,
            first_seen_at: profile.first_seen_at,
            last_active_at: profile.last_active_at,
          },
          orgs: profile.orgs,
          roles: profile.roles,
          recent: {
            threads: profile.recent.threads.slice(0, 10).map((thread) => ({
              uri: thread.uri,
              kind: thread.kind,
              title: thread.title,
              url: thread.url,
              created_at: thread.created_at,
            })),
            comments: profile.recent.comments.slice(0, 10).map((comment) => ({
              id: comment.id,
              thread_uri: comment.thread_uri,
              kind: comment.kind,
              url: comment.url,
              created_at: comment.created_at,
            })),
            merged_prs: profile.recent.merged_prs.slice(0, 10),
          },
          verification,
        };
        const signature = await signPayload(keys.privateJwk, canonicalizeJson(proofBase));
        return c.json({ ...proofBase, signature }, 200);
      }),
  );

  // 11. GET /c/:login/card.svg (pure TS SVG template)
  app.openapi(
    createRoute({
      method: 'get',
      path: '/c/{login}/card.svg',
      tags: ['public'],
      summary: 'Dynamic SVG contributor proof card',
      request: {
        params: z.object({
          login: z
            .string()
            .describe('GitHub login of the contributor to render a card for (case-insensitive)'),
        }),
        query: z.object({
          theme: z
            .enum(['light', 'dark'])
            .optional()
            .describe('Card visual theme: light (default) or dark'),
        }),
      },
      responses: {
        200: {
          description: 'SVG card',
          content: { 'image/svg+xml': { schema: z.string() } },
        },
        400: jsonBadRequest,
        404: jsonNotFound,
      },
    }),
    async (c) =>
      edgeCached(c, 300, async () => {
        const login = (c.req.param('login') ?? '').toLowerCase();
        const profile = await fetchContributorProfile(c.env.DB, login);
        if (!profile.found) return c.json({ error: 'contributor_not_found' }, 404);
        const config = getConfig(c.env);
        const svg = renderContributorCardSvg({
          login: profile.login,
          siteName: config.site_name,
          totals: profile.totals,
          roles: profile.roles,
          firstSeenAt: profile.first_seen_at,
          lastActiveAt: profile.last_active_at,
          theme: c.req.valid('query').theme ?? 'light',
        });
        return new Response(svg, {
          status: 200,
          headers: {
            'content-type': 'image/svg+xml; charset=utf-8',
          },
        });
      }),
  );

  // 12. GET /.well-known/osdi-pubkey.json
  app.openapi(
    createRoute({
      method: 'get',
      path: '/.well-known/osdi-pubkey.json',
      tags: ['public'],
      summary: 'Instance Ed25519 public key (JWK) for offline proof verification',
      responses: {
        200: jsonOk('Public JWK', PublicKeyJwkResponseSchema),
        400: jsonBadRequest,
        503: jsonError('Service unavailable: instance signing key is not configured'),
      },
    }),
    async (c) =>
      edgeCached(c, 3600, async () => {
        const jwk = await getPublicSigningJwk(c.env);
        return c.json(jwk as Record<string, unknown>, 200);
      }),
  );

  // 13. GET /api/v1/health
  app.openapi(
    createRoute({
      method: 'get',
      path: '/api/v1/health',
      tags: ['public'],
      summary:
        'Sync watermarks, webhook heartbeat, task error status, and layered instance and org readiness (no-store)',
      responses: {
        200: jsonOk('Health status', HealthResponseSchema),
        400: jsonBadRequest,
        503: jsonError('Service unavailable: database schema is not migrated'),
      },
    }),
    async (c) => {
      const config = getConfig(c.env);
      const now = Date.now();
      const taskRows = await c.env.DB.prepare(
        `SELECT task_key, priority, github_org, cursor, etag, status, lease_until, next_run_at, last_run_at, error_count, last_error
         FROM sync_tasks ORDER BY priority ASC, task_key ASC`,
      ).all<Record<string, unknown>>();
      const orgRows = await c.env.DB.prepare(
        'SELECT github_org, commit_sha, pushed_at FROM org_configs ORDER BY github_org',
      ).all<{ github_org: string; commit_sha: string; pushed_at: number }>();
      const installationRows = await c.env.DB.prepare(
        'SELECT github_org FROM github_installations WHERE suspended_at IS NULL',
      ).all<{ github_org: string }>();
      const discordSourceRows = await c.env.DB.prepare(
        "SELECT github_org, COUNT(*) AS count FROM ingest_sources WHERE provider = 'discord' GROUP BY github_org",
      ).all<{ github_org: string; count: number }>();
      const heartbeatRow = await c.env.DB.prepare(
        "SELECT value FROM system_kv WHERE key = 'webhook_last_received_at'",
      ).first<{ value: string }>();
      const heartbeat = heartbeatRow ? Number(heartbeatRow.value) : null;
      const githubApp = await validateGithubAppConfig(c.env);
      const githubAppSlug = await getSystemValue(c.env, 'github_app_slug');
      const rawTasks = taskRows.results ?? [];
      const tasks = rawTasks.map((row) => ({
        task_key: String(row.task_key ?? ''),
        priority: Number(row.priority),
        github_org: String(row.github_org ?? ''),
        cursor: row.cursor === null || row.cursor === undefined ? null : String(row.cursor),
        etag: row.etag === null || row.etag === undefined ? null : String(row.etag),
        status: String(row.status ?? ''),
        lease_until: Number(row.lease_until ?? 0),
        next_run_at: Number(row.next_run_at ?? 0),
        last_run_at:
          row.last_run_at === null || row.last_run_at === undefined
            ? null
            : Number(row.last_run_at),
        error_count: Number(row.error_count ?? 0),
        last_error:
          row.last_error === null || row.last_error === undefined ? null : String(row.last_error),
      }));

      const installedOrgs = new Set(
        (installationRows.results ?? []).map((row) => row.github_org.toLowerCase()),
      );
      const syncedOrgs = new Set(
        (orgRows.results ?? []).map((row) => row.github_org.toLowerCase()),
      );
      const discordSourceCounts = new Map<string, number>();
      for (const row of discordSourceRows.results ?? []) {
        discordSourceCounts.set(row.github_org.toLowerCase(), Number(row.count ?? 0));
      }
      const latestErrors = new Map<string, { lastRunAt: number; taskKey: string; error: string }>();
      for (const row of rawTasks) {
        const org = String(row.github_org ?? '').toLowerCase();
        const error =
          row.last_error === null || row.last_error === undefined ? '' : String(row.last_error);
        if (!org || !error) continue;
        const lastRunAt =
          row.last_run_at === null || row.last_run_at === undefined
            ? Number.NEGATIVE_INFINITY
            : Number(row.last_run_at);
        const taskKey = String(row.task_key ?? '');
        const previous = latestErrors.get(org);
        if (
          !previous ||
          lastRunAt > previous.lastRunAt ||
          (lastRunAt === previous.lastRunAt && taskKey > previous.taskKey)
        ) {
          latestErrors.set(org, { lastRunAt, taskKey, error });
        }
      }
      const orgs: Record<
        string,
        {
          github_app_installed: boolean;
          config_synced: boolean;
          discord_sources: number;
          last_error: string | null;
        }
      > = {};
      for (const org of config.orgs) {
        const key = org.toLowerCase();
        orgs[key] = {
          github_app_installed: installedOrgs.has(key),
          config_synced: syncedOrgs.has(key),
          discord_sources: discordSourceCounts.get(key) ?? 0,
          last_error: latestErrors.get(key)?.error ?? null,
        };
      }

      const c2 = c.json(
        {
          ok: true,
          generated_at: now,
          site_name: config.site_name,
          events_mode: config.events.mode,
          d1: 'ok',
          instance: {
            github_app_configured: githubApp.configured,
            github_app_valid: githubApp.valid,
            github_app_slug: githubAppSlug,
            signing_key_configured: isSigningKeyConfigured(c.env),
            discord_bot_configured: Boolean(c.env.DISCORD_BOT_TOKEN?.trim()),
          },
          orgs,
          webhook_last_received_at:
            heartbeat !== null && Number.isFinite(heartbeat) ? heartbeat : null,
          org_configs: (orgRows.results ?? []).map((row) => ({
            github_org: row.github_org,
            commit_sha: row.commit_sha,
            pushed_at: row.pushed_at,
          })),
          sync_tasks: tasks,
          errors: tasks.filter((task) => task.error_count > 0 || task.last_error),
        },
        200,
      );
      c2.headers.set('Cache-Control', 'no-store');
      return c2;
    },
  );
}
