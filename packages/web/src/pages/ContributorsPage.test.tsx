import { screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { contributorsFixture, contributorsReplyFixture, metaFixture } from '../test/fixtures';
import { installFetchMock, renderApp } from '../test/utils';

function contributorsHandler(payload: unknown) {
  return (url: URL) => {
    if (url.pathname === '/api/v1/meta') return metaFixture;
    if (url.pathname === '/api/v1/contributors') return payload;
    return undefined;
  };
}

describe('ContributorsPage', () => {
  it('renders legacy Issues and Q&A counts without NaN or undefined when new fields are omitted', async () => {
    installFetchMock({ handler: contributorsHandler(contributorsFixture) });
    const { container } = renderApp('/contributors');

    expect(await screen.findByText('@alice')).toBeInTheDocument();
    expect(screen.getByTestId('metric-issues-alice')).toHaveTextContent('1');
    expect(screen.getByTestId('metric-qa-alice')).toHaveTextContent('1');
    expect(container.textContent).not.toMatch(/NaN|undefined/);
  });

  it('uses unified Issues and community reply totals with breakdown tooltips, alongside legacy rows', async () => {
    installFetchMock({ handler: contributorsHandler(contributorsReplyFixture) });
    const { container } = renderApp('/contributors');

    expect(await screen.findByText('@bob')).toBeInTheDocument();

    // alice: issues 12 opened + 8 replied = 20; community_replied 14 with discussions_answered 0.
    expect(screen.getByTestId('metric-issues-alice')).toHaveTextContent('20');
    expect(screen.getByTestId('metric-qa-alice')).toHaveTextContent('14');
    expect(screen.getByTestId('metric-issues-alice').parentElement).toHaveAttribute(
      'title',
      '12 opened · 8 helped',
    );
    expect(screen.getByTestId('metric-qa-alice').parentElement).toHaveAttribute(
      'title',
      '14 community replies · 0 accepted',
    );

    // bob: legacy payload omitting the new fields still renders opened/answered counts.
    expect(screen.getByTestId('metric-issues-bob')).toHaveTextContent('4');
    expect(screen.getByTestId('metric-qa-bob')).toHaveTextContent('3');
    expect(container.textContent).not.toMatch(/NaN|undefined/);
  });

  it('renders unified counts with Chinese labels and tooltips', async () => {
    window.localStorage.setItem('osdi-locale', 'zh');
    installFetchMock({ handler: contributorsHandler(contributorsReplyFixture) });
    renderApp('/contributors');

    expect(await screen.findByText('@alice')).toBeInTheDocument();
    expect(screen.getByTestId('metric-issues-alice')).toHaveTextContent('20');
    expect(screen.getByTestId('metric-qa-alice')).toHaveTextContent('14');
    expect(screen.getByTestId('metric-issues-alice').parentElement).toHaveAttribute(
      'title',
      '发起 12 · 协助 8',
    );
    expect(screen.getByTestId('metric-qa-alice').parentElement).toHaveAttribute(
      'title',
      '社区答疑 14 次 · 采纳 0 个',
    );
  });
});
