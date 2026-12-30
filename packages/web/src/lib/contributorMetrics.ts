/**
 * Canonical contribution-axis helpers shared across the contributor radar,
 * contributor proof page, and contributor directory.
 *
 * All reply/post counters are optional so older backends and legacy fixtures
 * that omit them continue to render with zero-filled fallbacks.
 */
export interface ContributorMetricInput {
  issues_opened?: number | null;
  issues_replied?: number | null;
  discussions_opened?: number | null;
  discord_posts_opened?: number | null;
  discussions_answered?: number | null;
  community_replied?: number | null;
}

/** Triage / Issues axis: issues opened plus issues where the contributor helped reply. */
export function getIssuesTotal(stats: ContributorMetricInput): number {
  return (stats.issues_opened ?? 0) + (stats.issues_replied ?? 0);
}

/**
 * Q&A / Community axis: total community replies (Discussions + Discord Forum),
 * falling back to legacy `discussions_answered` so pre-reply payloads keep their weight.
 */
export function getCommunityRepliesTotal(stats: ContributorMetricInput): number {
  return Math.max(stats.community_replied ?? 0, stats.discussions_answered ?? 0);
}

/** Community threads opened by the contributor (GitHub Discussions + Discord Forum posts). */
export function getCommunityPostsTotal(stats: ContributorMetricInput): number {
  return (stats.discussions_opened ?? 0) + (stats.discord_posts_opened ?? 0);
}
