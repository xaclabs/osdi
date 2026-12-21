import { fireEvent, screen, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { contributorsFixture, healthFixture, metaFixture, orgFixture } from '../test/fixtures';
import { fetchUrls, installFetchMock, renderApp } from '../test/utils';

describe('Governance, Contributors, and Status pages', () => {
  it('renders the Governance org structure from synced .osdi config and switches orgs', async () => {
    const fetchMock = installFetchMock({
      handler: (url) => {
        if (url.pathname === '/api/v1/meta') return metaFixture;
        if (url.pathname === '/api/v1/orgs/acme-core') return orgFixture;
        if (url.pathname === '/api/v1/orgs/acme-labs') {
          return { ...orgFixture, github_org: 'acme-labs', commit_sha: 'feedface1234' };
        }
        return undefined;
      },
    });
    renderApp('/governance');

    expect(
      await screen.findByRole('heading', { name: 'Organization Structure' }),
    ).toBeInTheDocument();
    expect(await screen.findByText('Acme Core')).toBeInTheDocument();
    expect(screen.getByText('Developer experience and docs')).toBeInTheDocument();
    expect(screen.getAllByText('sig-dx').length).toBeGreaterThan(0);
    expect(screen.getAllByText('Alice Chen').length).toBeGreaterThan(0);
    expect(screen.getByText('acme-core/engine')).toBeInTheDocument();
    expect(screen.getByText('runtime')).toBeInTheDocument();
    expect(screen.getAllByText('bug').length).toBeGreaterThan(0);
    expect(screen.getByText('maintain')).toBeInTheDocument();
    expect(screen.getByText('help-and-feedback')).toBeInTheDocument();
    expect(screen.getByText('900')).toBeInTheDocument();
    expect(screen.getByText('sig-dx · sig')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /acme-labs/ }));
    await waitFor(() => {
      expect(fetchUrls(fetchMock)).toContain('/api/v1/orgs/acme-labs');
    });
  });

  it('defaults Governance to the first org with a pushed commit_sha instead of unpushed orgs[0]', async () => {
    const metaWithUnpushedFirst = {
      ...metaFixture,
      orgs: [
        { github_org: 'acme-labs', commit_sha: null, pushed_at: null },
        {
          github_org: 'acme-core',
          commit_sha: 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678',
          pushed_at: 1,
        },
      ],
    };
    const fetchMock = installFetchMock({
      handler: (url) => {
        if (url.pathname === '/api/v1/meta') return metaWithUnpushedFirst;
        if (url.pathname === '/api/v1/orgs/acme-core') return orgFixture;
        if (url.pathname === '/api/v1/orgs/acme-labs') {
          return { ...orgFixture, github_org: 'acme-labs' };
        }
        return undefined;
      },
    });
    renderApp('/governance');

    expect(
      await screen.findByRole('heading', { name: 'Organization Structure' }),
    ).toBeInTheDocument();
    expect(await screen.findByText('Acme Core')).toBeInTheDocument();
    expect(fetchUrls(fetchMock)).toContain('/api/v1/orgs/acme-core');
    expect(fetchUrls(fetchMock)).not.toContain('/api/v1/orgs/acme-labs');
  });

  it('localizes role badges and team privacy labels in Chinese', async () => {
    window.localStorage.setItem('osdi-locale', 'zh');
    installFetchMock({
      handler: (url) => {
        if (url.pathname === '/api/v1/meta') return metaFixture;
        if (url.pathname === '/api/v1/orgs/acme-core') return orgFixture;
        return undefined;
      },
    });
    renderApp('/governance');

    expect(await screen.findByRole('heading', { name: '组织结构' })).toBeInTheDocument();
    expect(await screen.findByText('Acme Core')).toBeInTheDocument();
    expect(screen.getAllByText(/所有者/).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/成员/).length).toBeGreaterThan(0);
    expect(screen.getByText(/team:sig-dx · 封闭/)).toBeInTheDocument();
  });

  it('renders the contributor directory with links to proof pages and filters', async () => {
    const fetchMock = installFetchMock({
      handler: (url) => {
        if (url.pathname === '/api/v1/meta') return metaFixture;
        if (url.pathname === '/api/v1/contributors') return contributorsFixture;
        return undefined;
      },
    });
    renderApp('/contributors');

    expect(
      await screen.findByRole('heading', { name: 'Contributor Directory' }),
    ).toBeInTheDocument();
    expect(await screen.findByText('@alice')).toBeInTheDocument();
    const profileLink = screen.getByRole('link', { name: /@alice/ });
    expect(profileLink).toHaveAttribute('href', '/c/alice');

    fireEvent.change(screen.getByLabelText('Search contributors by login'), {
      target: { value: 'ali' },
    });
    await waitFor(
      () => {
        expect(
          fetchUrls(fetchMock).some(
            (url) => url.startsWith('/api/v1/contributors') && url.includes('q=ali'),
          ),
        ).toBe(true);
      },
      { timeout: 2000 },
    );

    fireEvent.change(screen.getByLabelText('Org'), { target: { value: 'acme-labs' } });
    await waitFor(() => {
      expect(
        fetchUrls(fetchMock).some(
          (url) => url.startsWith('/api/v1/contributors') && url.includes('org=acme-labs'),
        ),
      ).toBe(true);
    });
  });

  it('renders the system transparency status page with watermarks and sync errors', async () => {
    installFetchMock({
      handler: (url) => {
        if (url.pathname === '/api/v1/meta') return metaFixture;
        if (url.pathname === '/api/v1/health') return healthFixture;
        return undefined;
      },
    });
    renderApp('/status');

    expect(await screen.findByRole('heading', { name: 'System Transparency' })).toBeInTheDocument();
    expect(await screen.findByText('Degraded — 1 sync task reporting errors')).toBeInTheDocument();
    expect(screen.getByText('discord:active:900')).toBeInTheDocument();
    expect(screen.getAllByText('discord:channel:200').length).toBeGreaterThan(0);
    expect(screen.getByText('cursor: 1234567890')).toBeInTheDocument();
    expect(screen.getByText('Discord 429 rate limited')).toBeInTheDocument();
    expect(screen.getByText('a1b2c3d4e5')).toBeInTheDocument();
    expect(screen.getByText('Webhook Liveness')).toBeInTheDocument();
    expect(screen.getByText(/D1:/)).toBeInTheDocument();
    expect(screen.getByText(/Awaiting first \.osdi sync/)).toBeInTheDocument();
    expect(screen.getByText('acme-labs')).toBeInTheDocument();
  });
});
