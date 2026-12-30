import { type CommentRow, serializeComment, serializeThread, type ThreadRow } from './serialize';
import { parseJson } from './util';

export interface ContributorOrgStats {
  github_login: string;
  github_org: string;
  is_bot: boolean;
  avatar_url: string | null;
  prs_opened: number;
  prs_merged: number;
  prs_reviewed: number;
  issues_opened: number;
  discussions_opened: number;
  discussions_answered: number;
  issues_replied: number;
  discord_posts_opened: number;
  community_replied: number;
  total_additions: number;
  total_deletions: number;
  first_seen_at: number;
  last_active_at: number;
  updated_at: number;
}

export interface ContributorRole {
  github_org: string;
  key: string;
  name: string | null;
  org_role: string;
  bio: string | null;
  identities: Record<string, unknown>;
}

interface StatsRow {
  github_login: string;
  github_org: string;
  is_bot: number;
  avatar_url: string | null;
  prs_opened: number;
  prs_merged: number;
  prs_reviewed: number;
  issues_opened: number;
  discussions_opened: number;
  discussions_answered: number;
  issues_replied: number;
  discord_posts_opened: number;
  community_replied: number;
  total_additions: number;
  total_deletions: number;
  first_seen_at: number;
  last_active_at: number;
  updated_at: number;
}

function aggregateStatsRows(rows: StatsRow[]) {
  const totals = {
    prs_opened: 0,
    prs_merged: 0,
    prs_reviewed: 0,
    issues_opened: 0,
    discussions_opened: 0,
    discussions_answered: 0,
    issues_replied: 0,
    discord_posts_opened: 0,
    community_replied: 0,
    total_additions: 0,
    total_deletions: 0,
  };
  let firstSeen: number | null = null;
  let lastActive: number | null = null;
  let isBot = false;
  let avatarUrl: string | null = null;
  for (const row of rows) {
    totals.prs_opened += Number(row.prs_opened ?? 0);
    totals.prs_merged += Number(row.prs_merged ?? 0);
    totals.prs_reviewed += Number(row.prs_reviewed ?? 0);
    totals.issues_opened += Number(row.issues_opened ?? 0);
    totals.discussions_opened += Number(row.discussions_opened ?? 0);
    totals.discussions_answered += Number(row.discussions_answered ?? 0);
    totals.issues_replied += Number(row.issues_replied ?? 0);
    totals.discord_posts_opened += Number(row.discord_posts_opened ?? 0);
    totals.community_replied += Number(row.community_replied ?? 0);
    totals.total_additions += Number(row.total_additions ?? 0);
    totals.total_deletions += Number(row.total_deletions ?? 0);
    if (row.is_bot === 1) isBot = true;
    if (!avatarUrl && row.avatar_url) avatarUrl = row.avatar_url;
    firstSeen =
      firstSeen === null
        ? Number(row.first_seen_at)
        : Math.min(firstSeen, Number(row.first_seen_at));
    lastActive =
      lastActive === null
        ? Number(row.last_active_at)
        : Math.max(lastActive, Number(row.last_active_at));
  }
  return {
    totals,
    is_bot: isBot,
    avatar_url: avatarUrl,
    first_seen_at: firstSeen ?? 0,
    last_active_at: lastActive ?? 0,
  };
}

