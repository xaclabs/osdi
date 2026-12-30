import { z } from '@hono/zod-openapi';

export const ErrorSchema = z
  .object({
    ok: z.boolean().describe('Always false for error responses').optional(),
    error: z.string().describe('Machine-readable error code'),
    issues: z
      .array(
        z.object({
          path: z.string().describe('Request field path that failed validation'),
          message: z.string().describe('Human-readable validation failure message'),
        }),
      )
      .describe('Validation issues for 400 responses')
      .optional(),
  })
  .openapi('ErrorResponse');

export const ThreadSchema = z
  .object({
    uri: z
      .string()
      .describe('Canonical OSDI thread URI, for example gh:org/repo#123 or discord:1000'),
    kind: z.string().describe('Thread kind: issue, pr, discussion, or discord_post'),
    github_org: z.string().describe('GitHub organization slug that owns the thread'),
    repo_full_name: z
      .string()
      .describe('Repository full name (org/repo), or null for non-repo threads')
      .nullable(),
    channel_id: z
      .string()
      .describe('Source channel identifier for chat threads, if applicable')
      .nullable(),
    external_id: z.string().describe('Identifier of the thread in its source system'),
    number: z.number().int().describe('Issue or pull request number, if applicable').nullable(),
    title: z.string().describe('Thread title'),
    body: z.string().describe('Thread body text'),
    state: z.string().describe('Thread state such as open, closed, or merged'),
    author_handle: z.string().describe('Display handle of the thread author'),
    author_github_login: z.string().describe('GitHub login of the author, if linked').nullable(),
    is_bot: z.boolean().describe('Whether the author is a bot account'),
    labels: z.array(z.string()).describe('GitHub label names applied to the thread'),
    comment_count: z.number().int().describe('Number of comments on the thread'),
    url: z.string().describe('Canonical web URL for the thread'),
    meta: z.record(z.string(), z.unknown()).describe('Source-specific metadata, if any').nullable(),
    created_at: z.number().int().describe('Creation timestamp in epoch milliseconds'),
    updated_at: z.number().int().describe('Last update timestamp in epoch milliseconds'),
    closed_at: z
      .number()
      .int()
      .describe('Closed timestamp in epoch milliseconds, if closed')
      .nullable(),
  })
  .openapi('Thread');

export const ThreadCommentSchema = z
  .object({
    id: z.string().describe('Unique comment identifier'),
    thread_uri: z.string().describe('Canonical URI of the parent thread'),
    kind: z.string().describe('Comment kind such as comment, review, or discord_reply'),
    author_handle: z.string().describe('Display handle of the comment author'),
    author_github_login: z
      .string()
      .describe('GitHub login of the comment author, if linked')
      .nullable(),
    is_bot: z.boolean().describe('Whether the comment author is a bot account'),
    body: z.string().describe('Comment body text'),
    review_state: z.string().describe('Pull request review state, if applicable').nullable(),
    is_answer: z.boolean().describe('Whether the comment is marked as an accepted answer'),
    url: z.string().describe('Canonical web URL for the comment, if available').nullable(),
    created_at: z.number().int().describe('Creation timestamp in epoch milliseconds'),
    updated_at: z.number().int().describe('Last update timestamp in epoch milliseconds'),
  })
  .openapi('ThreadComment');

export const ThreadLinkSchema = z
  .object({
    from_uri: z.string().describe('Canonical URI of the source thread'),
    to_uri: z.string().describe('Canonical URI of the target thread'),
    relation: z.string().describe('Relationship type such as mentions or references'),
    detected_at: z.number().int().describe('When the link was detected, in epoch milliseconds'),
  })
  .openapi('ThreadLink');

export const OrgLabelSchema = z
  .object({
    name: z.string().describe('Label name'),
    color: z.string().describe('Hex color code without the leading hash').optional(),
    description: z.string().describe('Label description').optional(),
  })
  .openapi('OrgLabel');

