import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { LocaleProvider } from '../i18n/LocaleContext';
import { contributorDetailFixture, contributorReplyTotalsFixture } from '../test/fixtures';
import { ContributorRadar } from './ContributorRadar';

function renderRadar(totals: Parameters<typeof ContributorRadar>[0]['totals']) {
  return render(
    <LocaleProvider>
      <ContributorRadar totals={totals} />
    </LocaleProvider>,
  );
}

describe('ContributorRadar', () => {
  it('renders legacy totals identically when reply/post fields are omitted', () => {
    const { container } = renderRadar(contributorDetailFixture.totals);

    expect(screen.getByTestId('radar-axis-triage')).toHaveTextContent('1');
    expect(screen.getByTestId('radar-value-triage')).toHaveTextContent('1');
    expect(screen.getByTestId('radar-detail-triage')).toHaveTextContent('1 issues opened');
    expect(screen.getByTestId('radar-secondary-triage')).toHaveTextContent('1 discussions');

    expect(screen.getByTestId('radar-axis-qa')).toHaveTextContent('1');
    expect(screen.getByTestId('radar-value-qa')).toHaveTextContent('1');
    expect(screen.getByTestId('radar-detail-qa')).toHaveTextContent('1 answers');
    expect(screen.getByTestId('radar-secondary-qa')).toHaveTextContent('1 discussions opened');

    expect(container.textContent).not.toMatch(/NaN|undefined/);
  });

  it('surfaces opened + helped issues and total community replies including unresolved Discord replies', () => {
    const { container } = renderRadar(contributorReplyTotalsFixture);

    expect(screen.getByTestId('radar-axis-triage')).toHaveTextContent('20');
    expect(screen.getByTestId('radar-value-triage')).toHaveTextContent('20');
    expect(screen.getByTestId('radar-detail-triage')).toHaveTextContent('12 opened · 8 helped');
    expect(screen.getByTestId('radar-secondary-triage')).toHaveTextContent('5 community threads');

    // discussions_answered is 0, but 14 community replies across Discussions + Discord count.
    expect(screen.getByTestId('radar-axis-qa')).toHaveTextContent('14');
    expect(screen.getByTestId('radar-value-qa')).toHaveTextContent('14');
    expect(screen.getByTestId('radar-detail-qa')).toHaveTextContent('14 community replies');
    expect(screen.getByTestId('radar-secondary-qa')).toHaveTextContent(
      '5 community threads opened',
    );

    expect(container.textContent).not.toMatch(/NaN|undefined/);
  });

  it('shows accepted count alongside total replies when community_replied exceeds discussions_answered', () => {
    renderRadar({
      ...contributorReplyTotalsFixture,
      discussions_answered: 3,
      community_replied: 14,
    });

    expect(screen.getByTestId('radar-value-qa')).toHaveTextContent('14');
    expect(screen.getByTestId('radar-detail-qa')).toHaveTextContent('14 replies (3 accepted)');
  });

  it('localizes reply-aware radar copy in Chinese', () => {
    window.localStorage.setItem('osdi-locale', 'zh');
    renderRadar({
      ...contributorReplyTotalsFixture,
      discussions_answered: 3,
      community_replied: 14,
    });

    expect(screen.getByTestId('radar-detail-triage')).toHaveTextContent('发起 12 · 协助 8');
    expect(screen.getByTestId('radar-secondary-triage')).toHaveTextContent('5 个社区主题');
    expect(screen.getByTestId('radar-detail-qa')).toHaveTextContent('14 次社区答疑（3 已采纳）');
    expect(screen.getByTestId('radar-secondary-qa')).toHaveTextContent('发起 5 个社区主题');
  });
});
