import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { createSignedProof } from '../test/crypto';
import {
  contributorDetailFixture,
  contributorReplyDetailFixture,
  contributorReplyOrgsFixture,
  contributorReplyTotalsFixture,
  metaFixture,
  orgFixture,
  proofBaseFixture,
} from '../test/fixtures';
import { fetchUrls, installFetchMock, jsonResponse, renderApp } from '../test/utils';

function proofPageHandler(options: {
  proof: unknown;
  publicJwk: JsonWebKey | unknown;
  detail?: unknown;
  login?: string;
}) {
  const login = options.login ?? 'alice';
  return (url: URL) => {
    switch (url.pathname) {
      case '/api/v1/meta':
        return metaFixture;
      case `/api/v1/contributors/${login}`:
        return options.detail ?? contributorDetailFixture;
      case '/api/v1/orgs/acme-core':
        return orgFixture;
      case `/c/${login}/proof.json`:
        return options.proof;
      case '/.well-known/osdi-pubkey.json':
        return options.publicJwk;
      default:
        return undefined;
    }
  };
}

describe('Contributor proof page /c/:login', () => {
  it('renders the hero credential card, derives highlights, shows evidence tabs, and verifies the Ed25519 proof in-browser', async () => {
    const { proof, publicJwk } = await createSignedProof(proofBaseFixture());
    installFetchMock({ handler: proofPageHandler({ proof, publicJwk }) });
    renderApp('/c/alice');

    expect(await screen.findByRole('heading', { level: 1, name: '@alice' })).toBeInTheDocument();
    expect(await screen.findByText('Alice Chen')).toBeInTheDocument();
    expect(screen.getByText(/Issued from live public records of acme-core/i)).toBeInTheDocument();
    expect(screen.getByTestId('contribution-radar')).toBeInTheDocument();

    // Hero live SVG card stage + Light/Dark preview toggle
    const card = await screen.findByTestId('proof-card-image');
    expect(card).toHaveAttribute('src', '/c/alice/card.svg');
    expect(card).toHaveClass('w-full', 'h-auto', 'block');
    const lightButton = screen.getByTestId('proof-card-theme-light');
    const darkButton = screen.getByTestId('proof-card-theme-dark');
    expect(lightButton).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(darkButton);
    expect(screen.getByTestId('proof-card-image')).toHaveAttribute(
      'src',
      '/c/alice/card.svg?theme=dark',
    );
    expect(darkButton).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(lightButton);
    expect(screen.getByTestId('proof-card-image')).toHaveAttribute('src', '/c/alice/card.svg');

    // Official role badges, identity badges, and auto-derived highlights
    const roleBadges = screen.getByTestId('contributor-role-badges');
    expect(within(roleBadges).getByText(/SIG lead/i)).toBeInTheDocument();
    expect(roleBadges).toHaveTextContent('sig:sig-dx @ acme-core');
    expect(roleBadges).toHaveTextContent('owner');
    expect(screen.getByTestId('contributor-identity-badges')).toHaveTextContent('discord:987');

    const highlights = screen.getByTestId('proof-highlights');
    expect(within(highlights).getByText('Code Contributor')).toBeInTheDocument();
    expect(within(highlights).getByText('Code Reviewer')).toBeInTheDocument();
    expect(within(highlights).getByText('Community Helper')).toBeInTheDocument();
    expect(within(highlights).getByText('Issue Triage')).toBeInTheDocument();
    expect(within(highlights).getByText('Org Owner · acme-core')).toBeInTheDocument();
    expect(within(highlights).getByText('acme-core/engine')).toBeInTheDocument();

    // Verifiable evidence tabs link directly to public source records
    const facts = screen.getByTestId('verifiable-facts');
    expect(within(facts).getByRole('link', { name: /Pending review PR/i })).toHaveAttribute(
      'href',
      'https://github.com/acme-core/engine/pull/3',
    );
    fireEvent.click(screen.getByTestId('evidence-tab-threads'));
    expect(screen.getByTestId('evidence-tab-threads')).toHaveAttribute('aria-selected', 'true');
    expect(within(facts).getByRole('link', { name: /Unlabeled issue/i })).toHaveAttribute(
      'href',
      'https://github.com/acme-core/engine/issues/1',
    );
    fireEvent.click(screen.getByTestId('evidence-tab-comments'));
    expect(screen.getByTestId('evidence-tab-comments')).toHaveAttribute('aria-selected', 'true');
    expect(
      within(facts).getByRole('link', { name: /Context comment with reproduction steps/i }),
    ).toHaveAttribute('href', 'https://github.com/acme-core/engine/issues/1#issuecomment-1');

    // Real Ed25519 verification passes and displays the verified seal
    await waitFor(() => {
      expect(screen.getByTestId('proof-verification-label')).toHaveTextContent(
        'Verified in browser',
      );
    });
    const seal = screen.getByTestId('proof-verification-badge');
    expect(seal).toHaveClass('border-emerald-500/35');

    // Clicking the seal opens the Verify Modal with Ed25519 details and raw proof.json
    fireEvent.click(seal);
    const verifyDialog = screen.getByRole('dialog', {
      name: 'Cryptographic Proof Verification',
    });
    expect(verifyDialog).toHaveAttribute('aria-modal', 'true');
    expect(within(verifyDialog).getByTestId('proof-verification-modal-label')).toHaveTextContent(
      'Verified by Org Ed25519 Key',
    );
    expect(within(verifyDialog).getByText('Ed25519')).toBeInTheDocument();
    expect(within(verifyDialog).getByText(/JSON sorted keys/)).toBeInTheDocument();
    expect(within(verifyDialog).getByText('json-canonical')).toBeInTheDocument();
    expect(within(verifyDialog).getByText('osdi.contributor_proof v1')).toBeInTheDocument();
    expect(within(verifyDialog).getByTestId('verify-proof-json')).toHaveTextContent(
      'osdi.contributor_proof',
    );
    expect(within(verifyDialog).getByTestId('verify-proof-json')).toHaveTextContent(
      String(proof.signature),
    );
    expect(within(verifyDialog).getByRole('button', { name: /Re-verify/i })).toBeEnabled();
    expect(within(verifyDialog).getAllByText(/proof\.json/).length).toBeGreaterThan(0);

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(
      screen.queryByRole('dialog', { name: 'Cryptographic Proof Verification' }),
    ).not.toBeInTheDocument();

    // Secondary CTA also opens the Verify Modal
    fireEvent.click(screen.getByRole('button', { name: 'Verify Signature' }));
    expect(
      screen.getByRole('dialog', { name: 'Cryptographic Proof Verification' }),
    ).toBeInTheDocument();
  });

  it('opens the Share & Embed modal with public URL, adaptive picture snippet, social links, and downloads', async () => {
    const { proof, publicJwk } = await createSignedProof(proofBaseFixture());
    const clipboardWrite = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: clipboardWrite },
      configurable: true,
    });
    installFetchMock({ handler: proofPageHandler({ proof, publicJwk }) });
    renderApp('/c/alice');

    await screen.findByTestId('proof-card-image');
    fireEvent.click(await screen.findByRole('button', { name: 'Share & Embed' }));

    const dialog = screen.getByRole('dialog', { name: 'Share & Embed Credential' });
    expect(dialog).toHaveAttribute('aria-modal', 'true');

    // Public Link tab
    const publicUrl = screen.getByTestId('share-public-url');
    expect(publicUrl).toHaveValue('https://osdi.test/c/alice');
    const xLink = screen.getByTestId('share-x');
    expect(xLink.getAttribute('href')).toBe(
      `https://twitter.com/intent/tweet?text=${encodeURIComponent('OSDI contributor credential for @alice')}&url=${encodeURIComponent('https://osdi.test/c/alice')}`,
    );
    const linkedInLink = screen.getByTestId('share-linkedin');
    expect(linkedInLink).toHaveAttribute(
      'href',
      `https://www.linkedin.com/sharing/share-offsite/?url=${encodeURIComponent('https://osdi.test/c/alice')}`,
    );

    fireEvent.click(screen.getByTestId('share-copy-link'));
    await waitFor(() => expect(clipboardWrite).toHaveBeenCalledWith('https://osdi.test/c/alice'));
    expect(await screen.findByRole('button', { name: /Copied!/i })).toBeInTheDocument();

    // GitHub README Embed tab, default Auto (Light + Dark) <picture> snippet
    fireEvent.click(screen.getByTestId('share-tab-embed'));
    expect(screen.getByTestId('embed-mode-auto')).toHaveAttribute('aria-pressed', 'true');
    const snippet = screen.getByTestId('readme-badge-snippet');
    const autoSnippet = `<a href="https://osdi.test/c/alice">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://osdi.test/c/alice/card.svg?theme=dark" />
    <source media="(prefers-color-scheme: light)" srcset="https://osdi.test/c/alice/card.svg" />
    <img alt="OSDI Contributor Credential for alice" src="https://osdi.test/c/alice/card.svg" />
  </picture>
</a>`;
    expect(snippet.textContent).toBe(autoSnippet);

    fireEvent.click(screen.getByTestId('embed-mode-light'));
    expect(screen.getByTestId('readme-badge-snippet').textContent).toBe(
      '[![OSDI Contributor](https://osdi.test/c/alice/card.svg)](https://osdi.test/c/alice)',
    );
    fireEvent.click(screen.getByTestId('embed-mode-dark'));
    expect(screen.getByTestId('readme-badge-snippet').textContent).toBe(
      '[![OSDI Contributor](https://osdi.test/c/alice/card.svg?theme=dark)](https://osdi.test/c/alice)',
    );
    fireEvent.click(screen.getByTestId('embed-mode-auto'));

    fireEvent.click(screen.getByTestId('share-copy-snippet'));
    await waitFor(() => expect(clipboardWrite).toHaveBeenLastCalledWith(autoSnippet));

    // Download Assets tab
    fireEvent.click(screen.getByTestId('share-tab-download'));
    const lightDownload = screen.getByTestId('share-download-light');
    expect(lightDownload).toHaveAttribute('href', '/c/alice/card.svg');
    expect(lightDownload).toHaveAttribute('download', 'alice-card.svg');
    const darkDownload = screen.getByTestId('share-download-dark');
    expect(darkDownload).toHaveAttribute('href', '/c/alice/card.svg?theme=dark');
    expect(darkDownload).toHaveAttribute('download', 'alice-card-dark.svg');
    const proofDownload = screen.getByTestId('share-download-proof');
    expect(proofDownload).toHaveAttribute('href', '/c/alice/proof.json');
    expect(proofDownload).toHaveAttribute('download', 'alice-proof.json');
    expect(screen.getAllByRole('link', { name: /Download proof\.json/i }).length).toBeGreaterThan(
      0,
    );

    // Backdrop closes the modal
    fireEvent.click(screen.getByTestId('share-modal-backdrop'));
    expect(
      screen.queryByRole('dialog', { name: 'Share & Embed Credential' }),
    ).not.toBeInTheDocument();
  });

  it('displays Invalid signature when the signed proof payload was tampered with', async () => {
    const { proof, publicJwk } = await createSignedProof(proofBaseFixture());
    const tampered = {
      ...proof,
      stats: {
        ...(proof.stats as Record<string, unknown>),
        prs_merged: 9999,
      },
    };

    installFetchMock({ handler: proofPageHandler({ proof: tampered, publicJwk }) });
    renderApp('/c/alice');

    await waitFor(() => {
      expect(screen.getByTestId('proof-verification-label')).toHaveTextContent(
        /Invalid signature/i,
      );
    });
    const badge = screen.getByTestId('proof-verification-badge');
    expect(badge).toHaveClass('border-rose-500/35');

    fireEvent.click(badge);
    expect(screen.getByTestId('proof-verification-detail')).toHaveTextContent(
      /Signature does not match/i,
    );
  });

  it('shows an amber retryable network error seal when proof fetching is rejected', async () => {
    const { proof, publicJwk } = await createSignedProof(proofBaseFixture());
    installFetchMock({
      handler: (url: URL) => {
        if (
          url.pathname === '/c/alice/proof.json' ||
          url.pathname === '/.well-known/osdi-pubkey.json'
        ) {
          throw new TypeError('network offline');
        }
        return proofPageHandler({ proof, publicJwk })(url);
      },
    });
    renderApp('/c/alice');

    await waitFor(() => {
      expect(screen.getByTestId('proof-verification-label')).toHaveTextContent(/Network error/i);
    });
    const badge = screen.getByTestId('proof-verification-badge');
    expect(badge).toHaveClass('border-amber-500/35');

    fireEvent.click(badge);
    expect(screen.getByTestId('proof-verification-detail')).toHaveTextContent(/Re-verify/i);
    expect(screen.getByRole('button', { name: /Re-verify/i })).toBeEnabled();
  });

  it('passes the selected org filter to the contributor detail query', async () => {
    const { proof, publicJwk } = await createSignedProof(proofBaseFixture());
    const fetchMock = installFetchMock({ handler: proofPageHandler({ proof, publicJwk }) });
    renderApp('/c/alice?org=acme-core');

    await screen.findByRole('heading', { level: 1, name: '@alice' });
    await waitFor(() => {
      expect(
        fetchUrls(fetchMock).some(
          (url) => url.startsWith('/api/v1/contributors/alice') && url.includes('org=acme-core'),
        ),
      ).toBe(true);
    });
  });

  it('shows a not-found state for unknown contributors without fetching proofs', async () => {
    const fetchMock = installFetchMock({
      handler: proofPageHandler({
        proof: {},
        publicJwk: {},
        login: 'nobody',
        detail: jsonResponse({ error: 'contributor_not_found' }, 404),
      }),
    });
    renderApp('/c/nobody');

    expect(await screen.findByText('Contributor @nobody not found')).toBeInTheDocument();
    const urls = fetchUrls(fetchMock);
    expect(urls.some((url) => url.startsWith('/c/nobody/proof.json'))).toBe(false);
    expect(urls).not.toContain('/.well-known/osdi-pubkey.json');
  });

  it('renders legacy stats identically without reply breakdown chrome when optional fields are omitted', async () => {
    const { proof, publicJwk } = await createSignedProof(proofBaseFixture());
    installFetchMock({ handler: proofPageHandler({ proof, publicJwk }) });
    renderApp('/c/alice');

    expect(await screen.findByTestId('proof-summary')).toHaveTextContent(
      'Total PRs 3 · Reviews 4 · Issues 1 · Q&A 1',
    );
    expect(screen.queryByTestId('proof-summary-breakdown')).not.toBeInTheDocument();

    expect(screen.getByTestId('proof-kpi-issues-value')).toHaveTextContent('1');
    expect(screen.getByTestId('proof-kpi-qa-value')).toHaveTextContent('1');
    expect(screen.getByTestId('proof-kpi-issues')).toHaveTextContent('Threads & Issues');
    expect(screen.getByTestId('proof-kpi-issues')).not.toHaveTextContent(/helped/);
    expect(screen.getByTestId('proof-kpi-qa')).toHaveTextContent('Issues / Q&A');

    expect(screen.getByTestId('radar-value-triage')).toHaveTextContent('1');
    expect(screen.getByTestId('radar-detail-triage')).toHaveTextContent('1 issues opened');
    expect(screen.getByTestId('radar-value-qa')).toHaveTextContent('1');
    expect(screen.getByTestId('radar-detail-qa')).toHaveTextContent('1 answers');

    expect(screen.getByTestId('org-issues-acme-core')).toHaveTextContent('1');
    expect(screen.getByTestId('org-qa-acme-core')).toHaveTextContent('1');
    expect(document.body.textContent).not.toMatch(/NaN|undefined/);
  });

  it('updates radar, KPI cards, summary, highlights, and per-org table with reply/community metrics', async () => {
    const base = proofBaseFixture();
    const { proof, publicJwk } = await createSignedProof({
      ...base,
      stats: {
        ...contributorReplyTotalsFixture,
        first_seen_at: contributorReplyDetailFixture.first_seen_at,
        last_active_at: contributorReplyDetailFixture.last_active_at,
      },
      orgs: contributorReplyOrgsFixture,
    });

    installFetchMock({
      handler: (url) => {
        if (url.pathname === '/api/v1/orgs/acme-labs') {
          return { ...orgFixture, github_org: 'acme-labs' };
        }
        return proofPageHandler({
          proof,
          publicJwk,
          detail: contributorReplyDetailFixture,
        })(url);
      },
    });
    renderApp('/c/alice');

    expect(await screen.findByTestId('proof-summary')).toBeInTheDocument();

    // 4-axis radar uses opened + helped issues (12 + 8 = 20) and total community replies (14).
    expect(screen.getByTestId('radar-value-triage')).toHaveTextContent('20');
    expect(screen.getByTestId('radar-axis-triage')).toHaveTextContent('20');
    expect(screen.getByTestId('radar-detail-triage')).toHaveTextContent('12 opened · 8 helped');
    expect(screen.getByTestId('radar-secondary-triage')).toHaveTextContent('5 community threads');

    expect(screen.getByTestId('radar-value-qa')).toHaveTextContent('14');
    expect(screen.getByTestId('radar-axis-qa')).toHaveTextContent('14');
    expect(screen.getByTestId('radar-detail-qa')).toHaveTextContent('14 community replies');
    expect(screen.getByTestId('radar-secondary-qa')).toHaveTextContent(
      '5 community threads opened',
    );

    // KPI cards keep existing labels while showing unified totals and subtle hints.
    expect(screen.getByTestId('proof-kpi-issues-value')).toHaveTextContent('20');
    expect(screen.getByTestId('proof-kpi-issues')).toHaveTextContent('Threads & Issues');
    expect(screen.getByTestId('proof-kpi-issues')).toHaveTextContent('12 opened · 8 helped');

    expect(screen.getByTestId('proof-kpi-qa-value')).toHaveTextContent('14');
    expect(screen.getByTestId('proof-kpi-qa')).toHaveTextContent('Issues / Q&A');
    expect(screen.getByTestId('proof-kpi-qa')).toHaveTextContent('0 accepted');

    // Highlight summary uses unified totals plus a compact breakdown line.
    expect(screen.getByTestId('proof-summary')).toHaveTextContent(
      'Total PRs 9 · Reviews 6 · Issues 20 · Q&A 14',
    );
    expect(screen.getByTestId('proof-summary-breakdown')).toHaveTextContent(
      'Issues: 12 opened + 8 helped · Community: 5 opened + 14 replied',
    );

    // Highlight chips derive from unified totals even with discussions_answered === 0.
    const highlights = screen.getByTestId('proof-highlights');
    expect(within(highlights).getByText('Community Helper')).toBeInTheDocument();
    expect(within(highlights).getByText('Issue Triage')).toBeInTheDocument();

    // Per-org breakdown uses each org's own unified metrics.
    expect(screen.getByTestId('org-issues-acme-core')).toHaveTextContent('12');
    expect(screen.getByTestId('org-qa-acme-core')).toHaveTextContent('9');
    expect(screen.getByTestId('org-issues-acme-core')).toHaveAttribute(
      'title',
      '7 opened · 5 helped',
    );
    expect(screen.getByTestId('org-qa-acme-core')).toHaveAttribute(
      'title',
      '9 community replies · 0 accepted',
    );
    expect(screen.getByTestId('org-issues-acme-labs')).toHaveTextContent('8');
    expect(screen.getByTestId('org-qa-acme-labs')).toHaveTextContent('5');

    expect(document.body.textContent).not.toMatch(/NaN|undefined/);

    await waitFor(() => {
      expect(screen.getByTestId('proof-verification-label')).toHaveTextContent(
        'Verified in browser',
      );
    });
  });

  it('localizes reply-aware summary and radar metrics in Chinese', async () => {
    window.localStorage.setItem('osdi-locale', 'zh');
    const base = proofBaseFixture();
    const { proof, publicJwk } = await createSignedProof({
      ...base,
      stats: {
        ...contributorReplyTotalsFixture,
        first_seen_at: contributorReplyDetailFixture.first_seen_at,
        last_active_at: contributorReplyDetailFixture.last_active_at,
      },
    });

    installFetchMock({
      handler: proofPageHandler({
        proof,
        publicJwk,
        detail: {
          ...contributorReplyDetailFixture,
          orgs: [contributorReplyOrgsFixture[0]],
        },
      }),
    });
    renderApp('/c/alice');

    expect(await screen.findByTestId('radar-detail-triage')).toHaveTextContent('发起 12 · 协助 8');
    expect(screen.getByTestId('radar-detail-qa')).toHaveTextContent('14 次社区答疑');
    expect(screen.getByTestId('proof-summary')).toHaveTextContent(
      '累计 PR 9 · 评审 6 · Issue 20 · 问答 14',
    );
    expect(screen.getByTestId('proof-summary-breakdown')).toHaveTextContent(
      'Issue：发起 12 + 协助 8 · 社区：发起 5 + 答疑 14',
    );
    expect(screen.getByTestId('proof-kpi-issues-value')).toHaveTextContent('20');
    expect(screen.getByTestId('proof-kpi-qa-value')).toHaveTextContent('14');
    expect(document.body.textContent).not.toMatch(/NaN|undefined/);
  });
});