export const OrgMemberSchema = z
  .object({
    key: z.string().describe('Stable member key from the org manifest'),
    name: z.string().describe('Display name of the member').nullable().optional(),
    github_login: z.string().describe('GitHub login of the member').nullable().optional(),
    identities: z
      .record(z.string(), z.unknown())
      .describe('Linked identities across providers')
      .optional(),
    org_role: z.string().describe('Role within the GitHub organization').optional(),
    bio: z.string().describe('Short member biography').nullable().optional(),
  })
  .passthrough()
  .openapi('OrgMember');

export const OrgGroupSchema = z
  .object({
    key: z.string().describe('Stable group key from the org manifest'),
    kind: z.string().describe('Group kind such as sig, team, or working-group').optional(),
    description: z.string().describe('Group description').optional(),
    leads: z.array(z.string()).describe('Member keys of group leads').optional(),
    members: z.array(z.string()).describe('Member keys belonging to the group').optional(),
    github_team: z.unknown().describe('Linked GitHub team configuration, if any').optional(),
  })
  .passthrough()
  .openapi('OrgGroup');

export const OrgSourceSchema = z
  .object({
    provider: z.string().describe('Source provider name such as github or discord'),
    name: z.string().describe('Human-readable source name').optional(),
    space_id: z.string().describe('Provider space or server identifier').optional(),
    channel_id: z.string().describe('Provider channel identifier').optional(),
    kind: z.string().describe('Source kind such as forum or text channel').optional(),
    group_key: z.string().describe('Owning group key for this source').nullable().optional(),
  })
  .passthrough()
  .openapi('OrgSource');

export const OrgRepoSchema = z
  .object({
    name: z.string().describe('Repository short name').optional(),
    full_name: z.string().describe('Repository full name (org/repo)').optional(),
    description: z.string().describe('Repository description').nullable().optional(),
    homepage: z.string().describe('Repository homepage URL').nullable().optional(),
    topics: z.array(z.string()).describe('Repository topic tags').optional(),
    archived: z.boolean().describe('Whether the repository is archived').optional(),
    owner_groups: z
      .array(z.string())
      .describe('Group keys responsible for the repository')
      .optional(),
    settings: z.unknown().describe('Repository governance settings').optional(),
    labels: z.array(OrgLabelSchema).describe('Label definitions for the repository').optional(),
    team_permissions: z
      .record(z.string(), z.unknown())
      .describe('GitHub team permission mappings')
      .optional(),
  })
  .passthrough()
  .openapi('OrgRepo');

export const MetaResponseSchema = z
  .object({
    site_name: z.string().describe('Configured site name'),
    public_url: z.string().describe('Public base URL of this OSDI instance'),
    events_mode: z.string().describe('Configured audit events mode: governance or off'),
    orgs: z
      .array(
        z.object({
          github_org: z.string().describe('GitHub organization slug'),
          commit_sha: z.string().describe('Last ingested manifest commit SHA, if any').nullable(),
          pushed_at: z
            .number()
            .int()
            .describe('Last manifest push timestamp in epoch milliseconds, if any')
            .nullable(),
        }),
      )
      .describe('Hosted GitHub organizations and their latest manifest sync state'),
    generated_at: z.number().int().describe('Response generation timestamp in epoch milliseconds'),
  })
  .openapi('MetaResponse');

export const OrgSnapshotResponseSchema = z
  .object({
    github_org: z.string().describe('GitHub organization slug'),
    commit_sha: z.string().describe('Manifest commit SHA this snapshot was built from'),
    pushed_at: z.number().int().describe('Manifest push timestamp in epoch milliseconds'),
    organization: z
      .record(z.string(), z.unknown())
      .describe('Organization-level manifest metadata'),
    sources: z.array(OrgSourceSchema).describe('Configured external sources'),
    members: z.array(OrgMemberSchema).describe('Organization members'),
    groups: z.array(OrgGroupSchema).describe('Organization groups and teams'),
    repos: z.array(OrgRepoSchema).describe('Managed repositories'),
    labels: z.array(OrgLabelSchema).describe('Deduplicated label definitions across repositories'),
  })
  .openapi('OrgSnapshotResponse');

