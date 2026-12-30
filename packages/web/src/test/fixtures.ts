import type {
  ContextResponse,
  ContributorDetail,
  ContributorOrg,
  ContributorsResponse,
  ContributorTotals,
  EventsResponse,
  HealthResponse,
  MetaResponse,
  OrgGroup,
  OrgSnapshot,
  ProofDocument,
  PulseResponse,
  Thread,
  ThreadListResponse,
  TriageResponse,
} from '../lib/types';
import { T } from './utils';

export const metaFixture: MetaResponse = {
  site_name: 'Acme Open Source',
  public_url: 'https://osdi.test',
  events_mode: 'governance',
  orgs: [
    {
      github_org: 'acme-core',
      commit_sha: 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678',
      pushed_at: T,
    },
    { github_org: 'acme-labs', commit_sha: null, pushed_at: null },
  ],
  generated_at: T,
};

export const discordThread: Thread = {
  uri: 'discord:1000',
  kind: 'discord_post',
  github_org: 'acme-core',
  repo_full_name: null,
  channel_id: '200',
  external_id: '1000',
  number: null,
  title: 'Unanswered community post',
  body: 'Need help setting up the engine on Linux.',
  state: 'open',
  author_handle: 'discord-user',
  author_github_login: null,
  is_bot: false,
  labels: [],
  comment_count: 0,
  url: 'https://discord.example/channels/900/200/1000',
  meta: null,
  created_at: T - 3_600_000,
  updated_at: T,
  closed_at: null,
};

export const issueThread: Thread = {
  uri: 'gh:acme-core/engine#1',
  kind: 'issue',
  github_org: 'acme-core',
  repo_full_name: 'acme-core/engine',
  channel_id: null,
  external_id: 'gh-issue-1',
  number: 1,
  title: 'Unlabeled issue',
  body: 'The engine crashes when the queue is empty.',
  state: 'open',
  author_handle: 'alice',
  author_github_login: 'alice',
  is_bot: false,
  labels: [],
  comment_count: 1,
  url: 'https://github.com/acme-core/engine/issues/1',
  meta: null,
  created_at: T - 7_200_000,
  updated_at: T - 1_000_000,
  closed_at: null,
};

export const prThread: Thread = {
  uri: 'gh:acme-core/engine#3',
  kind: 'pr',
  github_org: 'acme-core',
  repo_full_name: 'acme-core/engine',
  channel_id: null,
  external_id: 'gh-pr-3',
  number: 3,
  title: 'Pending review PR',
  body: 'Fixes the queue crash and adds a regression test.',
  state: 'open',
  author_handle: 'alice',
  author_github_login: 'alice',
  is_bot: false,
  labels: ['enhancement'],
  comment_count: 0,
  url: 'https://github.com/acme-core/engine/pull/3',
  meta: null,
  created_at: T - 10_800_000,
  updated_at: T - 2_000_000,
  closed_at: null,
};

export const threadsFixture: ThreadListResponse = {
  threads: [discordThread, prThread, issueThread],
  total: 3,
  query: {
    q: null,
    org: null,
    repo: null,
    kind: null,
    state: null,
    label: null,
    author: null,
    since: null,
  },
  limit: 20,
  offset: 0,
};

export const sigDxGroup: OrgGroup = {
  key: 'sig-dx',
  kind: 'sig',
  description: 'Developer experience and docs',
  leads: ['alice'],
  members: ['bob'],
  github_team: { slug: 'sig-dx', privacy: 'closed', parent_team: 'engineering' },
};

