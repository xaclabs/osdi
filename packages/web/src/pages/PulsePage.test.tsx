import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import {
  eventsDisabledFixture,
  eventsFixture,
  metaFixture,
  pulseFixture,
  triageFixture,
} from '../test/fixtures';
import { fetchUrls, installFetchMock, jsonResponse, renderApp } from '../test/utils';

function pulseHandler(events: unknown = eventsFixture) {
  return (url: URL) => {
    switch (url.pathname) {
      case '/api/v1/meta':
        return metaFixture;
      case '/api/v1/stats/pulse':
        return pulseFixture;
      case '/api/v1/triage':
        return triageFixture;
      case '/api/v1/events':
        return events;
      default:
        return undefined;
    }
  };
}

describe('Org Pulse dashboard', () => {
  it('renders KPI cards, activity chart, heatmap, releases, events, and triage from API data', async () => {
    const fetchMock = installFetchMock({ handler: pulseHandler() });
    renderApp('/');

    expect(
      await screen.findByRole('heading', { level: 1, name: /Org Pulse/i }),
    ).toBeInTheDocument();
    expect(await screen.findByText('Active Contributors')).toBeInTheDocument();
    expect(screen.getByText('27 active over 90 days')).toBeInTheDocument();
    expect(screen.getByText('70% merge rate · 10 opened')).toBeInTheDocument();
    expect(screen.getByText('Median TTFR')).toBeInTheDocument();
    expect(screen.getByText('1.5h')).toBeInTheDocument();
    expect(screen.getByText('PRs Merged')).toBeInTheDocument();

    expect(await screen.findByText('Unanswered community post')).toBeInTheDocument();
    expect(screen.getByText('Unlabeled issue')).toBeInTheDocument();
    expect(screen.getByText('Pending review PR')).toBeInTheDocument();

    expect(await screen.findByText('Team edited: sig-dx permissions updated')).toBeInTheDocument();
    const exploreLinks = screen.getAllByRole('link', { name: /Explore all/i });
    expect(exploreLinks.length).toBe(3);
    for (const link of exploreLinks) {
      const href = link.getAttribute('href') ?? '';
      expect(href).not.toBe('/explore?');
      expect(href).toMatch(/^\/explore\?kind=(discord_post|issue|pr)$/);
    }
    expect(screen.getByText('v1.0.0')).toBeInTheDocument();
    expect(screen.getByText('v1.0.0 — Initial stable release')).toBeInTheDocument();
    expect(
      screen.queryByText(/Highlights: streaming scheduler, faster queue recovery\./),
    ).not.toBeInTheDocument();

    expect(
      screen.getByRole('button', { name: '2026-07-01: 16 contributions' }),
    ).toBeInTheDocument();
    expect(screen.getByTestId('heatmap-detail')).toHaveTextContent('total contributions');
    const heatmapGrid = screen.getByTestId('heatmap-grid');
    expect(heatmapGrid).toHaveClass('grid', 'w-full');
    expect(heatmapGrid.style.gridTemplateColumns).toMatch(/^28px repeat\(\d+, minmax\(0, 1fr\)\)$/);

    const urls = fetchUrls(fetchMock);
    expect(urls).toContain('/api/v1/meta');
    expect(urls.some((url) => url.startsWith('/api/v1/stats/pulse'))).toBe(true);
    expect(urls.some((url) => url.startsWith('/api/v1/triage'))).toBe(true);
    expect(urls.some((url) => url.startsWith('/api/v1/events'))).toBe(true);
  });

  it('shows a graceful Disabled state when events.mode is off', async () => {
    installFetchMock({ handler: pulseHandler(eventsDisabledFixture) });
    renderApp('/');

    expect(await screen.findByText('Disabled')).toBeInTheDocument();
    expect(screen.getByText('events.mode = off')).toBeInTheDocument();
    expect(await screen.findByText('Unanswered community post')).toBeInTheDocument();
  });

  it('switches org scope via the persistent Org Switcher and updates API queries', async () => {
    const fetchMock = installFetchMock({ handler: pulseHandler() });
    renderApp('/');

    await screen.findByText('Active Contributors');
    await screen.findByText('Unanswered community post');
    const switcher = screen.getByTestId('org-switcher');
    fireEvent.click(within(switcher).getByRole('button'));
    fireEvent.click(await screen.findByRole('menuitemradio', { name: /acme-core/ }));

    await waitFor(() => {
      expect(
        fetchUrls(fetchMock).some((url) => url.startsWith('/api/v1/stats/pulse?org=acme-core')),
      ).toBe(true);
    });
    expect(within(switcher).getByTestId('active-commit-badge')).toHaveTextContent(
      'acme-core/.osdi @ a1b2c3d',
    );
    expect(window.localStorage.getItem('osdi.selectedOrg')).toBe('acme-core');
  });

  it('renders an error state with retry when pulse API fails', async () => {
    installFetchMock({
      handler: (url) => {
        if (url.pathname === '/api/v1/stats/pulse') {
          return jsonResponse({ error: 'boom' }, 500);
        }
        return pulseHandler()(url);
      },
    });
    renderApp('/');
    expect(await screen.findByText('Unable to load pulse statistics')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Retry/i })).toBeInTheDocument();
  });
});