export const ThreadsResponseSchema = z
  .object({
    threads: z.array(ThreadSchema).describe('Matching threads ordered by most recently updated'),
    total: z.number().int().describe('Total number of threads matching the filters'),
    query: z.object({
      q: z.string().describe('Search query that was applied, or null').nullable(),
      org: z.string().describe('Applied organization filter, or null').nullable(),
      repo: z.string().describe('Applied repository filter, or null').nullable(),
      kind: z.array(z.string()).describe('Applied thread kind filters, or null').nullable(),
      state: z.string().describe('Applied state filter, or null').nullable(),
      label: z.string().describe('Applied label filter, or null').nullable(),
      author: z.string().describe('Applied author filter, or null').nullable(),
      since: z
        .number()
        .int()
        .describe('Applied lower bound timestamp in epoch milliseconds, or null')
        .nullable(),
    }),
    limit: z.number().int().describe('Maximum number of threads returned'),
    offset: z.number().int().describe('Number of matching threads skipped'),
  })
  .openapi('ThreadsResponse');

export const ContextResponseSchema = z
  .object({
    thread: ThreadSchema,
    comments: z
      .array(ThreadCommentSchema)
      .describe('Comments on the thread in chronological order'),
    links: z
      .object({
        outbound: z.array(ThreadLinkSchema).describe('Links from this thread to other threads'),
        inbound: z.array(ThreadLinkSchema).describe('Links from other threads to this thread'),
      })
      .describe('Cross-thread links in both directions'),
    responsible_groups: z
      .array(OrgGroupSchema)
      .describe('Groups responsible for the thread based on repo or source ownership'),
  })
  .openapi('ContextResponse');

export const TriageResponseSchema = z
  .object({
    generated_at: z.number().int().describe('Response generation timestamp in epoch milliseconds'),
    unanswered_community: z
      .array(ThreadSchema)
      .describe('Unanswered community posts needing a response'),
    unlabeled_issues: z.array(ThreadSchema).describe('Open issues without any labels'),
    pending_reviews: z.array(ThreadSchema).describe('Open pull requests awaiting a first review'),
  })
  .openapi('TriageResponse');

export const EventSchema = z
  .object({
    id: z.string().describe('Unique event identifier'),
    source: z.string().describe('Event source such as github or discord'),
    github_org: z.string().describe('GitHub organization slug the event belongs to'),
    event_type: z.string().describe('Dot-namespaced event type, for example team.edited'),
    repo_full_name: z
      .string()
      .describe('Repository full name, if the event is repo-scoped')
      .nullable(),
    actor: z.string().describe('Actor login or handle that triggered the event').nullable(),
    target_uri: z.string().describe('Canonical thread URI the event targets, if any').nullable(),
    summary: z.string().describe('Short human-readable event summary'),
    payload: z.unknown().describe('Raw provider event payload'),
    occurred_at: z.number().int().describe('When the event occurred, in epoch milliseconds'),
  })
  .openapi('Event');

export const EventsResponseSchema = z
  .object({
    enabled: z.boolean().describe('Whether the audit events stream is enabled'),
    mode: z.string().describe('Configured events mode: governance or off').optional(),
    events: z.array(EventSchema).describe('Events ordered by most recent first'),
    total: z.number().int().describe('Total number of matching events').optional(),
    limit: z.number().int().describe('Maximum number of events returned').optional(),
    offset: z.number().int().describe('Number of matching events skipped').optional(),
  })
  .openapi('EventsResponse');

export const PulseTotalsSchema = z
  .object({
    prs_opened: z.number().int().describe('Pull requests opened in the period'),
    prs_merged: z.number().int().describe('Pull requests merged in the period'),
    pr_reviews: z.number().int().describe('Pull request reviews submitted in the period'),
    issues_opened: z.number().int().describe('Issues opened in the period'),
    issues_closed: z.number().int().describe('Issues closed in the period'),
    discussions: z.number().int().describe('Discussions started in the period'),
    community_posts: z.number().int().describe('Community chat posts in the period'),
  })
  .openapi('PulseTotals');