export function contextFor(uri: string): ContextResponse | undefined {
  if (uri === discordThread.uri) {
    return {
      thread: discordThread,
      comments: [],
      links: {
        outbound: [
          {
            from_uri: discordThread.uri,
            to_uri: issueThread.uri,
            relation: 'mentions',
            detected_at: T,
          },
        ],
        inbound: [],
      },
      responsible_groups: [sigDxGroup],
    };
  }
  if (uri === issueThread.uri) {
    return {
      thread: issueThread,
      comments: [
        {
          id: 'gh-ic:1',
          thread_uri: issueThread.uri,
          kind: 'comment',
          author_handle: 'bob',
          author_github_login: 'bob',
          is_bot: false,
          body: 'Context comment with reproduction steps.',
          review_state: null,
          is_answer: false,
          url: 'https://github.com/acme-core/engine/issues/1#issuecomment-1',
          created_at: T - 5_000_000,
          updated_at: T - 5_000_000,
        },
      ],
      links: {
        outbound: [
          {
            from_uri: issueThread.uri,
            to_uri: prThread.uri,
            relation: 'cross_ref',
            detected_at: T,
          },
        ],
        inbound: [
          {
            from_uri: discordThread.uri,
            to_uri: issueThread.uri,
            relation: 'mentions',
            detected_at: T,
          },
        ],
      },
      responsible_groups: [sigDxGroup],
    };
  }
  if (uri === prThread.uri) {
    return {
      thread: prThread,
      comments: [
        {
          id: 'gh-rev:1',
          thread_uri: prThread.uri,
          kind: 'pr_review',
          author_handle: 'bob',
          author_github_login: 'bob',
          is_bot: false,
          body: 'Looks good, one small nit.',
          review_state: 'APPROVED',
          is_answer: false,
          url: 'https://github.com/acme-core/engine/pull/3#pullrequestreview-1',
          created_at: T - 2_500_000,
          updated_at: T - 2_500_000,
        },
      ],
      links: {
        outbound: [],
        inbound: [
          {
            from_uri: issueThread.uri,
            to_uri: prThread.uri,
            relation: 'cross_ref',
            detected_at: T,
          },
        ],
      },
      responsible_groups: [sigDxGroup],
    };
  }
  return undefined;
}

export const triageFixture: TriageResponse = {
  generated_at: T,
  unanswered_community: [discordThread],
  unlabeled_issues: [issueThread],
  pending_reviews: [prThread],
};

export const eventsFixture: EventsResponse = {
  enabled: true,
  mode: 'governance',
  events: [
    {
      id: 'evt-1',
      source: 'github',
      github_org: 'acme-core',
      event_type: 'team.edited',
      repo_full_name: 'acme-core/engine',
      actor: 'alice',
      target_uri: null,
      summary: 'Team edited: sig-dx permissions updated',
      payload: { slug: 'sig-dx' },
      occurred_at: T,
    },
  ],
  total: 1,
  limit: 50,
  offset: 0,
};

export const eventsDisabledFixture: EventsResponse = { enabled: false, events: [] };

export const pulseFixture: PulseResponse = {
  generated_at: T,
  org: 'acme-core',
  totals: {
    prs_opened: 10,
    prs_merged: 7,
    pr_reviews: 14,
    issues_opened: 5,
    issues_closed: 3,
    discussions: 2,
    community_posts: 4,
  },
  series: [
    {
      day: '2026-06-29',
      prs_opened: 4,
      prs_merged: 2,
      pr_reviews: 5,
      issues_opened: 1,
      issues_closed: 0,
      discussions: 1,
      community_posts: 1,
    },
    {
      day: '2026-06-30',
      prs_opened: 3,
      prs_merged: 2,
      pr_reviews: 4,
      issues_opened: 2,
      issues_closed: 1,
      discussions: 1,
      community_posts: 2,
    },
    {
      day: '2026-07-01',
      prs_opened: 3,
      prs_merged: 3,
      pr_reviews: 5,
      issues_opened: 2,
      issues_closed: 2,
      discussions: 0,
      community_posts: 1,
    },
  ],
  active_contributors: { days_30: 12, days_90: 27 },
  merge_rate: 0.7,
  ttfr_median_ms: 5_400_000,
  releases: [
    {
      id: 'gh-rel:acme-core/engine:v1.0.0',
      github_org: 'acme-core',
      repo_full_name: 'acme-core/engine',
      tag_name: 'v1.0.0',
      name: 'v1.0.0 — Initial stable release',
      body: 'Highlights: streaming scheduler, faster queue recovery.',
      author_login: 'alice',
      is_prerelease: false,
      url: 'https://github.com/acme-core/engine/releases/tag/v1.0.0',
      published_at: T - 86_400_000,
    },
  ],
};

export const orgFixture: OrgSnapshot = {
  github_org: 'acme-core',
  commit_sha: 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678',
  pushed_at: T,
  organization: {
    display_name: 'Acme Core',
    description: 'Core runtime and infrastructure',
    website: 'https://acme.dev',
    discussion_repo: 'acme-core/.osdi',
    manage_org_members: false,
    prune_unmanaged_labels: false,
  },
  sources: [
    {
      provider: 'discord',
      name: 'help-and-feedback',
      space_id: '900',
      channel_id: '200',
      kind: 'forum',
      group_key: 'sig-dx',
    },
  ],
  members: [
    {
      key: 'alice',
      name: 'Alice Chen',
      github_login: 'alice',
      identities: { discord: '987' },
      org_role: 'owner',
      bio: 'Runtime lead',
    },
    {
      key: 'bob',
      name: 'Bob Builder',
      github_login: 'bob',
      org_role: 'member',
    },
  ],
  groups: [sigDxGroup],
  repos: [
    {
      name: 'engine',
      full_name: 'acme-core/engine',
      description: 'Core execution engine',
      homepage: 'https://acme.dev/engine',
      topics: ['go', 'runtime'],
      archived: false,
      owner_groups: ['sig-dx'],
      settings: {
        has_issues: true,
        has_discussions: false,
        has_wiki: false,
        allow_squash_merge: true,
        allow_merge_commit: false,
        delete_branch_on_merge: true,
      },
      labels: [{ name: 'bug', color: 'd73a4a', description: 'Something is broken' }],
      team_permissions: { 'sig-dx': 'maintain' },
    },
  ],
  labels: [{ name: 'bug', color: 'd73a4a', description: 'Something is broken' }],
};

