import { describe, expect, it } from 'vitest';
import {
  getCommunityPostsTotal,
  getCommunityRepliesTotal,
  getIssuesTotal,
} from './contributorMetrics';

describe('contributorMetrics canonical 4-axis helpers', () => {
  it('defaults omitted legacy reply/post fields to 0 without NaN', () => {
    const legacy = {
      issues_opened: 3,
      discussions_opened: 2,
      discussions_answered: 5,
    };
    expect(getIssuesTotal(legacy)).toBe(3);
    expect(getCommunityRepliesTotal(legacy)).toBe(5);
    expect(getCommunityPostsTotal(legacy)).toBe(2);
  });

  it('sums opened and replied issues and opened discussions plus Discord posts', () => {
    const stats = {
      issues_opened: 12,
      issues_replied: 8,
      discussions_opened: 2,
      discord_posts_opened: 3,
      discussions_answered: 0,
      community_replied: 14,
    };
    expect(getIssuesTotal(stats)).toBe(20);
    expect(getCommunityPostsTotal(stats)).toBe(5);
    expect(getCommunityRepliesTotal(stats)).toBe(14);
  });

  it('uses Math.max(community_replied, discussions_answered) for Q&A replies', () => {
    expect(
      getCommunityRepliesTotal({
        issues_opened: 0,
        discussions_opened: 0,
        discussions_answered: 3,
        community_replied: 14,
      }),
    ).toBe(14);
    expect(
      getCommunityRepliesTotal({
        issues_opened: 0,
        discussions_opened: 0,
        discussions_answered: 10,
        community_replied: 4,
      }),
    ).toBe(10);
  });

  it('handles empty or nullish partial objects without producing NaN', () => {
    const partial = {
      issues_opened: null,
      issues_replied: undefined,
      discussions_opened: null,
      discord_posts_opened: null,
      discussions_answered: undefined,
      community_replied: null,
    };
    expect(getIssuesTotal(partial)).toBe(0);
    expect(getCommunityRepliesTotal(partial)).toBe(0);
    expect(getCommunityPostsTotal(partial)).toBe(0);
    expect(getIssuesTotal({})).toBe(0);
  });
});