export const ReleaseSchema = z
  .object({
    id: z.string().describe('Unique release identifier'),
    github_org: z.string().describe('GitHub organization slug that owns the repository'),
    repo_full_name: z.string().describe('Repository full name (org/repo)'),
    tag_name: z.string().describe('Release tag name'),
    name: z.string().describe('Release display name').nullable(),
    body: z.string().describe('Release notes body').nullable(),
    author_login: z.string().describe('GitHub login of the release author').nullable(),
    is_prerelease: z.boolean().describe('Whether the release is marked as a prerelease'),
    url: z.string().describe('Canonical web URL for the release'),
    published_at: z.number().int().describe('Publication timestamp in epoch milliseconds'),
  })
  .openapi('Release');

export const PulseResponseSchema = z
  .object({
    generated_at: z.number().int().describe('Response generation timestamp in epoch milliseconds'),
    org: z.string().describe('Applied organization filter, or null for all orgs').nullable(),
    totals: PulseTotalsSchema,
    series: z
      .array(
        PulseTotalsSchema.extend({ day: z.string().describe('Calendar day in YYYY-MM-DD format') }),
      )
      .describe('Daily activity rollup series ordered by ascending day'),
    active_contributors: z
      .object({
        days_30: z
          .number()
          .int()
          .describe('Distinct active human contributors in the last 30 days'),
        days_90: z
          .number()
          .int()
          .describe('Distinct active human contributors in the last 90 days'),
      })
      .describe('Active contributor counts over rolling windows'),
    merge_rate: z.number().describe('Ratio of merged pull requests to opened pull requests'),
    ttfr_median_ms: z
      .number()
      .int()
      .describe('Median time to first review in milliseconds, if available')
      .nullable(),
    releases: z.array(ReleaseSchema).describe('Most recent releases ordered by publication date'),
  })
  .openapi('PulseResponse');

export const ContributorSummarySchema = z
  .object({
    github_login: z.string().describe('GitHub login of the contributor'),
    is_bot: z.boolean().describe('Whether the contributor is a bot account'),
    avatar_url: z.string().describe('Avatar image URL, if available').nullable(),
    prs_opened: z.number().int().describe('Pull requests opened'),
    prs_merged: z.number().int().describe('Pull requests merged'),
    prs_reviewed: z.number().int().describe('Pull requests reviewed'),
    issues_opened: z.number().int().describe('Issues opened'),
    discussions_opened: z.number().int().describe('Discussions opened'),
    discussions_answered: z.number().int().describe('Discussions answered'),
    issues_replied: z.number().int().describe('Distinct GitHub issues replied to'),
    discord_posts_opened: z.number().int().describe('Discord forum posts opened'),
    community_replied: z
      .number()
      .int()
      .describe('Distinct GitHub Discussions and Discord forum posts replied to'),
    total_additions: z.number().int().describe('Total lines added across merged pull requests'),
    total_deletions: z.number().int().describe('Total lines deleted across merged pull requests'),
    first_seen_at: z.number().int().describe('First activity timestamp in epoch milliseconds'),
    last_active_at: z
      .number()
      .int()
      .describe('Most recent activity timestamp in epoch milliseconds'),
    orgs: z.array(z.string()).describe('GitHub organizations the contributor has been active in'),
  })
  .openapi('ContributorSummary');

export const ContributorsResponseSchema = z
  .object({
    contributors: z
      .array(ContributorSummarySchema)
      .describe('Contributor leaderboard entries ordered by merged PRs'),
    total: z.number().int().describe('Total number of contributors matching the filters'),
    limit: z.number().int().describe('Maximum number of contributors returned'),
    offset: z.number().int().describe('Number of matching contributors skipped'),
    org: z.string().describe('Applied organization filter, or null for all orgs').nullable(),
    include_bots: z.boolean().describe('Whether bot accounts were included'),
  })
  .openapi('ContributorsResponse');

export const ContributorTotalsSchema = z
  .object({
    prs_opened: z.number().int().describe('Pull requests opened'),
    prs_merged: z.number().int().describe('Pull requests merged'),
    prs_reviewed: z.number().int().describe('Pull requests reviewed'),
    issues_opened: z.number().int().describe('Issues opened'),
    discussions_opened: z.number().int().describe('Discussions opened'),
    discussions_answered: z.number().int().describe('Discussions answered'),
    issues_replied: z.number().int().describe('Distinct GitHub issues replied to'),
    discord_posts_opened: z.number().int().describe('Discord forum posts opened'),
    community_replied: z
      .number()
      .int()
      .describe('Distinct GitHub Discussions and Discord forum posts replied to'),
    total_additions: z.number().int().describe('Total lines added across merged pull requests'),
    total_deletions: z.number().int().describe('Total lines deleted across merged pull requests'),
  })
  .openapi('ContributorTotals');