export const contributorsFixture: ContributorsResponse = {
  contributors: [
    {
      github_login: 'alice',
      is_bot: false,
      avatar_url: 'https://avatars.example/alice',
      prs_opened: 3,
      prs_merged: 2,
      prs_reviewed: 4,
      issues_opened: 1,
      discussions_opened: 1,
      discussions_answered: 1,
      total_additions: 120,
      total_deletions: 30,
      first_seen_at: T - 30 * 86_400_000,
      last_active_at: T,
      orgs: ['acme-core'],
    },
  ],
  total: 1,
  limit: 20,
  offset: 0,
  org: null,
  include_bots: false,
};

export const contributorDetailFixture: ContributorDetail = {
  login: 'alice',
  avatar_url: 'https://avatars.example/alice',
  is_bot: false,
  first_seen_at: T - 30 * 86_400_000,
  last_active_at: T,
  totals: {
    prs_opened: 3,
    prs_merged: 2,
    prs_reviewed: 4,
    issues_opened: 1,
    discussions_opened: 1,
    discussions_answered: 1,
    total_additions: 120,
    total_deletions: 30,
  },
  orgs: [
    {
      github_login: 'alice',
      github_org: 'acme-core',
      is_bot: false,
      avatar_url: 'https://avatars.example/alice',
      prs_opened: 3,
      prs_merged: 2,
      prs_reviewed: 4,
      issues_opened: 1,
      discussions_opened: 1,
      discussions_answered: 1,
      total_additions: 120,
      total_deletions: 30,
      first_seen_at: T - 30 * 86_400_000,
      last_active_at: T,
      updated_at: T,
      role: 'owner',
    },
  ],
  roles: [
    {
      github_org: 'acme-core',
      key: 'alice',
      name: 'Alice Chen',
      org_role: 'owner',
      bio: 'Runtime lead',
      identities: { discord: '987' },
    },
  ],
  recent: {
    merged_prs: [
      {
        thread_uri: prThread.uri,
        github_org: 'acme-core',
        repo_full_name: 'acme-core/engine',
        title: 'Pending review PR',
        url: 'https://github.com/acme-core/engine/pull/3',
        merged_at: T,
        additions: 50,
        deletions: 10,
        changed_files: 4,
        review_count: 2,
        first_response_ms: 120_000,
      },
    ],
    threads: [{ ...issueThread, author_handle: 'alice', author_github_login: 'alice' }],
    comments: [
      {
        id: 'gh-ic:1',
        thread_uri: issueThread.uri,
        kind: 'comment',
        author_handle: 'alice',
        author_github_login: 'alice',
        is_bot: false,
        body: 'Context comment with reproduction steps.',
        review_state: null,
        is_answer: false,
        url: 'https://github.com/acme-core/engine/issues/1#issuecomment-1',
        created_at: T - 5_000_000,
        updated_at: T - 5_000_000,
      },
    ],
  },
};

/**
 * Payload from an updated backend with reply/community metrics populated
 * (including unresolved Discord Forum replies where `discussions_answered` is 0).
 */
export const contributorReplyTotalsFixture: ContributorTotals = {
  prs_opened: 9,
  prs_merged: 5,
  prs_reviewed: 6,
  issues_opened: 12,
  issues_replied: 8,
  discussions_opened: 2,
  discord_posts_opened: 3,
  discussions_answered: 0,
  community_replied: 14,
  total_additions: 240,
  total_deletions: 45,
};

