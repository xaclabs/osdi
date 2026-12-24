import type { Context } from 'hono';
import { getConfig, isAllowedOrg, type OSDIEnv } from '../config';
import { defaultFetch } from '../cron/budget';
import { verifyGithubSignature } from '../lib/crypto';
import { createEventSink, type OSDIEvent } from '../lib/events';
import {
  buildCommentUpsert,
  buildLinkStatements,
  buildPrDetailsUpsert,
  buildThreadUpsert,
} from '../lib/ingest';
import { type ExtractedLink, extractThreadLinks, mergeLinks } from '../lib/links';
import { syncLatestOrgConfigFromGithub, syncOrgConfigFromGithub } from '../lib/org-sync';
import {
  addAvatarHint,
  createTouched,
  recomputeTouched,
  type TouchedState,
  touchComment,
  touchPrDetails,
  touchThread,
} from '../lib/recompute';
import { getSystemValue } from '../lib/secrets';
import { isBotUser, lowerOrNull, sanitizeLabels, toMs, toMsOrNull } from '../lib/util';

const ALLOWED_EVENTS = new Set([
  'installation',
  'installation_repositories',
  'issues',
  'push',
  'issue_comment',
  'pull_request',
  'pull_request_review',
  'pull_request_review_comment',
  'discussion',
  'discussion_comment',
  'release',
  'repository',
  'label',
  'team',
  'membership',
  'organization',
]);

type JsonObject = Record<string, any>;

function repoFullNameFromPayload(payload: JsonObject, org: string): string | null {
  const full = payload.repository?.full_name;
  if (typeof full === 'string' && full.trim()) return full.trim().toLowerCase();
  const name = payload.repository?.name;
  if (typeof name === 'string' && name.trim()) return `${org}/${name.trim().toLowerCase()}`;
  return null;
}

function loginOf(user: JsonObject | undefined | null): string {
  return typeof user?.login === 'string' ? user.login.toLowerCase() : 'ghost';
}

function authorHandleOf(user: JsonObject | undefined | null): string {
  return typeof user?.login === 'string' && user.login.length > 0 ? user.login : 'ghost';
}

function githubUrl(kind: 'issues' | 'pull' | 'discussions', repo: string, number: number): string {
  if (kind === 'pull') return `https://github.com/${repo}/pull/${number}`;
  if (kind === 'discussions') return `https://github.com/${repo}/discussions/${number}`;
  return `https://github.com/${repo}/issues/${number}`;
}

function normalizeIssueState(raw: unknown): 'open' | 'closed' {
  return raw === 'closed' ? 'closed' : 'open';
}

function compactGovernancePayload(event: string, payload: JsonObject): JsonObject {
  const out: JsonObject = { action: payload.action };
  if (payload.sender?.login) out.actor = String(payload.sender.login).toLowerCase();
  if (payload.organization?.login)
    out.organization = String(payload.organization.login).toLowerCase();
  if (payload.repository?.full_name)
    out.repository = String(payload.repository.full_name).toLowerCase();
  if (event === 'team' || event === 'membership') {
    if (payload.team?.slug) out.team_slug = String(payload.team.slug).toLowerCase();
    if (payload.team?.name) out.team_name = payload.team.name;
    if (payload.team?.privacy) out.team_privacy = payload.team.privacy;
    if (payload.member?.login) out.member_login = String(payload.member.login).toLowerCase();
    if (payload.member?.role) out.member_role = payload.member.role;
  }
  if (event === 'label' && payload.label) {
    out.label = {
      name: payload.label.name,
      color: payload.label.color,
      description: payload.label.description,
    };
  }
  if (event === 'repository' && payload.repository) {
    out.repository_meta = {
      name: payload.repository.name,
      private: payload.repository.private === true,
      archived: payload.repository.archived === true,
      default_branch: payload.repository.default_branch,
      visibility: payload.repository.visibility,
    };
  }
  if (event === 'organization' && payload.organization) {
    out.organization_meta = {
      login: payload.organization.login,
      description: payload.organization.description,
      website: payload.organization.website,
    };
  }
  return out;
}

function governanceTargetUri(
  event: string,
  payload: JsonObject,
  repo: string | null,
): string | null {
  if (event === 'team' && payload.team?.slug)
    return `team:${String(payload.team.slug).toLowerCase()}`;
  if (event === 'membership' && payload.member?.login)
    return `member:${String(payload.member.login).toLowerCase()}`;
  if (event === 'label' && repo && payload.label?.name)
    return `${repo}#label:${payload.label.name}`;
  if (event === 'repository' && repo) return repo;
  if (event === 'organization' && payload.organization?.login)
    return `org:${String(payload.organization.login).toLowerCase()}`;
  return repo;
}

function summarizeGovernanceEvent(
  event: string,
  action: string,
  payload: JsonObject,
  repo: string | null,
): string {
  const target =
    payload.team?.slug ??
    payload.member?.login ??
    payload.label?.name ??
    payload.repository?.full_name ??
    payload.organization?.login ??
    repo ??
    '';
  return `${event}.${action}${target ? ` ${String(target).toLowerCase()}` : ''}`.trim();
}