export const ContributorOrgSchema = z
  .object({
    github_login: z.string().describe('GitHub login of the contributor'),
    github_org: z.string().describe('GitHub organization slug'),
    is_bot: z.boolean().describe('Whether the contributor is a bot account'),
    avatar_url: z.string().describe('Avatar image URL, if available').nullable(),
    prs_opened: z.number().int().describe('Pull requests opened in this org'),
    prs_merged: z.number().int().describe('Pull requests merged in this org'),
    prs_reviewed: z.number().int().describe('Pull requests reviewed in this org'),
    issues_opened: z.number().int().describe('Issues opened in this org'),
    discussions_opened: z.number().int().describe('Discussions opened in this org'),
    discussions_answered: z.number().int().describe('Discussions answered in this org'),
    issues_replied: z.number().int().describe('Distinct GitHub issues replied to in this org'),
    discord_posts_opened: z.number().int().describe('Discord forum posts opened in this org'),
    community_replied: z
      .number()
      .int()
      .describe('Distinct GitHub Discussions and Discord forum posts replied to in this org'),
    total_additions: z.number().int().describe('Total lines added in this org'),
    total_deletions: z.number().int().describe('Total lines deleted in this org'),
    first_seen_at: z
      .number()
      .int()
      .describe('First activity timestamp in this org, in epoch milliseconds'),
    last_active_at: z
      .number()
      .int()
      .describe('Most recent activity timestamp in this org, in epoch milliseconds'),
    updated_at: z.number().int().describe('Last stats update timestamp in epoch milliseconds'),
    role: z.string().describe('Manifest role in this org, if any').nullable(),
  })
  .openapi('ContributorOrg');

export const ContributorRoleSchema = z
  .object({
    github_org: z.string().describe('GitHub organization slug for the role'),
    key: z.string().describe('Stable member or group key from the org manifest'),
    name: z.string().describe('Display name associated with the role').nullable(),
    org_role: z.string().describe('Role within the organization'),
    bio: z.string().describe('Short member biography').nullable(),
    identities: z.record(z.string(), z.unknown()).describe('Linked identities across providers'),
  })
  .openapi('ContributorRole');

export const MergedPrFactSchema = z
  .object({
    thread_uri: z.string().describe('Canonical URI of the pull request thread'),
    github_org: z.string().describe('GitHub organization slug'),
    repo_full_name: z.string().describe('Repository full name (org/repo)'),
    title: z.string().describe('Pull request title'),
    url: z.string().describe('Canonical web URL for the pull request'),
    merged_at: z
      .number()
      .int()
      .describe('Merge timestamp in epoch milliseconds, if merged')
      .nullable(),
    additions: z.number().int().describe('Lines added by the pull request'),
    deletions: z.number().int().describe('Lines deleted by the pull request'),
    changed_files: z.number().int().describe('Number of files changed by the pull request'),
    review_count: z.number().int().describe('Number of reviews submitted on the pull request'),
    first_response_ms: z
      .number()
      .int()
      .describe('Time to first review response in milliseconds, if available')
      .nullable(),
  })
  .openapi('MergedPrFact');

export const ContributorDetailResponseSchema = z
  .object({
    login: z.string().describe('GitHub login of the contributor'),
    found: z.boolean().describe('Whether matching contributor records were found').optional(),
    avatar_url: z.string().describe('Avatar image URL, if available').nullable(),
    is_bot: z.boolean().describe('Whether the contributor is a bot account'),
    first_seen_at: z.number().int().describe('First activity timestamp in epoch milliseconds'),
    last_active_at: z
      .number()
      .int()
      .describe('Most recent activity timestamp in epoch milliseconds'),
    totals: ContributorTotalsSchema,
    orgs: z.array(ContributorOrgSchema).describe('Per-organization contribution breakdown'),
    roles: z.array(ContributorRoleSchema).describe('Manifest roles held by the contributor'),
    recent: z
      .object({
        threads: z.array(ThreadSchema).describe('Most recent threads authored by the contributor'),
        comments: z
          .array(ThreadCommentSchema)
          .describe('Most recent comments authored by the contributor'),
        merged_prs: z
          .array(MergedPrFactSchema)
          .describe('Most recent merged pull requests authored by the contributor'),
      })
      .describe('Recent contribution activity'),
  })
  .openapi('ContributorDetailResponse');