export async function fetchContributorProfile(
  db: D1Database,
  rawLogin: string,
  orgFilter?: string,
) {
  const login = rawLogin.toLowerCase();
  const org = orgFilter?.trim().toLowerCase() || undefined;
  const rowResult = org
    ? await db
        .prepare(
          'SELECT * FROM contributor_stats WHERE github_login = ? AND github_org = ? ORDER BY github_org ASC',
        )
        .bind(login, org)
        .all<StatsRow>()
    : await db
        .prepare('SELECT * FROM contributor_stats WHERE github_login = ? ORDER BY github_org ASC')
        .bind(login)
        .all<StatsRow>();
  const rows = rowResult.results ?? [];

  const orgConfigRows = org
    ? await db
        .prepare('SELECT github_org, members_json FROM org_configs WHERE github_org = ?')
        .bind(org)
        .all<{
          github_org: string;
          members_json: string;
        }>()
    : await db.prepare('SELECT github_org, members_json FROM org_configs').all<{
        github_org: string;
        members_json: string;
      }>();
  const roles: ContributorRole[] = [];
  for (const configRow of orgConfigRows.results ?? []) {
    const members = parseJson<
      Array<{
        key?: string;
        name?: string | null;
        github_login?: string | null;
        org_role?: string;
        bio?: string | null;
        identities?: Record<string, unknown>;
      }>
    >(configRow.members_json, []);
    if (!Array.isArray(members)) continue;
    for (const member of members) {
      if ((member.github_login ?? '').toLowerCase() !== login) continue;
      roles.push({
        github_org: configRow.github_org.toLowerCase(),
        key: member.key ?? login,
        name: member.name ?? null,
        org_role: member.org_role ?? 'member',
        bio: member.bio ?? null,
        identities: member.identities ?? {},
      });
    }
  }

  const recentThreadRows = org
    ? await db
        .prepare(
          'SELECT * FROM threads WHERE author_github_login = ? AND github_org = ? ORDER BY updated_at DESC LIMIT 20',
        )
        .bind(login, org)
        .all<ThreadRow>()
    : await db
        .prepare(
          'SELECT * FROM threads WHERE author_github_login = ? ORDER BY updated_at DESC LIMIT 20',
        )
        .bind(login)
        .all<ThreadRow>();
  const recentThreads = (recentThreadRows.results ?? []).map(serializeThread);

  const recentCommentRows = org
    ? await db
        .prepare(
          `SELECT c.* FROM thread_comments c JOIN threads t ON t.uri = c.thread_uri
           WHERE c.author_github_login = ? AND t.github_org = ?
           ORDER BY c.created_at DESC LIMIT 20`,
        )
        .bind(login, org)
        .all<CommentRow>()
    : await db
        .prepare(
          'SELECT * FROM thread_comments WHERE author_github_login = ? ORDER BY created_at DESC LIMIT 20',
        )
        .bind(login)
        .all<CommentRow>();
  const recentComments = (recentCommentRows.results ?? []).map(serializeComment);

  const mergedPrRows = org
    ? await db
        .prepare(
          `SELECT pd.*, t.title, t.url
           FROM pr_details pd JOIN threads t ON t.uri = pd.thread_uri
           WHERE pd.author_login = ? AND pd.github_org = ? AND pd.merged = 1
           ORDER BY pd.merged_at DESC LIMIT 20`,
        )
        .bind(login, org)
        .all<{
          thread_uri: string;
          github_org: string;
          repo_full_name: string;
          author_login: string;
          merged_at: number | null;
          additions: number;
          deletions: number;
          changed_files: number;
          review_count: number;
          first_response_ms: number | null;
          title: string;
          url: string;
        }>()
    : await db
        .prepare(
          `SELECT pd.*, t.title, t.url
           FROM pr_details pd JOIN threads t ON t.uri = pd.thread_uri
           WHERE pd.author_login = ? AND pd.merged = 1
           ORDER BY pd.merged_at DESC LIMIT 20`,
        )
        .bind(login)
        .all<{
          thread_uri: string;
          github_org: string;
          repo_full_name: string;
          author_login: string;
          merged_at: number | null;
          additions: number;
          deletions: number;
          changed_files: number;
          review_count: number;
          first_response_ms: number | null;
          title: string;
          url: string;
        }>();

  const aggregate = aggregateStatsRows(rows);
  const orgs: ContributorOrgStats[] = rows.map((row) => ({
    github_login: row.github_login.toLowerCase(),
    github_org: row.github_org.toLowerCase(),
    is_bot: row.is_bot === 1,
    avatar_url: row.avatar_url,
    prs_opened: Number(row.prs_opened),
    prs_merged: Number(row.prs_merged),
    prs_reviewed: Number(row.prs_reviewed),
    issues_opened: Number(row.issues_opened),
    discussions_opened: Number(row.discussions_opened ?? 0),
    discussions_answered: Number(row.discussions_answered ?? 0),
    issues_replied: Number(row.issues_replied ?? 0),
    discord_posts_opened: Number(row.discord_posts_opened ?? 0),
    community_replied: Number(row.community_replied ?? 0),
    total_additions: Number(row.total_additions),
    total_deletions: Number(row.total_deletions),
    first_seen_at: Number(row.first_seen_at),
    last_active_at: Number(row.last_active_at),
    updated_at: Number(row.updated_at),
  }));
  const roleByOrg = new Map(roles.map((role) => [role.github_org, role]));
  const enrichedOrgs = orgs.map((org) => ({
    ...org,
    role: roleByOrg.get(org.github_org)?.org_role ?? null,
  }));

  const found =
    rows.length > 0 ||
    roles.length > 0 ||
    recentThreads.length > 0 ||
    recentComments.length > 0 ||
    (mergedPrRows.results ?? []).length > 0;

  return {
    login,
    found,
    avatar_url: aggregate.avatar_url,
    is_bot: aggregate.is_bot,
    first_seen_at: aggregate.first_seen_at,
    last_active_at: aggregate.last_active_at,
    totals: aggregate.totals,
    orgs: enrichedOrgs,
    roles,
    recent: {
      threads: recentThreads,
      comments: recentComments,
      merged_prs: (mergedPrRows.results ?? []).map((row) => ({
        thread_uri: row.thread_uri,
        github_org: row.github_org,
        repo_full_name: row.repo_full_name,
        title: row.title,
        url: row.url,
        merged_at: row.merged_at,
        additions: Number(row.additions),
        deletions: Number(row.deletions),
        changed_files: Number(row.changed_files),
        review_count: Number(row.review_count),
        first_response_ms: row.first_response_ms,
      })),
    },
  };
}

export type ContributorProfile = Awaited<ReturnType<typeof fetchContributorProfile>>;