async function collectDeletedThreadTouched(
  env: OSDIEnv,
  uri: string,
  org: string,
  repo: string,
  now: number,
  fallback: {
    authorGithubLogin?: string | null;
    createdAt?: number;
    updatedAt?: number;
    closedAt?: number | null;
  } = {},
): Promise<TouchedState> {
  const touched = createTouched();
  const threadRow = await env.DB.prepare(
    `SELECT github_org, repo_full_name, author_github_login, created_at, updated_at, closed_at
     FROM threads WHERE uri = ?`,
  )
    .bind(uri)
    .first<{
      github_org: string;
      repo_full_name: string | null;
      author_github_login: string | null;
      created_at: number;
      updated_at: number;
      closed_at: number | null;
    }>();
  const effectiveOrg = (threadRow?.github_org ?? org).toLowerCase();
  const effectiveRepo = threadRow?.repo_full_name ?? repo;
  touchThread(touched, {
    uri,
    githubOrg: effectiveOrg,
    repoFullName: effectiveRepo,
    authorGithubLogin: threadRow?.author_github_login ?? fallback.authorGithubLogin ?? null,
    createdAt: threadRow?.created_at ?? fallback.createdAt ?? now,
    updatedAt: threadRow?.updated_at ?? fallback.updatedAt ?? now,
    closedAt: threadRow?.closed_at ?? fallback.closedAt ?? null,
  });

  const prRow = await env.DB.prepare(
    'SELECT github_org, repo_full_name, author_login, merged, merged_at FROM pr_details WHERE thread_uri = ?',
  )
    .bind(uri)
    .first<{
      github_org: string;
      repo_full_name: string;
      author_login: string;
      merged: number;
      merged_at: number | null;
    }>();
  if (prRow) {
    touchPrDetails(touched, {
      threadUri: uri,
      githubOrg: prRow.github_org.toLowerCase(),
      repoFullName: prRow.repo_full_name,
      authorLogin: prRow.author_login,
      merged: prRow.merged,
      mergedAt: prRow.merged_at,
    });
  }

  const commentRows = await env.DB.prepare(
    `SELECT author_github_login, kind, created_at, updated_at
     FROM thread_comments WHERE thread_uri = ? AND author_github_login IS NOT NULL`,
  )
    .bind(uri)
    .all<{
      author_github_login: string;
      kind: string;
      created_at: number;
      updated_at: number;
    }>();
  for (const row of commentRows.results ?? []) {
    touchComment(
      touched,
      {
        threadUri: uri,
        kind: row.kind,
        authorGithubLogin: row.author_github_login,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
      },
      effectiveOrg,
      effectiveRepo,
    );
  }
  return touched;
}