export const ProofThreadFactSchema = z
  .object({
    uri: z.string().describe('Canonical URI of the thread'),
    kind: z.string().describe('Thread kind: issue, pr, discussion, or discord_post'),
    title: z.string().describe('Thread title'),
    url: z.string().describe('Canonical web URL for the thread'),
    created_at: z.number().int().describe('Creation timestamp in epoch milliseconds'),
  })
  .openapi('ProofThreadFact');

export const ProofCommentFactSchema = z
  .object({
    id: z.string().describe('Unique comment identifier'),
    thread_uri: z.string().describe('Canonical URI of the parent thread'),
    kind: z.string().describe('Comment kind such as comment, review, or discord_reply'),
    url: z.string().describe('Canonical web URL for the comment, if available').nullable(),
    created_at: z.number().int().describe('Creation timestamp in epoch milliseconds'),
  })
  .openapi('ProofCommentFact');

export const ContributorProofResponseSchema = z
  .object({
    version: z.number().int().describe('Proof schema version'),
    type: z.string().describe('Proof document type identifier'),
    subject: z
      .object({
        github_login: z.string().describe('GitHub login of the proof subject'),
        avatar_url: z
          .string()
          .describe('Avatar image URL of the proof subject, if available')
          .nullable(),
      })
      .describe('Contributor the proof is about'),
    site: z
      .object({
        name: z.string().describe('Configured site name'),
        public_url: z.string().describe('Public base URL of the issuing OSDI instance'),
      })
      .describe('Issuing site metadata'),
    generated_at: z.number().int().describe('Proof generation timestamp in epoch milliseconds'),
    stats: ContributorTotalsSchema.extend({
      first_seen_at: z.number().int().describe('First activity timestamp in epoch milliseconds'),
      last_active_at: z
        .number()
        .int()
        .describe('Most recent activity timestamp in epoch milliseconds'),
    }).describe('Contribution statistics included in the proof'),
    orgs: z.array(ContributorOrgSchema).describe('Per-organization contribution breakdown'),
    roles: z.array(ContributorRoleSchema).describe('Manifest roles held by the contributor'),
    recent: z
      .object({
        threads: z
          .array(ProofThreadFactSchema)
          .describe('Recent threads authored by the contributor'),
        comments: z
          .array(ProofCommentFactSchema)
          .describe('Recent comments authored by the contributor'),
        merged_prs: z
          .array(MergedPrFactSchema)
          .describe('Recent merged pull requests authored by the contributor'),
      })
      .describe('Recent contribution activity included in the proof'),
    verification: z
      .object({
        algorithm: z.string().describe('Signature algorithm, for example EdDSA'),
        curve: z.string().describe('Elliptic curve used for the signature, for example Ed25519'),
        encoding: z.string().describe('Signature encoding, for example base64url'),
        canonicalization: z
          .string()
          .describe('Canonical JSON serialization scheme used before signing'),
        public_key_url: z
          .string()
          .describe('URL of the JWK public key used to verify the signature'),
      })
      .describe('Instructions for verifying the proof signature'),
    signature: z
      .string()
      .describe('Base64url-encoded Ed25519 signature over the canonicalized proof payload'),
  })
  .openapi('ContributorProofResponse');

export const PublicKeyJwkResponseSchema = z
  .object({
    kty: z.string().describe('JWK key type, always OKP for Ed25519'),
    crv: z.string().describe('JWK curve name, always Ed25519'),
    x: z.string().describe('Base64url-encoded Ed25519 public key coordinate'),
    ext: z.boolean().describe('Whether the key is extractable').optional(),
    key_ops: z.array(z.string()).describe('Permitted key operations').optional(),
    alg: z.string().describe('Algorithm identifier, for example EdDSA').optional(),
    use: z.string().describe('Intended key use, for example sig').optional(),
  })
  .passthrough()
  .openapi('PublicKeyJwkResponse');