export const contributorReplyOrgsFixture: ContributorOrg[] = [
  {
    github_login: 'alice',
    github_org: 'acme-core',
    is_bot: false,
    avatar_url: 'https://avatars.example/alice',
    prs_opened: 6,
    prs_merged: 3,
    prs_reviewed: 4,
    issues_opened: 7,
    issues_replied: 5,
    discussions_opened: 1,
    discord_posts_opened: 2,
    discussions_answered: 0,
    community_replied: 9,
    total_additions: 150,
    total_deletions: 30,
    first_seen_at: T - 30 * 86_400_000,
    last_active_at: T,
    updated_at: T,
    role: 'owner',
  },
  {
    github_login: 'alice',
    github_org: 'acme-labs',
    is_bot: false,
    avatar_url: 'https://avatars.example/alice',
    prs_opened: 3,
    prs_merged: 2,
    prs_reviewed: 2,
    issues_opened: 5,
    issues_replied: 3,
    discussions_opened: 1,
    discord_posts_opened: 1,
    discussions_answered: 0,
    community_replied: 5,
    total_additions: 90,
    total_deletions: 15,
    first_seen_at: T - 20 * 86_400_000,
    last_active_at: T - 3_600_000,
    updated_at: T,
    role: 'member',
  },
];

export const contributorReplyDetailFixture: ContributorDetail = {
  ...contributorDetailFixture,
  totals: contributorReplyTotalsFixture,
  orgs: contributorReplyOrgsFixture,
};

export const contributorsReplyFixture: ContributorsResponse = {
  ...contributorsFixture,
  contributors: [
    {
      ...contributorsFixture.contributors[0],
      ...contributorReplyTotalsFixture,
      orgs: ['acme-core', 'acme-labs'],
    },
    {
      github_login: 'bob',
      is_bot: false,
      avatar_url: null,
      prs_opened: 2,
      prs_merged: 1,
      prs_reviewed: 3,
      issues_opened: 4,
      discussions_opened: 2,
      discussions_answered: 3,
      total_additions: 80,
      total_deletions: 12,
      first_seen_at: T - 10 * 86_400_000,
      last_active_at: T - 3_600_000,
      orgs: ['acme-core'],
    },
  ],
  total: 2,
};

export function proofBaseFixture(): Omit<ProofDocument, 'signature'> {
  return {
    version: 1,
    type: 'osdi.contributor_proof',
    subject: {
      github_login: 'alice',
      avatar_url: 'https://avatars.example/alice',
    },
    site: { name: 'Acme Open Source', public_url: 'https://osdi.test' },
    generated_at: T,
    stats: {
      ...contributorDetailFixture.totals,
      first_seen_at: contributorDetailFixture.first_seen_at,
      last_active_at: contributorDetailFixture.last_active_at,
    },
    orgs: contributorDetailFixture.orgs,
    roles: contributorDetailFixture.roles,
    recent: {
      threads: [
        {
          uri: issueThread.uri,
          kind: issueThread.kind,
          title: issueThread.title,
          url: issueThread.url,
          created_at: issueThread.created_at,
        },
      ],
      comments: [
        {
          id: 'gh-ic:1',
          thread_uri: issueThread.uri,
          kind: 'comment',
          url: 'https://github.com/acme-core/engine/issues/1#issuecomment-1',
          created_at: T - 5_000_000,
        },
      ],
      merged_prs: contributorDetailFixture.recent.merged_prs,
    },
    verification: {
      algorithm: 'EdDSA',
      curve: 'Ed25519',
      encoding: 'base64url',
      canonicalization: 'json-canonical',
      public_key_url: 'https://osdi.test/.well-known/osdi-pubkey.json',
    },
  };
}

export const healthFixture: HealthResponse = {
  ok: true,
  generated_at: T,
  site_name: 'Acme Open Source',
  events_mode: 'governance',
  d1: 'ok',
  webhook_last_received_at: T - 60_000,
  org_configs: [
    {
      github_org: 'acme-core',
      commit_sha: 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678',
      pushed_at: T,
    },
  ],
  sync_tasks: [
    {
      task_key: 'discord:active:900',
      priority: 1,
      github_org: 'acme-core',
      cursor: '1234567890',
      etag: null,
      status: 'idle',
      lease_until: 0,
      next_run_at: T + 180_000,
      last_run_at: T - 120_000,
      error_count: 0,
      last_error: null,
    },
    {
      task_key: 'discord:channel:200',
      priority: 1,
      github_org: 'acme-core',
      cursor: '999',
      etag: 'W/"abc"',
      status: 'error',
      lease_until: 0,
      next_run_at: T + 600_000,
      last_run_at: T - 600_000,
      error_count: 2,
      last_error: 'Discord 429 rate limited',
    },
  ],
  errors: [],
};
healthFixture.errors = healthFixture.sync_tasks.filter((task) => task.error_count > 0);