function webhookHeartbeatStatement(env: OSDIEnv, now: number): D1PreparedStatement {
  return env.DB.prepare(
    `INSERT INTO system_kv (key, value, is_secret, updated_at)
     VALUES ('webhook_last_received_at', ?, 0, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
  ).bind(String(now), now);
}

export async function handleGithubWebhook(c: Context<{ Bindings: OSDIEnv }>): Promise<Response> {
  const env = c.env;
  const config = getConfig(env);
  const rawBody = new Uint8Array(await c.req.arrayBuffer());
  if (env.OSDI_TRUSTED_INTERNAL_WEBHOOK !== true) {
    const signature = c.req.header('x-hub-signature-256');
    const webhookSecret = await getSystemValue(env, 'github_webhook_secret');
    if (!webhookSecret) {
      return c.json({ ok: false, error: 'webhook_secret_not_configured' }, 500);
    }
    if (!(await verifyGithubSignature(webhookSecret, rawBody, signature))) {
      return c.json({ ok: false, error: 'invalid_signature' }, 401);
    }
  }

  let payload: JsonObject;
  try {
    const parsed: unknown = JSON.parse(new TextDecoder().decode(rawBody));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return c.json({ ok: false, error: 'invalid_json' }, 400);
    }
    payload = parsed as JsonObject;
  } catch {
    return c.json({ ok: false, error: 'invalid_json' }, 400);
  }

  const rawEvent = c.req.header('x-github-event');
  if (!rawEvent?.trim()) {
    return c.json({ ok: false, error: 'missing_event' }, 400);
  }
  const event = rawEvent.trim().toLowerCase();
  const delivery = c.req.header('x-github-delivery') ?? crypto.randomUUID();
  const now = Date.now();

  // Guardrail 1: hard-drop any private repository event immediately.
  if (payload.repository?.private === true) {
    return c.json({ ok: true, ignored: 'private_repository', event, delivery });
  }

  // Guardrail 2: unified org extraction + allowlist check.
  const pushRepoOwner =
    event === 'push'
      ? (payload.repository?.owner?.login ??
        (typeof payload.repository?.full_name === 'string'
          ? payload.repository.full_name.split('/')[0]
          : undefined))
      : undefined;
  const rawOrg =
    payload.organization?.login ?? payload.installation?.account?.login ?? pushRepoOwner;
  const org = typeof rawOrg === 'string' ? rawOrg.toLowerCase() : null;
  if (event === 'installation' && payload.installation?.account?.type !== 'Organization') {
    return c.json({ ok: true, ignored: 'not_organization', event, delivery });
  }
  if (
    event === 'installation_repositories' &&
    payload.installation?.account?.type &&
    payload.installation.account.type !== 'Organization'
  ) {
    return c.json({ ok: true, ignored: 'not_organization', event, delivery });
  }
  if (!org || !isAllowedOrg(config, org)) {
    return c.json({ ok: true, ignored: 'org_not_allowed', event, delivery });
  }

  if (!ALLOWED_EVENTS.has(event)) {
    return c.json({ ok: true, ignored: 'event_not_allowed', event, delivery });
  }

  // Real-time org configuration sync on pushes to <org>/.osdi default branch.
  if (event === 'push') {
    const repoName =
      typeof payload.repository?.name === 'string' ? payload.repository.name.toLowerCase() : '';
    if (repoName !== '.osdi') {
      return c.json({ ok: true, ignored: true, reason: 'non_osdi_push' });
    }
    const defaultBranch =
      typeof payload.repository?.default_branch === 'string' &&
      payload.repository.default_branch.trim()
        ? payload.repository.default_branch.trim()
        : 'main';
    const ref = typeof payload.ref === 'string' ? payload.ref : '';
    if (payload.deleted === true || ref !== `refs/heads/${defaultBranch}`) {
      return c.json({ ok: true, ignored: true, reason: 'non_default_branch' });
    }
    const after = typeof payload.after === 'string' ? payload.after : '';
    if (!/^[0-9a-fA-F]{40}$/.test(after) || /^0{40}$/.test(after)) {
      return c.json({ ok: true, ignored: true, reason: 'invalid_commit_sha' });
    }
    const fetchImpl = env.OSDI_FETCH ?? defaultFetch;
    const result = await syncOrgConfigFromGithub(env, org, after, {
      fetchImpl,
      now,
      actor: 'github-webhook',
    });
    await webhookHeartbeatStatement(env, now).run();
    return c.json({
      ok: true,
      event: 'push',
      org,
      commit_sha: after,
      synced: result.ok,
      error: result.error,
    });
  }

  const eventSink = createEventSink(env.DB, config.events.mode);
  const touched: TouchedState = createTouched();
  const statements: D1PreparedStatement[] = [];
  const emittedEvents: OSDIEvent[] = [];
  const eventId = (suffix = '') => (suffix ? `${delivery}:${suffix}` : delivery);
  const action = typeof payload.action === 'string' ? payload.action : 'unknown';
  const senderLogin = lowerOrNull(payload.sender?.login);

  const makeEvent = (
    eventType: string,
    summary: string,
    extra: Partial<OSDIEvent> = {},
    suffix = '',
  ): OSDIEvent => ({
    id: eventId(suffix || eventType),
    source: 'github',
    githubOrg: org,
    eventType,
    repoFullName: repoFullNameFromPayload(payload, org),
    actor: senderLogin,
    summary,
    occurredAt: now,
    ...extra,
  });

  const appendLinks = (links: ExtractedLink[]) => {
    statements.push(...buildLinkStatements(env.DB, links));
  };

  // -------------------------------------------------------------------------
  // Installation events
  // -------------------------------------------------------------------------
  if (event === 'installation') {
    const installation = payload.installation ?? {};
    const installationId = Number(installation.id);
    if (Number.isFinite(installationId)) {
      if (action === 'deleted') {
        statements.push(
          env.DB.prepare(
            'DELETE FROM github_installations WHERE github_org = ? OR installation_id = ?',
          ).bind(org, installationId),
        );
      } else {
        const suspendedAt =
          action === 'suspend'
            ? now
            : action === 'unsuspend'
              ? null
              : toMsOrNull(installation.suspended_at);
        statements.push(
          env.DB.prepare(
            `INSERT INTO github_installations
               (github_org, installation_id, account_id, suspended_at, installed_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?)
             ON CONFLICT(github_org) DO UPDATE SET
               installation_id = excluded.installation_id,
               account_id = excluded.account_id,
               suspended_at = excluded.suspended_at,
               installed_at = MIN(github_installations.installed_at, excluded.installed_at),
               updated_at = excluded.updated_at`,
          ).bind(
            org,
            installationId,
            Number(installation.account?.id ?? 0),
            suspendedAt,
            toMs(installation.created_at, now),
            now,
          ),
        );
      }
    }
    emittedEvents.push(
      makeEvent(`installation.${action}`, `GitHub App installation ${action} for ${org}`, {
        payload: compactGovernancePayload(event, payload),
      }),
    );
  }

  if (event === 'installation_repositories') {
    const installation = payload.installation ?? {};
    const installationId = Number(installation.id);
    if (Number.isFinite(installationId)) {
      statements.push(
        env.DB.prepare(
          `INSERT INTO github_installations
             (github_org, installation_id, account_id, suspended_at, installed_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT(github_org) DO UPDATE SET
             installation_id = excluded.installation_id,
             account_id = excluded.account_id,
             updated_at = excluded.updated_at`,
        ).bind(
          org,
          installationId,
          Number(installation.account?.id ?? 0),
          toMsOrNull(installation.suspended_at),
          toMs(installation.created_at, now),
          now,
        ),
      );
    }
    const added = Array.isArray(payload.repositories_added)
      ? payload.repositories_added.filter((repo: JsonObject) => repo?.private !== true)
      : [];
    const removed = Array.isArray(payload.repositories_removed)
      ? payload.repositories_removed.filter((repo: JsonObject) => repo?.private !== true)
      : [];
    emittedEvents.push(
      makeEvent(
        `installation_repositories.${action}`,
        `Repositories ${action} for ${org}: +${added.length}/-${removed.length}`,
        {
          payload: {
            action,
            added: added
              .map((repo: JsonObject) => String(repo.full_name ?? '').toLowerCase())
              .filter(Boolean),
            removed: removed
              .map((repo: JsonObject) => String(repo.full_name ?? '').toLowerCase())
              .filter(Boolean),
          },
        },
      ),
    );
  }

  // -------------------------------------------------------------------------
  // Issues + issue comments
  // -------------------------------------------------------------------------
  const handleIssueParent = async (
    issue: JsonObject,
    repo: string,
    t: TouchedState,
    extraUpdatedAt = 0,
  ): Promise<{ uri: string; isPr: boolean; authorLogin: string }> => {
    const number = Number(issue.number);
    const uri = `gh:${repo}#${number}`;
    const user = issue.user;
    const login = loginOf(user);
    const isBot = isBotUser(user);
    const createdAt = toMs(issue.created_at, now);
    const updatedAt = Math.max(toMs(issue.updated_at, now), extraUpdatedAt);
    const closedAt = toMsOrNull(issue.closed_at);
    const state = normalizeIssueState(issue.state);
    const labels = sanitizeLabels(issue.labels);
    const isPr = Boolean(issue.pull_request);
    const authorHandle = authorHandleOf(user);
    if (issue.user?.avatar_url) addAvatarHint(t, org, login, issue.user.avatar_url);

    const threadStmt = await buildThreadUpsert(env.DB, {
      uri,
      kind: isPr ? 'pr' : 'issue',
      githubOrg: org,
      repoFullName: repo,
      externalId: `${repo}#${number}`,
      number,
      title: String(issue.title ?? ''),
      body: String(issue.body ?? ''),
      state,
      authorHandle,
      authorGithubLogin: login,
      isBot,
      labels,
      url:
        typeof issue.html_url === 'string'
          ? issue.html_url
          : githubUrl(isPr ? 'pull' : 'issues', repo, number),
      meta: null,
      createdAt,
      updatedAt,
      closedAt,
    });
    statements.push(threadStmt);
    if (isPr) {
      statements.push(
        buildPrDetailsUpsert(env.DB, {
          threadUri: uri,
          githubOrg: org,
          repoFullName: repo,
          authorLogin: login,
          partial: true,
        }),
      );
      touchPrDetails(t, { threadUri: uri, githubOrg: org, repoFullName: repo, authorLogin: login });
    }
    touchThread(t, {
      uri,
      githubOrg: org,
      repoFullName: repo,
      authorGithubLogin: login,
      createdAt,
      updatedAt,
      closedAt,
    });
    return { uri, isPr, authorLogin: login };
  };

  if (event === 'issues' && !isBotUser(payload.issue?.user)) {
    const issue = payload.issue;
    const repo = repoFullNameFromPayload(payload, org);
    if (!repo || !issue) {
      return c.json({ ok: true, ignored: 'missing_issue', event, delivery });
    }
    const number = Number(issue.number);
    const uri = `gh:${repo}#${number}`;
    if (action === 'deleted') {
      // Capture all old author/commenter buckets before deletion so recomputation cleans them.
      const oldTouched = await collectDeletedThreadTouched(env, uri, org, repo, now, {
        authorGithubLogin:
          typeof issue.user?.login === 'string' ? issue.user.login.toLowerCase() : null,
        createdAt: toMs(issue.created_at, now),
        updatedAt: now,
        closedAt: toMsOrNull(issue.closed_at),
      });
      statements.push(
        env.DB.prepare('DELETE FROM thread_links WHERE from_uri = ? OR to_uri = ?').bind(uri, uri),
      );
      statements.push(env.DB.prepare('DELETE FROM threads WHERE uri = ?').bind(uri));
      statements.push(webhookHeartbeatStatement(env, now));
      await env.DB.batch(statements);
      await recomputeTouched(env.DB, oldTouched, now);
      await eventSink.emit(
        makeEvent(`issues.${action}`, `Issue #${number} deleted in ${repo}`, {
          targetUri: uri,
          payload: { action, number, repository: repo },
        }),
      );
      return c.json({ ok: true, event, delivery, org, uri });
    }
    const { uri: threadUri } = await handleIssueParent(issue, repo, touched);
    appendLinks(
      extractThreadLinks(
        threadUri,
        repo,
        `${String(issue.title ?? '')}\n${String(issue.body ?? '')}`,
        now,
      ),
    );
    emittedEvents.push(
      makeEvent(`issues.${action}`, `Issue #${issue.number} ${action} in ${repo}`, {
        targetUri: threadUri,
        payload: {
          action,
          number: issue.number,
          state: issue.state,
          title: issue.title,
          author: loginOf(issue.user),
          labels: sanitizeLabels(issue.labels),
        },
      }),
    );
  }

  if (event === 'issue_comment' && !isBotUser(payload.comment?.user)) {
    const issue = payload.issue;
    const comment = payload.comment;
    const repo = repoFullNameFromPayload(payload, org);
    if (!repo || !issue || !comment) {
      return c.json({ ok: true, ignored: 'missing_issue_or_comment', event, delivery });
    }
    const commentId = `gh-ic:${comment.id}`;
    const commentCreatedAt = toMs(comment.created_at, now);
    const commentUpdatedAt = toMs(comment.updated_at, commentCreatedAt);
    if (action === 'deleted') {
      statements.push(env.DB.prepare('DELETE FROM thread_comments WHERE id = ?').bind(commentId));
      const number = Number(issue.number);
      const uri = `gh:${repo}#${number}`;
      const oldTouched = createTouched();
      if (typeof comment.user?.login === 'string') {
        touchComment(
          oldTouched,
          {
            threadUri: uri,
            kind: 'comment',
            authorGithubLogin: comment.user.login.toLowerCase(),
            createdAt: commentCreatedAt,
            updatedAt: commentUpdatedAt,
          },
          org,
          repo,
        );
      }
      statements.push(webhookHeartbeatStatement(env, now));
      await env.DB.batch(statements);
      oldTouched.threads.add(uri);
      await recomputeTouched(env.DB, oldTouched, now);
      await eventSink.emit(
        makeEvent(`issue_comment.${action}`, `Comment deleted on #${number} in ${repo}`, {
          targetUri: uri,
          payload: { action, repository: repo, number },
        }),
      );
      return c.json({ ok: true, event, delivery, org, uri });
    }
    const { uri, isPr } = await handleIssueParent(issue, repo, touched, commentUpdatedAt);
    const user = comment.user;
    const login = loginOf(user);
    if (user?.avatar_url) addAvatarHint(touched, org, login, user.avatar_url);
    const body = String(comment.body ?? '');
    const thread = { uri, isPr };
    const commentStmt = await buildCommentUpsert(env.DB, {
      id: commentId,
      threadUri: uri,
      kind: 'comment',
      authorHandle: authorHandleOf(user),
      authorGithubLogin: login,
      isBot: isBotUser(user),
      body,
      url: typeof comment.html_url === 'string' ? comment.html_url : null,
      createdAt: commentCreatedAt,
      updatedAt: commentUpdatedAt,
    });
    statements.push(commentStmt);
    touchComment(
      touched,
      {
        threadUri: uri,
        kind: 'comment',
        authorGithubLogin: login,
        createdAt: commentCreatedAt,
        updatedAt: commentUpdatedAt,
      },
      org,
      repo,
    );
    appendLinks(
      mergeLinks(
        extractThreadLinks(
          uri,
          repo,
          `${String(issue.title ?? '')}\n${String(issue.body ?? '')}`,
          now,
        ),
        extractThreadLinks(uri, repo, body, now),
      ),
    );
    emittedEvents.push(
      makeEvent(
        `issue_comment.${action}`,
        `Comment ${action} on ${isPr ? 'PR' : 'issue'} #${issue.number} in ${repo}`,
        {
          targetUri: thread.uri,
          payload: {
            action,
            number: issue.number,
            thread_uri: thread.uri,
            comment_id: comment.id,
            author: login,
          },
        },
      ),
    );
  }

  // -------------------------------------------------------------------------
  // Pull requests + reviews + review comments
  // -------------------------------------------------------------------------
  const handlePullRequestParent = async (
    pr: JsonObject,
    repo: string,
    t: TouchedState,
    extraUpdatedAt = 0,
    includeDetails = true,
  ): Promise<string> => {
    const number = Number(pr.number);
    const uri = `gh:${repo}#${number}`;
    const user = pr.user;
    const login = loginOf(user);
    if (user?.avatar_url) addAvatarHint(t, org, login, user.avatar_url);
    const authorHandle = authorHandleOf(user);
    const isBot = isBotUser(user);
    const createdAt = toMs(pr.created_at, now);
    const updatedAt = Math.max(toMs(pr.updated_at, now), extraUpdatedAt);
    const closedAt = toMsOrNull(pr.closed_at);
    const merged = pr.merged === true || Boolean(pr.merged_at);
    const mergedAt = toMsOrNull(pr.merged_at);
    const state: string = merged ? 'merged' : pr.state === 'closed' ? 'closed' : 'open';
    const labels = sanitizeLabels(pr.labels);
    const draft = pr.draft === true ? 1 : 0;

    statements.push(
      await buildThreadUpsert(env.DB, {
        uri,
        kind: 'pr',
        githubOrg: org,
        repoFullName: repo,
        externalId: `${repo}#${number}`,
        number,
        title: String(pr.title ?? ''),
        body: String(pr.body ?? ''),
        state,
        authorHandle,
        authorGithubLogin: login,
        isBot,
        labels,
        url: typeof pr.html_url === 'string' ? pr.html_url : githubUrl('pull', repo, number),
        meta: { draft },
        createdAt,
        updatedAt,
        closedAt,
      }),
    );
    if (includeDetails) {
      statements.push(
        buildPrDetailsUpsert(env.DB, {
          threadUri: uri,
          githubOrg: org,
          repoFullName: repo,
          authorLogin: login,
          isDraft: draft,
          merged,
          mergedAt,
          mergedBy: pr.merged_by?.login ? String(pr.merged_by.login).toLowerCase() : null,
          additions: typeof pr.additions === 'number' ? pr.additions : 0,
          deletions: typeof pr.deletions === 'number' ? pr.deletions : 0,
          changedFiles: typeof pr.changed_files === 'number' ? pr.changed_files : 0,
          headRef: typeof pr.head?.ref === 'string' ? pr.head.ref : null,
          baseRef: typeof pr.base?.ref === 'string' ? pr.base.ref : null,
          partial: false,
        }),
      );
      touchPrDetails(t, {
        threadUri: uri,
        githubOrg: org,
        repoFullName: repo,
        authorLogin: login,
        merged,
        mergedAt,
      });
    } else {
      statements.push(
        buildPrDetailsUpsert(env.DB, {
          threadUri: uri,
          githubOrg: org,
          repoFullName: repo,
          authorLogin: login,
          partial: true,
        }),
      );
    }
    touchThread(t, {
      uri,
      githubOrg: org,
      repoFullName: repo,
      authorGithubLogin: login,
      createdAt,
      updatedAt,
      closedAt: mergedAt ?? closedAt,
    });
    return uri;
  };

  if (event === 'pull_request' && !isBotUser(payload.pull_request?.user)) {
    const pr = payload.pull_request;
    const repo = repoFullNameFromPayload(payload, org);
    if (!repo || !pr) return c.json({ ok: true, ignored: 'missing_pull_request', event, delivery });
    const uri = `gh:${repo}#${pr.number}`;
    if (action === 'deleted') {
      const oldTouched = await collectDeletedThreadTouched(env, uri, org, repo, now, {
        authorGithubLogin: typeof pr.user?.login === 'string' ? pr.user.login.toLowerCase() : null,
        createdAt: toMs(pr.created_at, now),
        updatedAt: now,
        closedAt: toMsOrNull(pr.closed_at),
      });
      statements.push(
        env.DB.prepare('DELETE FROM thread_links WHERE from_uri = ? OR to_uri = ?').bind(uri, uri),
      );
      statements.push(env.DB.prepare('DELETE FROM threads WHERE uri = ?').bind(uri));
      statements.push(webhookHeartbeatStatement(env, now));
      await env.DB.batch(statements);
      await recomputeTouched(env.DB, oldTouched, now);
      await eventSink.emit(
        makeEvent(`pull_request.${action}`, `Pull request #${pr.number} deleted in ${repo}`, {
          targetUri: uri,
          payload: { action, number: pr.number, repository: repo },
        }),
      );
      return c.json({ ok: true, event, delivery, org, uri });
    }
    const threadUri = await handlePullRequestParent(pr, repo, touched, 0, true);
    appendLinks(
      extractThreadLinks(
        threadUri,
        repo,
        `${String(pr.title ?? '')}\n${String(pr.body ?? '')}`,
        now,
      ),
    );
    emittedEvents.push(
      makeEvent(`pull_request.${action}`, `PR #${pr.number} ${action} in ${repo}`, {
        targetUri: threadUri,
        payload: {
          action,
          number: pr.number,
          state: pr.state,
          merged: pr.merged === true || Boolean(pr.merged_at),
          draft: pr.draft === true,
          author: loginOf(pr.user),
        },
      }),
    );
  }

  if (event === 'pull_request_review' && !isBotUser(payload.review?.user)) {
    const pr = payload.pull_request;
    const review = payload.review;
    const repo = repoFullNameFromPayload(payload, org);
    if (!repo || !pr || !review) {
      return c.json({ ok: true, ignored: 'missing_pull_request_or_review', event, delivery });
    }
    const commentId = `gh-rev:${review.id}`;
    const createdAt = toMs(review.submitted_at, now);
    const updatedAt = toMs(review.submitted_at, createdAt);
    const uri = `gh:${repo}#${pr.number}`;
    if (action === 'deleted') {
      statements.push(env.DB.prepare('DELETE FROM thread_comments WHERE id = ?').bind(commentId));
      const oldTouched = createTouched();
      if (typeof review.user?.login === 'string') {
        touchComment(
          oldTouched,
          {
            threadUri: uri,
            kind: 'pr_review',
            authorGithubLogin: review.user.login.toLowerCase(),
            createdAt,
            updatedAt,
          },
          org,
          repo,
        );
      }
      statements.push(webhookHeartbeatStatement(env, now));
      await env.DB.batch(statements);
      oldTouched.threads.add(uri);
      await recomputeTouched(env.DB, oldTouched, now);
      await eventSink.emit(
        makeEvent(
          `pull_request_review.${action}`,
          `Review deleted on PR #${pr.number} in ${repo}`,
          {
            targetUri: uri,
            payload: { action, number: pr.number, review_id: review.id },
          },
        ),
      );
      return c.json({ ok: true, event, delivery, org, uri });
    }
    const threadUri = await handlePullRequestParent(pr, repo, touched, updatedAt, false);
    const user = review.user;
    const login = loginOf(user);
    if (user?.avatar_url) addAvatarHint(touched, org, login, user.avatar_url);
    statements.push(
      await buildCommentUpsert(env.DB, {
        id: commentId,
        threadUri,
        kind: 'pr_review',
        authorHandle: authorHandleOf(user),
        authorGithubLogin: login,
        isBot: isBotUser(user),
        body: String(review.body ?? ''),
        reviewState: typeof review.state === 'string' ? review.state.toUpperCase() : null,
        url: typeof review.html_url === 'string' ? review.html_url : null,
        createdAt,
        updatedAt,
      }),
    );
    touchComment(
      touched,
      { threadUri, kind: 'pr_review', authorGithubLogin: login, createdAt, updatedAt },
      org,
      repo,
    );
    appendLinks(extractThreadLinks(threadUri, repo, String(review.body ?? ''), now));
    emittedEvents.push(
      makeEvent(
        `pull_request_review.${action}`,
        `Review ${review.state ?? ''} on PR #${pr.number} in ${repo}`,
        {
          targetUri: threadUri,
          payload: {
            action,
            number: pr.number,
            review_id: review.id,
            state: review.state,
            author: login,
          },
        },
      ),
    );
  }

  if (event === 'pull_request_review_comment' && !isBotUser(payload.comment?.user)) {
    const pr = payload.pull_request;
    const comment = payload.comment;
    const repo = repoFullNameFromPayload(payload, org);
    if (!repo || !pr || !comment) {
      return c.json({ ok: true, ignored: 'missing_review_comment', event, delivery });
    }
    const commentId = `gh-prrc:${comment.id}`;
    const createdAt = toMs(comment.created_at, now);
    const updatedAt = toMs(comment.updated_at, createdAt);
    const uri = `gh:${repo}#${pr.number}`;
    if (action === 'deleted') {
      statements.push(env.DB.prepare('DELETE FROM thread_comments WHERE id = ?').bind(commentId));
      statements.push(webhookHeartbeatStatement(env, now));
      await env.DB.batch(statements);
      const oldTouched = createTouched();
      if (typeof comment.user?.login === 'string') {
        touchComment(
          oldTouched,
          {
            threadUri: uri,
            kind: 'comment',
            authorGithubLogin: comment.user.login.toLowerCase(),
            createdAt,
            updatedAt,
          },
          org,
          repo,
        );
      }
      oldTouched.threads.add(uri);
      await recomputeTouched(env.DB, oldTouched, now);
      await eventSink.emit(
        makeEvent(
          `pull_request_review_comment.${action}`,
          `Review comment deleted on PR #${pr.number} in ${repo}`,
          {
            targetUri: uri,
            payload: { action, number: pr.number },
          },
        ),
      );
      return c.json({ ok: true, event, delivery, org, uri });
    }
    const threadUri = await handlePullRequestParent(pr, repo, touched, updatedAt, false);
    const user = comment.user;
    const login = loginOf(user);
    if (user?.avatar_url) addAvatarHint(touched, org, login, user.avatar_url);
    const body = String(comment.body ?? '');
    statements.push(
      await buildCommentUpsert(env.DB, {
        id: commentId,
        threadUri,
        kind: 'comment',
        authorHandle: authorHandleOf(user),
        authorGithubLogin: login,
        isBot: isBotUser(user),
        body,
        url: typeof comment.html_url === 'string' ? comment.html_url : null,
        createdAt,
        updatedAt,
      }),
    );
    touchComment(
      touched,
      { threadUri, kind: 'comment', authorGithubLogin: login, createdAt, updatedAt },
      org,
      repo,
    );
    appendLinks(extractThreadLinks(threadUri, repo, body, now));
    emittedEvents.push(
      makeEvent(
        `pull_request_review_comment.${action}`,
        `Review comment ${action} on PR #${pr.number} in ${repo}`,
        {
          targetUri: threadUri,
          payload: { action, number: pr.number, comment_id: comment.id, author: login },
        },
      ),
    );
  }

  // -------------------------------------------------------------------------
  // Discussions + discussion comments
  // -------------------------------------------------------------------------
  const handleDiscussionParent = async (
    discussion: JsonObject,
    repo: string,
    t: TouchedState,
    extraUpdatedAt = 0,
  ): Promise<string> => {
    const number = Number(discussion.number);
    const uri = `disc:${repo}#${number}`;
    const user = discussion.user;
    const login = loginOf(user);
    if (user?.avatar_url) addAvatarHint(t, org, login, user.avatar_url);
    const createdAt = toMs(discussion.created_at, now);
    const updatedAt = Math.max(toMs(discussion.updated_at, now), extraUpdatedAt);
    const closedAt = toMsOrNull(discussion.closed_at);
    const state = discussion.state === 'closed' ? 'closed' : 'open';
    const labels = sanitizeLabels(discussion.labels);
    statements.push(
      await buildThreadUpsert(env.DB, {
        uri,
        kind: 'discussion',
        githubOrg: org,
        repoFullName: repo,
        channelId: typeof discussion.category?.slug === 'string' ? discussion.category.slug : null,
        externalId: `${repo}#${number}`,
        number,
        title: String(discussion.title ?? ''),
        body: String(discussion.body ?? ''),
        state,
        authorHandle: authorHandleOf(user),
        authorGithubLogin: login,
        isBot: isBotUser(user),
        labels,
        url:
          typeof discussion.html_url === 'string'
            ? discussion.html_url
            : githubUrl('discussions', repo, number),
        meta: {
          category: discussion.category?.slug ?? null,
          answer_chosen_at: discussion.answer_chosen_at ?? null,
        },
        createdAt,
        updatedAt,
        closedAt,
      }),
    );
    touchThread(t, {
      uri,
      githubOrg: org,
      repoFullName: repo,
      authorGithubLogin: login,
      createdAt,
      updatedAt,
      closedAt,
    });
    return uri;
  };

  if (event === 'discussion' && !isBotUser(payload.discussion?.user)) {
    const discussion = payload.discussion;
    const repo = repoFullNameFromPayload(payload, org);
    if (!repo || !discussion)
      return c.json({ ok: true, ignored: 'missing_discussion', event, delivery });
    const number = Number(discussion.number);
    const uri = `disc:${repo}#${number}`;
    if (action === 'deleted') {
      const oldTouched = await collectDeletedThreadTouched(env, uri, org, repo, now, {
        authorGithubLogin:
          typeof discussion.user?.login === 'string' ? discussion.user.login.toLowerCase() : null,
        createdAt: toMs(discussion.created_at, now),
        updatedAt: now,
        closedAt: toMsOrNull(discussion.closed_at),
      });
      statements.push(
        env.DB.prepare('DELETE FROM thread_links WHERE from_uri = ? OR to_uri = ?').bind(uri, uri),
      );
      statements.push(env.DB.prepare('DELETE FROM threads WHERE uri = ?').bind(uri));
      statements.push(webhookHeartbeatStatement(env, now));
      await env.DB.batch(statements);
      await recomputeTouched(env.DB, oldTouched, now);
      await eventSink.emit(
        makeEvent(`discussion.${action}`, `Discussion #${number} deleted in ${repo}`, {
          targetUri: uri,
          payload: { action, number, repository: repo },
        }),
      );
      return c.json({ ok: true, event, delivery, org, uri });
    }
    const threadUri = await handleDiscussionParent(discussion, repo, touched, 0);
    if (
      (action === 'answered' || action === 'unanswered') &&
      payload.answer &&
      payload.answer.id &&
      !isBotUser(payload.answer?.user)
    ) {
      const answer = payload.answer as JsonObject;
      const answerId = `gh-dc:${answer.id}`;
      const answerUser = answer.user;
      const answerLogin = loginOf(answerUser);
      if (answerUser?.avatar_url) addAvatarHint(touched, org, answerLogin, answerUser.avatar_url);
      const answerCreatedAt = toMs(answer.created_at, now);
      const answerUpdatedAt = toMs(answer.updated_at, answerCreatedAt);
      const isAnswer = action === 'answered' ? 1 : 0;
      statements.push(
        await buildCommentUpsert(env.DB, {
          id: answerId,
          threadUri,
          kind: 'discussion_comment',
          authorHandle: authorHandleOf(answerUser),
          authorGithubLogin: answerLogin,
          isBot: isBotUser(answerUser),
          body: String(answer.body ?? ''),
          isAnswer,
          url: typeof answer.html_url === 'string' ? answer.html_url : null,
          createdAt: answerCreatedAt,
          updatedAt: answerUpdatedAt,
        }),
      );
      touchComment(
        touched,
        {
          threadUri,
          kind: 'discussion_comment',
          authorGithubLogin: answerLogin,
          createdAt: answerCreatedAt,
          updatedAt: answerUpdatedAt,
        },
        org,
        repo,
      );
    }
    appendLinks(
      extractThreadLinks(
        threadUri,
        repo,
        `${String(discussion.title ?? '')}\n${String(discussion.body ?? '')}`,
        now,
      ),
    );
    emittedEvents.push(
      makeEvent(`discussion.${action}`, `Discussion #${discussion.number} ${action} in ${repo}`, {
        targetUri: threadUri,
        payload: {
          action,
          number: discussion.number,
          state: discussion.state,
          title: discussion.title,
          author: loginOf(discussion.user),
        },
      }),
    );
  }

  if (event === 'discussion_comment' && !isBotUser(payload.comment?.user)) {
    const discussion = payload.discussion;
    const comment = payload.comment;
    const repo = repoFullNameFromPayload(payload, org);
    if (!repo || !discussion || !comment) {
      return c.json({ ok: true, ignored: 'missing_discussion_comment', event, delivery });
    }
    const commentId = `gh-dc:${comment.id}`;
    const createdAt = toMs(comment.created_at, now);
    const updatedAt = toMs(comment.updated_at, createdAt);
    const discussionNumber = Number(discussion.number);
    const uri = `disc:${repo}#${discussionNumber}`;
    if (action === 'deleted') {
      statements.push(env.DB.prepare('DELETE FROM thread_comments WHERE id = ?').bind(commentId));
      const oldTouched = createTouched();
      if (typeof comment.user?.login === 'string') {
        touchComment(
          oldTouched,
          {
            threadUri: uri,
            kind: 'discussion_comment',
            authorGithubLogin: comment.user.login.toLowerCase(),
            createdAt,
            updatedAt,
          },
          org,
          repo,
        );
      }
      statements.push(webhookHeartbeatStatement(env, now));
      await env.DB.batch(statements);
      oldTouched.threads.add(uri);
      await recomputeTouched(env.DB, oldTouched, now);
      await eventSink.emit(
        makeEvent(
          `discussion_comment.${action}`,
          `Discussion comment deleted on #${discussionNumber} in ${repo}`,
          {
            targetUri: uri,
            payload: { action, number: discussionNumber },
          },
        ),
      );
      return c.json({ ok: true, event, delivery, org, uri });
    }
    const threadUri = await handleDiscussionParent(discussion, repo, touched, updatedAt);
    const user = comment.user;
    const login = loginOf(user);
    if (user?.avatar_url) addAvatarHint(touched, org, login, user.avatar_url);
    const body = String(comment.body ?? '');
    const isAnswer = comment.is_answer === true ? 1 : 0;
    statements.push(
      await buildCommentUpsert(env.DB, {
        id: commentId,
        threadUri,
        kind: 'discussion_comment',
        authorHandle: authorHandleOf(user),
        authorGithubLogin: login,
        isBot: isBotUser(user),
        body,
        isAnswer,
        url: typeof comment.html_url === 'string' ? comment.html_url : null,
        createdAt,
        updatedAt,
      }),
    );
    statements.push(
      env.DB.prepare(
        `UPDATE threads
         SET meta_json = json_set(COALESCE(meta_json, '{}'), '$.answer_chosen_at', ?)
         WHERE uri = ? AND ? = 1`,
      ).bind(comment.created_at ?? null, threadUri, isAnswer),
    );
    touchComment(
      touched,
      { threadUri, kind: 'discussion_comment', authorGithubLogin: login, createdAt, updatedAt },
      org,
      repo,
    );
    appendLinks(extractThreadLinks(threadUri, repo, body, now));
    emittedEvents.push(
      makeEvent(
        `discussion_comment.${action}`,
        `Discussion comment ${action} on #${discussionNumber} in ${repo}`,
        {
          targetUri: threadUri,
          payload: {
            action,
            number: discussionNumber,
            comment_id: comment.id,
            is_answer: isAnswer === 1,
            author: login,
          },
        },
      ),
    );
  }

  // -------------------------------------------------------------------------
  // Releases
  // -------------------------------------------------------------------------
  if (event === 'release') {
    const release = payload.release;
    const repo = repoFullNameFromPayload(payload, org);
    if (!repo || !release) return c.json({ ok: true, ignored: 'missing_release', event, delivery });
    const tagName = String(release.tag_name ?? '');
    const releaseId = `gh-rel:${repo}:${tagName}`;
    if (action === 'deleted') {
      statements.push(env.DB.prepare('DELETE FROM releases WHERE id = ?').bind(releaseId));
    } else {
      statements.push(
        env.DB.prepare(
          `INSERT INTO releases
             (id, github_org, repo_full_name, tag_name, name, body, author_login, is_prerelease, url, published_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET
             name = excluded.name,
             body = excluded.body,
             author_login = excluded.author_login,
             is_prerelease = excluded.is_prerelease,
             url = excluded.url,
             published_at = excluded.published_at`,
        ).bind(
          releaseId,
          org,
          repo,
          tagName,
          release.name ?? null,
          release.body ?? null,
          release.author?.login ? String(release.author.login).toLowerCase() : null,
          release.prerelease ? 1 : 0,
          typeof release.html_url === 'string'
            ? release.html_url
            : `https://github.com/${repo}/releases/tag/${tagName}`,
          toMs(release.published_at ?? release.created_at, now),
        ),
      );
    }
    emittedEvents.push(
      makeEvent(`release.${action}`, `Release ${tagName} ${action} in ${repo}`, {
        targetUri: releaseId,
        payload: {
          action,
          tag_name: tagName,
          name: release.name,
          prerelease: release.prerelease === true,
        },
      }),
    );
  }

  // -------------------------------------------------------------------------
  // Governance-only org events: repository / label / team / membership / organization
  // -------------------------------------------------------------------------
  if (['repository', 'label', 'team', 'membership', 'organization'].includes(event)) {
    const repo = repoFullNameFromPayload(payload, org);
    const summary = summarizeGovernanceEvent(event, action, payload, repo);
    emittedEvents.push(
      makeEvent(`${event}.${action}`, summary, {
        targetUri: governanceTargetUri(event, payload, repo),
        payload: compactGovernancePayload(event, payload),
      }),
    );
  }

  // Persist all facts atomically (parent thread statements always precede child comment statements).
  const statementCount = statements.length;
  statements.push(webhookHeartbeatStatement(env, now));
  await env.DB.batch(statements);
  if (touched.threads.size > 0 || touched.contributors.size > 0 || touched.rollups.size > 0) {
    await recomputeTouched(env.DB, touched, now);
  }
  if (emittedEvents.length > 0) {
    await eventSink.emit(emittedEvents);
  }

  let configSynced: boolean | undefined;
  if (event === 'installation' && (action === 'created' || action === 'unsuspend')) {
    const hasAppCreds =
      Boolean(await getSystemValue(env, 'github_app_id')) &&
      Boolean(await getSystemValue(env, 'github_app_private_key'));
    if (env.OSDI_GET_GITHUB_TOKEN || env.OSDI_FETCH || hasAppCreds) {
      try {
        const result = await syncLatestOrgConfigFromGithub(env, org, {
          fetchImpl: env.OSDI_FETCH ?? defaultFetch,
          now,
          actor: 'github-installation',
        });
        configSynced = result.ok;
      } catch {
        configSynced = false;
      }
    }
  }

  return c.json({
    ok: true,
    event,
    delivery,
    org,
    ignored: false,
    statements: statementCount,
    ...(configSynced !== undefined ? { config_synced: configSynced } : {}),
  });
}