export const SyncTaskSchema = z
  .object({
    task_key: z.string().describe('Stable sync task identifier'),
    priority: z.number().int().describe('Scheduling priority, lower runs first'),
    github_org: z.string().describe('GitHub organization slug the task syncs'),
    cursor: z.string().describe('Opaque pagination cursor for the task').nullable(),
    etag: z.string().describe('Last seen provider ETag for conditional requests').nullable(),
    status: z.string().describe('Current task status such as idle or leased'),
    lease_until: z.number().int().describe('Lease expiry timestamp in epoch milliseconds'),
    next_run_at: z.number().int().describe('Next scheduled run timestamp in epoch milliseconds'),
    last_run_at: z
      .number()
      .int()
      .describe('Last run timestamp in epoch milliseconds, if ever run')
      .nullable(),
    error_count: z.number().int().describe('Consecutive error count for the task'),
    last_error: z.string().describe('Most recent error message, if any').nullable(),
  })
  .openapi('SyncTask');

export const HealthInstanceReadinessSchema = z
  .object({
    github_app_configured: z
      .boolean()
      .describe(
        'Whether all GitHub App Worker Secrets (GITHUB_APP_ID, GITHUB_APP_PRIVATE_KEY, GITHUB_WEBHOOK_SECRET) are non-empty',
      ),
    github_app_valid: z
      .boolean()
      .describe(
        'Whether the configured GitHub App Worker Secrets can produce a valid RS256 App JWT without network calls',
      ),
    github_app_slug: z
      .string()
      .describe(
        'GitHub App slug from GITHUB_APP_SLUG or cached by installation sync, or null when unknown',
      )
      .nullable(),
    signing_key_configured: z
      .boolean()
      .describe('Whether ED25519_PRIVATE_KEY is configured as a valid OKP/Ed25519 private JWK'),
    discord_bot_configured: z
      .boolean()
      .describe('Whether the DISCORD_BOT_TOKEN Worker Secret is non-empty'),
  })
  .openapi('HealthInstanceReadiness');

export const HealthOrgReadinessSchema = z
  .object({
    github_app_installed: z
      .boolean()
      .describe(
        'Whether an active, non-suspended GitHub App installation exists for this organization',
      ),
    config_synced: z
      .boolean()
      .describe('Whether an organization governance manifest is present in org_configs'),
    discord_sources: z
      .number()
      .int()
      .describe('Number of configured Discord ingest sources for this organization'),
    last_error: z
      .string()
      .describe('Most recent non-null sync task error message for this organization, if any')
      .nullable(),
  })
  .openapi('HealthOrgReadiness');

export const HealthResponseSchema = z
  .object({
    ok: z.boolean().describe('Whether the API and database are healthy'),
    generated_at: z.number().int().describe('Response generation timestamp in epoch milliseconds'),
    site_name: z.string().describe('Configured site name'),
    events_mode: z.string().describe('Configured audit events mode: governance or off'),
    d1: z.string().describe('D1 database connectivity status'),
    instance: HealthInstanceReadinessSchema,
    orgs: z
      .record(z.string(), HealthOrgReadinessSchema)
      .describe(
        'Per-organization readiness keyed by GitHub organization slug, covering every organization in OSDI_CONFIG.orgs',
      ),
    webhook_last_received_at: z
      .number()
      .int()
      .describe('Last webhook receipt timestamp in epoch milliseconds, if any')
      .nullable(),
    org_configs: z
      .array(
        z.object({
          github_org: z.string().describe('GitHub organization slug'),
          commit_sha: z.string().describe('Last ingested manifest commit SHA'),
          pushed_at: z
            .number()
            .int()
            .describe('Last manifest push timestamp in epoch milliseconds'),
        }),
      )
      .describe('Ingested organization manifests'),
    sync_tasks: z.array(SyncTaskSchema).describe('Current sync task queue state'),
    errors: z.array(SyncTaskSchema).describe('Sync tasks that currently report errors'),
  })
  .openapi('HealthResponse');
