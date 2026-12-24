import { screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { healthFixture, metaFixture } from '../test/fixtures';
import { installFetchMock, renderApp } from '../test/utils';

function mockStatusHealth(webhookLastReceivedAt: number | null) {
  return installFetchMock({
    handler: (url) => {
      switch (url.pathname) {
        case '/api/v1/meta':
          return metaFixture;
        case '/api/v1/health':
          return { ...healthFixture, webhook_last_received_at: webhookLastReceivedAt };
        default:
          return undefined;
      }
    },
  });
}

describe('StatusPage webhook status', () => {
  it('shows Live when a webhook was received within the last 15 minutes', async () => {
    mockStatusHealth(Date.now() - 60_000);
    renderApp('/status');

    expect(await screen.findByRole('heading', { name: 'System Transparency' })).toBeInTheDocument();
    expect(await screen.findAllByText('Live')).not.toHaveLength(0);
    expect(screen.queryByText('Quiet')).not.toBeInTheDocument();
    expect(screen.queryByText('Never received')).not.toBeInTheDocument();
  });

  it('shows a calm neutral Quiet status when the last webhook is older than 15 minutes', async () => {
    mockStatusHealth(Date.now() - 20 * 60_000);
    renderApp('/status');

    expect(await screen.findByRole('heading', { name: 'System Transparency' })).toBeInTheDocument();
    expect(await screen.findAllByText('Quiet')).not.toHaveLength(0);
    expect(screen.queryByText('Live')).not.toBeInTheDocument();
    expect(screen.queryByText('Delayed')).not.toBeInTheDocument();
    expect(screen.queryByText('Stale')).not.toBeInTheDocument();
  });

  it('shows Never received when no webhook has ever arrived', async () => {
    mockStatusHealth(null);
    renderApp('/status');

    expect(await screen.findByRole('heading', { name: 'System Transparency' })).toBeInTheDocument();
    expect(await screen.findAllByText('Never received')).not.toHaveLength(0);
    expect(screen.queryByText('Quiet')).not.toBeInTheDocument();
  });
});
