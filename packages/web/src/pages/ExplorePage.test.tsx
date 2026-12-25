import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { Thread, ThreadComment } from '../lib/types';
import {
  contextFor,
  issueThread,
  metaFixture,
  prThread,
  sigDxGroup,
  threadsFixture,
} from '../test/fixtures';
import { fetchUrls, installFetchMock, jsonResponse, renderApp } from '../test/utils';

function exploreHandler(url: URL) {
  switch (url.pathname) {
    case '/api/v1/meta':
      return metaFixture;
    case '/api/v1/threads':
      return threadsFixture;
    case '/api/v1/context': {
      const uri = url.searchParams.get('uri') ?? '';
      const context = contextFor(uri);
      return context ?? jsonResponse({ error: 'thread_not_found' }, 404);
    }
    default:
      return undefined;
  }
}

describe('Explore page', () => {
  it('lists threads and applies full-text, kind, label, author, and org filters', async () => {
    const fetchMock = installFetchMock({ handler: exploreHandler });
    renderApp('/explore');

    expect(await screen.findByRole('heading', { name: 'Explore Discussions' })).toBeInTheDocument();
    expect(await screen.findByText('Unanswered community post')).toBeInTheDocument();
    expect(screen.getByText('Unlabeled issue')).toBeInTheDocument();
    expect(screen.getByText('Pending review PR')).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Kind'), { target: { value: 'issue' } });
    await waitFor(() => {
      expect(
        fetchUrls(fetchMock).some(
          (url) => url.startsWith('/api/v1/threads') && url.includes('kind=issue'),
        ),
      ).toBe(true);
    });

    fireEvent.change(screen.getByLabelText('State'), { target: { value: 'open' } });
    fireEvent.change(screen.getByLabelText('Label'), { target: { value: 'bug' } });
    fireEvent.change(screen.getByLabelText('Author'), { target: { value: 'alice' } });
    fireEvent.change(screen.getByLabelText('Full-text search query'), {
      target: { value: 'queue' },
    });

    await waitFor(
      () => {
        const urls = fetchUrls(fetchMock);
        expect(
          urls.some((url) => url.includes('/api/v1/threads') && url.includes('state=open')),
        ).toBe(true);
        expect(
          urls.some((url) => url.includes('/api/v1/threads') && url.includes('label=bug')),
        ).toBe(true);
        expect(
          urls.some((url) => url.includes('/api/v1/threads') && url.includes('author=alice')),
        ).toBe(true);
        expect(urls.some((url) => url.includes('/api/v1/threads') && url.includes('q=queue'))).toBe(
          true,
        );
      },
      { timeout: 2000 },
    );

    fireEvent.change(screen.getByLabelText('Org'), { target: { value: 'acme-core' } });
    await waitFor(() => {
      expect(
        fetchUrls(fetchMock).some(
          (url) => url.startsWith('/api/v1/threads') && url.includes('org=acme-core'),
        ),
      ).toBe(true);
    });
  });

  it('opens the context drawer with body, comments, owning SIG, and causal thread_links breadcrumbs', async () => {
    const fetchMock = installFetchMock({ handler: exploreHandler });
    renderApp('/explore?uri=discord%3A1000');

    expect(await screen.findByText('Thread Context')).toBeInTheDocument();
    expect(
      await screen.findByText('Need help setting up the engine on Linux.'),
    ).toBeInTheDocument();
    expect(screen.getAllByText('sig-dx').length).toBeGreaterThan(0);
    expect((await screen.findAllByText('Developer experience and docs')).length).toBeGreaterThan(0);
    expect((await screen.findAllByText('mentions')).length).toBeGreaterThan(0);

    const dialog = screen.getByRole('dialog', { name: 'Thread context' });
    const flowTarget = within(dialog).getByRole('button', { name: /Unlabeled issue/i });
    fireEvent.click(flowTarget);

    expect(await screen.findByText('Context comment with reproduction steps.')).toBeInTheDocument();
    expect(
      await screen.findByRole('navigation', { name: 'Linked discussions trail' }),
    ).toBeInTheDocument();
    await waitFor(() => {
      const decoded = fetchUrls(fetchMock).map((url) => decodeURIComponent(url));
      expect(
        decoded.some(
          (url) => url.startsWith('/api/v1/context') && url.includes('uri=gh:acme-core/engine#1'),
        ),
      ).toBe(true);
    });
    expect(screen.getAllByText('cross_ref').length).toBeGreaterThan(0);

    fireEvent.click(screen.getByRole('button', { name: 'Close thread context' }));
    expect(screen.queryByRole('dialog', { name: 'Thread context' })).not.toBeInTheDocument();
  });

  it('portals the thread drawer to document.body above any transformed ancestor', async () => {
    installFetchMock({ handler: exploreHandler });
    const view = renderApp('/explore?uri=discord%3A1000');

    const dialog = await screen.findByRole('dialog', { name: 'Thread context' });
    expect(dialog.parentElement).toBe(document.body);
    expect(view.container.contains(dialog)).toBe(false);
  });

  it('syncs filters both ways with the URL query string', async () => {
    const fetchMock = installFetchMock({ handler: exploreHandler });
    const view = renderApp('/explore?q=queue&kind=pr&state=open&label=bug&author=alice');

    expect(await screen.findByRole('heading', { name: 'Explore Discussions' })).toBeInTheDocument();
    expect(screen.getByLabelText('Full-text search query')).toHaveValue('queue');
    expect(screen.getByLabelText('Kind')).toHaveValue('pr');
    expect(screen.getByLabelText('State')).toHaveValue('open');
    expect(screen.getByLabelText('Label')).toHaveValue('bug');
    expect(screen.getByLabelText('Author')).toHaveValue('alice');

    await waitFor(
      () => {
        expect(
          fetchUrls(fetchMock).some(
            (url) =>
              url.startsWith('/api/v1/threads') &&
              url.includes('q=queue') &&
              url.includes('kind=pr') &&
              url.includes('state=open') &&
              url.includes('label=bug') &&
              url.includes('author=alice'),
          ),
        ).toBe(true);
      },
      { timeout: 2000 },
    );

    fireEvent.change(screen.getByLabelText('Kind'), { target: { value: 'issue' } });
    fireEvent.change(screen.getByLabelText('Full-text search query'), {
      target: { value: 'crash' },
    });
    await waitFor(() => {
      const search = screen.getByTestId('location-search').textContent ?? '';
      expect(search).toContain('q=crash');
      expect(search).toContain('kind=issue');
      expect(search).toContain('state=open');
      expect(search).toContain('label=bug');
      expect(search).toContain('author=alice');
    });

    view.unmount();
    renderApp('/explore?q=crash&kind=pr');
    expect(await screen.findByRole('heading', { name: 'Explore Discussions' })).toBeInTheDocument();
    expect(screen.getByLabelText('Full-text search query')).toHaveValue('crash');
    expect(screen.getByLabelText('Kind')).toHaveValue('pr');
  });

  it('paginates results and resets to the first page when filters change', async () => {
    const fetchMock = installFetchMock({
      handler: (url) => {
        if (url.pathname === '/api/v1/meta') return metaFixture;
        if (url.pathname === '/api/v1/threads') return { ...threadsFixture, total: 45 };
        return undefined;
      },
    });
    renderApp('/explore');

    expect(await screen.findByText('Unanswered community post')).toBeInTheDocument();
    const nextButton = screen.getByRole('button', { name: /Next/i });
    expect(nextButton).toBeEnabled();
    fireEvent.click(nextButton);

    await waitFor(() => {
      expect(
        fetchUrls(fetchMock).some(
          (url) => url.startsWith('/api/v1/threads') && url.includes('offset=20'),
        ),
      ).toBe(true);
    });
    expect(await screen.findByText(/Page 2/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Previous/i }));
    await waitFor(() => {
      const lastThreadsUrl = fetchUrls(fetchMock)
        .filter((url) => url.startsWith('/api/v1/threads'))
        .at(-1);
      expect(lastThreadsUrl).toContain('offset=0');
    });

    fireEvent.click(screen.getByRole('button', { name: /Next/i }));
    await waitFor(() => {
      expect(
        fetchUrls(fetchMock).some(
          (url) => url.startsWith('/api/v1/threads') && url.includes('offset=20'),
        ),
      ).toBe(true);
    });

    fireEvent.change(screen.getByLabelText('Kind'), { target: { value: 'issue' } });
    await waitFor(() => {
      const lastThreadsUrl = fetchUrls(fetchMock)
        .filter((url) => url.startsWith('/api/v1/threads'))
        .at(-1);
      expect(lastThreadsUrl).toContain('kind=issue');
      expect(lastThreadsUrl).toContain('offset=0');
    });
  });

  it('renders Markdown in the thread drawer and omits body excerpts from Explore cards', async () => {
    const markdownBody = [
      '## Release Notes',
      '',
      '- item one',
      '- item two',
      '',
      'Run `pnpm test` before shipping.',
      '',
      '```ts',
      'const ready = true;',
      '```',
    ].join('\n');
    const markdownThread: Thread = {
      ...prThread,
      uri: 'gh:acme-core/engine#9',
      number: 9,
      title: 'Markdown rich thread',
      body: markdownBody,
    };
    const markdownComment: ThreadComment = {
      id: 'gh-ic:9',
      thread_uri: markdownThread.uri,
      kind: 'comment',
      author_handle: 'bob',
      author_github_login: 'bob',
      is_bot: false,
      body: '**Reviewed** the change.',
      review_state: null,
      is_answer: false,
      url: 'https://github.com/acme-core/engine/issues/9#issuecomment-1',
      created_at: prThread.created_at,
      updated_at: prThread.updated_at,
    };

    installFetchMock({
      handler: (url) => {
        switch (url.pathname) {
          case '/api/v1/meta':
            return metaFixture;
          case '/api/v1/threads':
            return {
              ...threadsFixture,
              threads: [markdownThread, ...threadsFixture.threads],
              total: threadsFixture.total + 1,
            };
          case '/api/v1/context': {
            const uri = url.searchParams.get('uri') ?? '';
            if (uri === markdownThread.uri) {
              return {
                thread: markdownThread,
                comments: [markdownComment],
                links: { outbound: [], inbound: [] },
                responsible_groups: [sigDxGroup],
              };
            }
            const context = contextFor(uri);
            return context ?? jsonResponse({ error: 'thread_not_found' }, 404);
          }
          default:
            return undefined;
        }
      },
    });

    renderApp(`/explore?uri=${encodeURIComponent(markdownThread.uri)}`);

    const dialog = await screen.findByRole('dialog', { name: 'Thread context' });
    const heading = await within(dialog).findByRole('heading', {
      level: 2,
      name: 'Release Notes',
    });
    expect(heading).toBeInTheDocument();
    expect(within(dialog).getByText('item one').tagName).toBe('LI');
    expect(within(dialog).getByText('pnpm test').tagName).toBe('CODE');
    expect(within(dialog).getByText('const ready = true;').closest('pre')).not.toBeNull();
    expect(within(dialog).getByText('Reviewed').tagName).toBe('STRONG');
    expect(within(dialog).queryByText(/## Release Notes/)).not.toBeInTheDocument();
    expect(within(dialog).queryByText(/```/)).not.toBeInTheDocument();

    const cardTitle = screen.getByRole('heading', { level: 3, name: 'Markdown rich thread' });
    const card = cardTitle.closest('li');
    expect(card).not.toBeNull();
    expect(within(card!).queryByText(/Release Notes/)).not.toBeInTheDocument();
    expect(within(card!).queryByText(/item one/)).not.toBeInTheDocument();
    expect(within(card!).queryByText(/pnpm test/)).not.toBeInTheDocument();
    expect(within(dialog).getByText('item one')).toBeInTheDocument();
    expect(within(dialog).getByText('pnpm test')).toBeInTheDocument();
    expect(
      screen.queryByText(/Release Notes item one item two Run pnpm test before shipping\./),
    ).not.toBeInTheDocument();
  });

  it('aligns open, merged, closed, and draft state colors with GitHub semantics in cards and the drawer', async () => {
    const stateThreads: Thread[] = [
      {
        ...prThread,
        uri: 'gh:acme-core/engine#21',
        number: 21,
        title: 'Open green PR',
        state: 'open',
      },
      {
        ...prThread,
        uri: 'gh:acme-core/engine#22',
        number: 22,
        title: 'Merged purple PR',
        state: 'merged',
      },
      {
        ...issueThread,
        uri: 'gh:acme-core/engine#23',
        number: 23,
        title: 'Closed red issue',
        state: 'closed',
      },
      {
        ...prThread,
        uri: 'gh:acme-core/engine#24',
        number: 24,
        title: 'Draft slate PR',
        state: 'draft',
      },
    ];

    installFetchMock({
      handler: (url) => {
        switch (url.pathname) {
          case '/api/v1/meta':
            return metaFixture;
          case '/api/v1/threads':
            return { ...threadsFixture, threads: stateThreads, total: stateThreads.length };
          case '/api/v1/context': {
            const uri = url.searchParams.get('uri') ?? '';
            const thread = stateThreads.find((item) => item.uri === uri);
            if (thread) {
              return {
                thread,
                comments: [],
                links: { outbound: [], inbound: [] },
                responsible_groups: [sigDxGroup],
              };
            }
            return contextFor(uri) ?? jsonResponse({ error: 'thread_not_found' }, 404);
          }
          default:
            return undefined;
        }
      },
    });

    renderApp('/explore');
    expect(await screen.findByText('Open green PR')).toBeInTheDocument();

    const stateBadge = (title: string, state: string): Element => {
      const card = screen.getByText(title).closest('li');
      expect(card).not.toBeNull();
      const badge = card?.querySelector(`[data-state="${state}"]`);
      expect(badge).not.toBeNull();
      return badge as Element;
    };

    const openBadge = stateBadge('Open green PR', 'open');
    const mergedBadge = stateBadge('Merged purple PR', 'merged');
    const closedBadge = stateBadge('Closed red issue', 'closed');
    const draftBadge = stateBadge('Draft slate PR', 'draft');

    expect(openBadge).toHaveClass('border-state-open', 'bg-state-open-soft', 'text-state-open');
    expect(mergedBadge).toHaveClass(
      'border-state-merged',
      'bg-state-merged-soft',
      'text-state-merged',
    );
    expect(closedBadge).toHaveClass(
      'border-state-closed',
      'bg-state-closed-soft',
      'text-state-closed',
    );
    expect(draftBadge).toHaveClass('border-state-draft', 'bg-state-draft-soft', 'text-state-draft');
    expect(
      new Set([
        openBadge.className,
        mergedBadge.className,
        closedBadge.className,
        draftBadge.className,
      ]).size,
    ).toBe(4);

    fireEvent.click(screen.getByText('Merged purple PR'));
    const dialog = await screen.findByRole('dialog', { name: 'Thread context' });
    await within(dialog).findByText('Merged purple PR');
    const drawerBadge = dialog.querySelector('[data-state="merged"]');
    expect(drawerBadge).not.toBeNull();
    expect(drawerBadge).toHaveClass(
      'border-state-merged',
      'bg-state-merged-soft',
      'text-state-merged',
    );
  });

  it('opens a thread from the list and closes the drawer with Escape', async () => {
    const fetchMock = installFetchMock({ handler: exploreHandler });
    renderApp('/explore');

    const title = await screen.findByText('Unanswered community post');
    fireEvent.click(title);
    expect(await screen.findByText('Thread Context')).toBeInTheDocument();
    await screen.findByText('Need help setting up the engine on Linux.');
    expect(fetchUrls(fetchMock).some((url) => url.startsWith('/api/v1/context'))).toBe(true);

    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: 'Thread context' })).not.toBeInTheDocument();
    });
  });
});
