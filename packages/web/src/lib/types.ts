export interface MetaOrg {
  github_org: string;
  commit_sha: string | null;
  pushed_at: number | null;
}

export interface MetaResponse {
  site_name: string;
  public_url: string;
  events_mode: string;
  orgs: MetaOrg[];
  generated_at: number;
}

export interface OrgMember {
  key: string;
  name?: string | null;
  github_login?: string | null;
  identities?: Record<string, unknown>;
  org_role?: string;
  bio?: string | null;
}

export interface OrgGroup {
  key: string;
  kind?: string;
  description?: string;
  leads?: string[];
  members?: string[];
  github_team?: {
    slug?: string;
    privacy?: string;
    parent_team?: string | null;
  } | null;
}

export interface OrgRepoLabel {
  name: string;
  color?: string;
  description?: string;
}

export interface OrgRepo {
  name: string;
  full_name?: string;
  description?: string | null;
  homepage?: string | null;
  topics?: string[];
  archived?: boolean;
  owner_groups?: string[];
  settings?: Record<string, boolean | undefined>;
  labels?: OrgRepoLabel[];
  team_permissions?: Record<string, string>;
}

export interface OrgSource {
  provider: string;
  name: string;
  space_id: string;
  channel_id: string;
  kind: string;
  group_key?: string | null;
}

export interface OrgOrganization {
  display_name?: string;
  description?: string;
  website?: string;
  discussion_repo?: string;
  manage_org_members?: boolean;
  prune_unmanaged_labels?: boolean;
}

export interface OrgSnapshot {
  github_org: string;
  commit_sha: string;
  pushed_at: number;
  organization: OrgOrganization;
  sources: OrgSource[];
  members: OrgMember[];
  groups: OrgGroup[];
  repos: OrgRepo[];
  labels: OrgRepoLabel[];
}

export type ThreadKind = 'issue' | 'pr' | 'discussion' | 'discord_post' | string;

export interface Thread {
  uri: string;
  kind: ThreadKind;
  github_org: string;
  repo_full_name: string | null;
  channel_id: string | null;
  external_id: string;
  number: number | null;
  title: string;
  body: string;
  state: string;
  author_handle: string;
  author_github_login: string | null;
  is_bot: boolean;
  labels: string[];
  comment_count: number;
  url: string;
  meta: Record<string, unknown> | null;
  created_at: number;
  updated_at: number;
  closed_at: number | null;
}

export interface ThreadQuery {
  q?: string;
  org?: string;
  repo?: string;
  kind?: string;
  source?: string;
  state?: string;
  label?: string;
  author?: string;
  since?: string;
  limit?: number;
  offset?: number;
}

export interface ThreadListResponse {
  threads: Thread[];
  total: number;
  query: {
    q: string | null;
    org: string | null;
    repo: string | null;
    kind: string[] | null;
    state: string | null;
    label: string | null;
    author: string | null;
    since: number | null;
  };
  limit: number;
  offset: number;
}

export interface ThreadComment {
  id: string;
  thread_uri: string;
  kind: string;
  author_handle: string;
  author_github_login: string | null;
  is_bot: boolean;
  body: string;
  review_state: string | null;
  is_answer: boolean;
  url: string | null;
  created_at: number;
  updated_at: number;
}

export interface ThreadLink {
  from_uri: string;
  to_uri: string;
  relation: string;
  detected_at: number;
}

export interface ContextResponse {
  thread: Thread;
  comments: ThreadComment[];
  links: {
    outbound: ThreadLink[];
    inbound: ThreadLink[];
  };
  responsible_groups: OrgGroup[];
}

export interface TriageResponse {
  generated_at: number;
  unanswered_community: Thread[];
  unlabeled_issues: Thread[];
  pending_reviews: Thread[];
}

export interface EventItem {
  id: string;
  source: string;
  github_org: string;
  event_type: string;
  repo_full_name: string | null;
  actor: string | null;
  target_uri: string | null;
  summary: string;
  payload: unknown;
  occurred_at: number;
}

export interface EventsResponse {
  enabled: boolean;
  mode?: string;
  events: EventItem[];
  total?: number;
  limit?: number;
  offset?: number;
}

export interface PulseTotals {
  prs_opened: number;
  prs_merged: number;
  pr_reviews: number;
  issues_opened: number;
  issues_closed: number;
  discussions: number;
  community_posts: number;
}

export interface PulseSeriesPoint extends PulseTotals {
  day: string;
}

export interface ReleaseItem {
  id: string;
  github_org: string;
  repo_full_name: string;
  tag_name: string;
  name: string | null;
  body: string | null;
  author_login: string | null;
  is_prerelease: boolean;
  url: string;
  published_at: number;
}

