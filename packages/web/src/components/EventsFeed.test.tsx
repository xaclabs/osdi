import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { LocaleProvider } from '../i18n/LocaleContext';
import type { EventItem } from '../lib/types';
import { EventsFeed } from './EventsFeed';

const FULL_SHA = '03bd36d97a78926a3f18fbbbb639a4eaeab0d53a';
const SHORT_SHA = '03bd36d';

function makeEvent(overrides: Partial<EventItem> = {}): EventItem {
  return {
    id: 'evt-1',
    source: 'osdi',
    github_org: 'xaclabs',
    event_type: 'config.synced',
    repo_full_name: 'xaclabs/.osdi',
    actor: 'github-sync',
    target_uri: `xaclabs/.osdi@${FULL_SHA}`,
    summary: `Configuration synced for xaclabs at ${FULL_SHA}`,
    payload: { commit_sha: FULL_SHA, members: 1, sources: 2 },
    occurred_at: Date.parse('2026-07-01T12:00:00.000Z'),
    ...overrides,
  };
}

function renderFeed(events: EventItem[], locale: 'en' | 'zh' = 'en') {
  if (locale === 'zh') window.localStorage.setItem('osdi-locale', 'zh');
  return render(
    <LocaleProvider>
      <EventsFeed
        data={{ enabled: true, mode: 'governance', events, total: events.length }}
        isLoading={false}
        error={null}
      />
    </LocaleProvider>,
  );
}

describe('EventsFeed', () => {
  it('humanizes historical config.synced events and keeps the full SHA in a tooltip', () => {
    const { container } = renderFeed([
      makeEvent({
        payload: { members: 1, sources: 2 },
        target_uri: null,
        actor: 'github-sync',
      }),
    ]);

    expect(screen.getByText('Synced .osdi configuration for xaclabs')).toBeInTheDocument();
    expect(screen.getByText(SHORT_SHA)).toHaveAttribute('title', FULL_SHA);
    expect(screen.getByText('1 member')).toBeInTheDocument();
    expect(screen.getByText('2 sources')).toBeInTheDocument();
    expect(screen.getByText('Config synced')).toBeInTheDocument();
    expect(screen.getByText('GitHub App')).toBeInTheDocument();
    expect(container.textContent).not.toContain(FULL_SHA);
  });

  it('localizes config.synced summaries and metadata in Chinese', () => {
    const { container } = renderFeed(
      [
        makeEvent({
          payload: { commit_sha: FULL_SHA, members: 1, sources: 0 },
          target_uri: null,
        }),
      ],
      'zh',
    );

    expect(screen.getByText('已同步 xaclabs 的 .osdi 配置')).toBeInTheDocument();
    expect(screen.getByText(SHORT_SHA)).toHaveAttribute('title', FULL_SHA);
    expect(screen.getByText('1 名成员')).toBeInTheDocument();
    expect(screen.queryByText(/数据源/)).not.toBeInTheDocument();
    expect(screen.getByText('配置同步')).toBeInTheDocument();
    expect(container.textContent).not.toContain(FULL_SHA);
  });

  it('shortens embedded 40-character SHAs in generic event summaries', () => {
    const { container } = renderFeed([
      makeEvent({
        id: 'evt-2',
        source: 'github',
        event_type: 'team.edited',
        actor: 'alice',
        repo_full_name: 'acme-core/engine',
        target_uri: null,
        summary: `Pushed commit ${FULL_SHA} to acme-core/engine`,
        payload: { slug: 'sig-dx' },
      }),
    ]);

    expect(screen.getByText(`Pushed commit ${SHORT_SHA} to acme-core/engine`)).toBeInTheDocument();
    expect(screen.getByText('Team edited')).toBeInTheDocument();
    expect(screen.getByText('@alice')).toBeInTheDocument();
    expect(container.textContent).not.toContain(FULL_SHA);
  });
});