export interface PulseResponse {
  generated_at: number;
  org: string | null;
  totals: PulseTotals;
  series: PulseSeriesPoint[];
  active_contributors: {
    days_30: number;
    days_90: number;
  };
  merge_rate: number;
  ttfr_median_ms: number | null;
  releases: ReleaseItem[];
}

export interface ContributorSummary {
  github_login: string;
  is_bot: boolean;
  avatar_url: string | null;
  prs_opened: number;
  prs_merged: number;
  prs_reviewed: number;
  issues_opened: number;
  issues_replied?: number;
  discussions_opened: number;
  discord_posts_opened?: number;
  discussions_answered: number;
  community_replied?: number;
  total_additions: number;
  total_deletions: number;
  first_seen_at: number;
  last_active_at: number;
  orgs: string[];
}

export interface ContributorsResponse {
  contributors: ContributorSummary[];
  total: number;
  limit: number;
  offset: number;
  org: string | null;
  include_bots: boolean;
}

export interface ContributorTotals {
  prs_opened: number;
  prs_merged: number;
  prs_reviewed: number;
  issues_opened: number;
  issues_replied?: number;
  discussions_opened: number;
  discord_posts_opened?: number;
  discussions_answered: number;
  community_replied?: number;
  total_additions: number;
  total_deletions: number;
}

export interface ContributorOrg {
  github_login: string;
  github_org: string;
  is_bot: boolean;
  avatar_url: string | null;
  prs_opened: number;
  prs_merged: number;
  prs_reviewed: number;
  issues_opened: number;
  issues_replied?: number;
  discussions_opened: number;
  discord_posts_opened?: number;
  discussions_answered: number;
  community_replied?: number;
  total_additions: number;
  total_deletions: number;
  first_seen_at: number;
  last_active_at: number;
  updated_at: number;
  role: string | null;
}

/** Alias matching the server's per-organization contributor stats type name. */
export type ContributorOrgStats = ContributorOrg;

export interface ContributorRole {
  github_org: string;
  key: string;
  name: string | null;
  org_role: string;
  bio: string | null;
  identities: Record<string, unknown>;
}

export interface MergedPrFact {
  thread_uri: string;
  github_org: string;
  repo_full_name: string;
  title: string;
  url: string;
  merged_at: number | null;
  additions: number;
  deletions: number;
  changed_files: number;
  review_count: number;
  first_response_ms: number | null;
}

export interface ContributorDetail {
  login: string;
  found?: boolean;
  avatar_url: string | null;
  is_bot: boolean;
  first_seen_at: number;
  last_active_at: number;
  totals: ContributorTotals;
  orgs: ContributorOrg[];
  roles: ContributorRole[];
  recent: {
    threads: Thread[];
    comments: ThreadComment[];
    merged_prs: MergedPrFact[];
  };
}

export interface ProofThreadFact {
  uri: string;
  kind: string;
  title: string;
  url: string;
  created_at: number;
}

export interface ProofCommentFact {
  id: string;
  thread_uri: string;
  kind: string;
  url: string | null;
  created_at: number;
}

export type ContributorProofStats = ContributorTotals & {
  first_seen_at: number;
  last_active_at: number;
};

export interface ProofDocument {
  version: number;
  type: string;
  subject: {
    github_login: string;
    avatar_url: string | null;
  };
  site: {
    name: string;
    public_url: string;
  };
  generated_at: number;
  stats: ContributorProofStats;
  orgs: ContributorOrg[];
  roles: ContributorRole[];
  recent: {
    threads: ProofThreadFact[];
    comments: ProofCommentFact[];
    merged_prs: MergedPrFact[];
  };
  verification: {
    algorithm: string;
    curve: string;
    encoding: string;
    canonicalization: string;
    public_key_url: string;
  };
  signature: string;
}

/** Signed contributor proof document (`/c/:login/proof.json`). */
export type ContributorProof = ProofDocument;

export interface SyncTask {
  task_key: string;
  priority: number;
  github_org: string;
  cursor: string | null;
  etag: string | null;
  status: string;
  lease_until: number;
  next_run_at: number;
  last_run_at: number | null;
  error_count: number;
  last_error: string | null;
}

export interface HealthResponse {
  ok: boolean;
  generated_at: number;
  site_name: string;
  events_mode: string;
  d1: string;
  webhook_last_received_at: number | null;
  org_configs: Array<{
    github_org: string;
    commit_sha: string;
    pushed_at: number;
  }>;
  sync_tasks: SyncTask[];
  errors: SyncTask[];
}
