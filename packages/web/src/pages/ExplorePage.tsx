import { useQuery } from '@tanstack/react-query';
import {
  ChevronLeft,
  ChevronRight,
  Compass,
  ExternalLink,
  MessageCircle,
  Search,
  SlidersHorizontal,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { KindBadge, LabelChip, StateBadge } from '../components/Badges';
import { stripMarkdown } from '../components/MarkdownContent';
import { EmptyState, ErrorState, PageHeader, Panel, SkeletonBlock } from '../components/States';
import { ThreadDetailDrawer } from '../components/ThreadDetailDrawer';
import { useOrg } from '../context/OrgContext';
import { useLocale } from '../i18n/LocaleContext';
import { getThreads } from '../lib/api';
import { cn, formatRelativeTime, safeIsoTimestamp, truncate } from '../lib/format';
import { queryKeys } from '../lib/queries';
import type { Thread, ThreadQuery } from '../lib/types';
import { safeExternalUrl } from '../lib/url';
import { useDebouncedValue } from '../lib/useDebouncedValue';

const PAGE_SIZE = 20;
const SKELETON_ROWS = ['row-1', 'row-2', 'row-3', 'row-4', 'row-5', 'row-6'] as const;

const inputClass =
  'w-full rounded-[4px] border-2 border-line bg-surface px-3 py-2 text-sm text-ink placeholder:text-muted outline-none transition focus:border-violet focus:ring-2 focus:ring-violet/30';

export function ExplorePage() {
  const { orgs, selectedOrg, setSelectedOrg } = useOrg();
  const { t } = useLocale();
  const [searchParams, setSearchParams] = useSearchParams();

  const uriParam = searchParams.get('uri')?.trim() || null;

  const [q, setQ] = useState(() => searchParams.get('q') ?? '');
  const [kind, setKind] = useState(() => searchParams.get('kind') ?? 'all');
  const [state, setState] = useState(() => searchParams.get('state') ?? 'all');
  const [label, setLabel] = useState(() => searchParams.get('label') ?? '');
  const [author, setAuthor] = useState(() => searchParams.get('author') ?? '');
  const [offset, setOffset] = useState(0);

  const debouncedQ = useDebouncedValue(q, 200);
  const debouncedLabel = useDebouncedValue(label, 200);
  const debouncedAuthor = useDebouncedValue(author, 200);

  const [trail, setTrail] = useState<string[]>(() => (uriParam ? [uriParam] : []));

  // URL -> local state: keep filters in sync with back/forward navigation and deep links.
  useEffect(() => {
    const urlQ = searchParams.get('q') ?? '';
    const urlKind = searchParams.get('kind') ?? 'all';
    const urlState = searchParams.get('state') ?? 'all';
    const urlLabel = searchParams.get('label') ?? '';
    const urlAuthor = searchParams.get('author') ?? '';
    setQ((prev) => (prev === urlQ ? prev : urlQ));
    setKind((prev) => (prev === urlKind ? prev : urlKind));
    setState((prev) => (prev === urlState ? prev : urlState));
    setLabel((prev) => (prev === urlLabel ? prev : urlLabel));
    setAuthor((prev) => (prev === urlAuthor ? prev : urlAuthor));
  }, [searchParams]);

  // Local state -> URL: mirror the active filters into the query string.
  useEffect(() => {
    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        const sync = (key: string, value: string) => {
          if (value) next.set(key, value);
          else next.delete(key);
        };
        sync('q', q.trim() ? q : '');
        sync('kind', kind !== 'all' ? kind : '');
        sync('state', state !== 'all' ? state : '');
        sync('label', label.trim() ? label : '');
        sync('author', author.trim() ? author : '');
        return next.toString() === prev.toString() ? prev : next;
      },
      { replace: true },
    );
  }, [q, kind, state, label, author, setSearchParams]);

  useEffect(() => {
    if (!uriParam) {
      setTrail([]);
      return;
    }
    setTrail((prev) => {
      if (prev.length === 0) return [uriParam];
      if (prev.includes(uriParam)) return prev;
      return [...prev, uriParam];
    });
  }, [uriParam]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: reset pagination whenever filters change
  useEffect(() => {
    setOffset(0);
  }, [debouncedQ, debouncedLabel, debouncedAuthor, kind, state, selectedOrg]);

  const filters: ThreadQuery = useMemo(
    () => ({
      q: debouncedQ.trim() || undefined,
      org: selectedOrg ?? undefined,
      kind: kind !== 'all' ? kind : undefined,
      state: state !== 'all' ? state : undefined,
      label: debouncedLabel.trim() || undefined,
      author: debouncedAuthor.trim() || undefined,
      limit: PAGE_SIZE,
      offset,
    }),
    [debouncedQ, selectedOrg, kind, state, debouncedLabel, debouncedAuthor, offset],
  );

  const threadsQuery = useQuery({
    queryKey: queryKeys.threads(filters as Record<string, unknown>),
    queryFn: () => getThreads(filters),
    placeholderData: (previous) => previous,
  });

  const threads = threadsQuery.data?.threads ?? [];
  const total = threadsQuery.data?.total ?? 0;
  const threadsByUri = useMemo(
    () => new Map(threads.map((thread) => [thread.uri, thread])),
    [threads],
  );

  const setUriParam = useCallback(
    (nextUri: string | null) => {
      setSearchParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          if (nextUri) next.set('uri', nextUri);
          else next.delete('uri');
          return next;
        },
        { replace: false },
      );
    },
    [setSearchParams],
  );

  const openFromList = useCallback(
    (uri: string) => {
      setTrail([uri]);
      setUriParam(uri);
    },
    [setUriParam],
  );

  const openLinked = useCallback(
    (uri: string) => {
      setTrail((prev) => {
        const existing = prev.indexOf(uri);
        if (existing >= 0) return prev.slice(0, existing + 1);
        return prev.length > 0 ? [...prev, uri] : [uri];
      });
      setUriParam(uri);
    },
    [setUriParam],
  );

  const closeDrawer = useCallback(() => {
    setTrail([]);
    setUriParam(null);
  }, [setUriParam]);

  const jumpTrail = useCallback(
    (index: number) => {
      const target = trail[index];
      if (!target) return;
      setTrail((prev) => prev.slice(0, index + 1));
      setUriParam(target);
    },
    [trail, setUriParam],
  );

  const resetFilters = () => {
    setQ('');
    setKind('all');
    setState('all');
    setLabel('');
    setAuthor('');
    setOffset(0);
  };

  const hasFilters = Boolean(
    q.trim() || label.trim() || author.trim() || kind !== 'all' || state !== 'all',
  );
  const pageStart = total === 0 ? 0 : offset + 1;
  const pageEnd = Math.min(offset + PAGE_SIZE, total);
  const canPrev = offset > 0;
  const canNext = offset + PAGE_SIZE < total;

  return (
    <div className="osdi-enter">
      <PageHeader
        eyebrow={t('explore.eyebrow')}
        icon={<Compass className="h-3.5 w-3.5" aria-hidden="true" />}
        title={t('explore.title')}
        description={t('explore.description')}
        actions={
          <span className="inline-flex items-center gap-2 rounded-full border border-line-soft bg-surface px-3 py-1.5 text-[11px] text-muted">
            <SlidersHorizontal className="h-3.5 w-3.5 text-violet" aria-hidden="true" />
            {t('explore.scope')}{' '}
            <span className="font-mono text-ink">{selectedOrg ?? t('common.allOrgs')}</span>
          </span>
        }
      />

      <Panel className="mb-5 p-4 sm:p-5">
        <div className="relative">
          <Search
            className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted"
            aria-hidden="true"
          />
          <input
            type="search"
            value={q}
            onChange={(event) => setQ(event.target.value)}
            placeholder={t('explore.searchPlaceholder')}
            aria-label={t('explore.searchAria')}
            className={cn(inputClass, 'py-2.5 pl-9 pr-9')}
          />
          {q ? (
            <button
              type="button"
              onClick={() => setQ('')}
              aria-label={t('explore.clearSearch')}
              className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded-[4px] p-1 text-muted transition hover:bg-surface-2 hover:text-ink"
            >
              <X className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          ) : null}
        </div>

        <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
          <label className="block">
            <span className="mb-1 block text-[10px] font-semibold uppercase tracking-wider text-muted">
              {t('explore.filter.org')}
            </span>
            <select
              value={selectedOrg ?? ''}
              onChange={(event) => setSelectedOrg(event.target.value || null)}
              className={inputClass}
            >
              <option value="">{t('common.allOrgs')}</option>
              {orgs.map((org) => (
                <option key={org.github_org} value={org.github_org}>
                  {org.github_org}
                </option>
              ))}
            </select>
          </label>
          <label className="block">
            <span className="mb-1 block text-[10px] font-semibold uppercase tracking-wider text-muted">
              {t('explore.filter.kind')}
            </span>
            <select
              value={kind}
              onChange={(event) => setKind(event.target.value)}
              className={inputClass}
            >
              <option value="all">{t('explore.allKinds')}</option>
              <option value="issue">{t('explore.kind.issue')}</option>
              <option value="pr">{t('explore.kind.pr')}</option>
              <option value="discussion">{t('explore.kind.discussion')}</option>
              <option value="discord_post">{t('explore.kind.discordPost')}</option>
            </select>
          </label>
          <label className="block">
            <span className="mb-1 block text-[10px] font-semibold uppercase tracking-wider text-muted">
              {t('explore.filter.state')}
            </span>
            <select
              value={state}
              onChange={(event) => setState(event.target.value)}
              className={inputClass}
            >
              <option value="all">{t('explore.state.all')}</option>
              <option value="open">{t('explore.state.open')}</option>
              <option value="closed">{t('explore.state.closed')}</option>
              <option value="merged">{t('explore.state.merged')}</option>
              <option value="locked">{t('explore.state.locked')}</option>
              <option value="archived">{t('explore.state.archived')}</option>
            </select>
          </label>
          <label className="block">
            <span className="mb-1 block text-[10px] font-semibold uppercase tracking-wider text-muted">
              {t('explore.filter.label')}
            </span>
            <input
              type="text"
              value={label}
              onChange={(event) => setLabel(event.target.value)}
              placeholder={t('explore.labelPlaceholder')}
              className={inputClass}
            />
          </label>
          <label className="block">
            <span className="mb-1 block text-[10px] font-semibold uppercase tracking-wider text-muted">
              {t('explore.filter.author')}
            </span>
            <input
              type="text"
              value={author}
              onChange={(event) => setAuthor(event.target.value)}
              placeholder={t('explore.authorPlaceholder')}
              className={inputClass}
            />
          </label>
        </div>

        <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2 text-xs text-muted" aria-live="polite">
            {threadsQuery.isLoading ? (
              <span className="inline-flex items-center gap-2 text-muted">
                {t('explore.searching')}
              </span>
            ) : (
              <>
                <span className="font-semibold text-ink">
                  {total === 1
                    ? t('explore.threadOne', { count: total })
                    : t('explore.threadMany', { count: total })}
                </span>
                {debouncedQ.trim() ? (
                  <>
                    {' '}
                    {t('explore.matching')}{' '}
                    <span className="break-all font-mono text-violet-ink">
                      “{truncate(debouncedQ.trim(), 32)}”
                    </span>
                  </>
                ) : null}
                {total > 0 ? (
                  <span className="text-muted">
                    {' '}
                    {t('explore.showing', { start: pageStart, end: pageEnd })}
                  </span>
                ) : null}
                {threadsQuery.isFetching ? (
                  <span className="inline-flex items-center gap-1.5 text-violet-ink">
                    <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-violet" />
                    {t('explore.updating')}
                  </span>
                ) : null}
              </>
            )}
          </div>
          {hasFilters ? (
            <button
              type="button"
              onClick={resetFilters}
              className="inline-flex items-center gap-1.5 rounded-[4px] border-2 border-line bg-surface px-2.5 py-1.5 text-xs font-medium text-ink shadow-brutal-sm transition hover:-translate-y-0.5 hover:bg-surface-2"
            >
              <X className="h-3 w-3" aria-hidden="true" />
              {t('explore.resetFilters')}
            </button>
          ) : null}
        </div>
      </Panel>

      {threadsQuery.isLoading ? (
        <div className="space-y-3">
          {SKELETON_ROWS.map((row) => (
            <SkeletonBlock key={row} className="h-[118px]" />
          ))}
        </div>
      ) : threadsQuery.error ? (
        <ErrorState
          error={threadsQuery.error}
          title={t('explore.errorTitle')}
          onRetry={() => void threadsQuery.refetch()}
        />
      ) : threads.length === 0 ? (
        <Panel>
          <EmptyState
            title={t('explore.emptyTitle')}
            description={hasFilters ? t('explore.emptyDescFiltered') : t('explore.emptyDescNone')}
            icon={<Search className="h-5 w-5" aria-hidden="true" />}
          />
        </Panel>
      ) : (
        <>
          <ul className="space-y-3">
            {threads.map((thread) => {
              const active = uriParam === thread.uri;
              return (
                <ThreadCard
                  key={thread.uri}
                  thread={thread}
                  active={active}
                  onOpen={() => openFromList(thread.uri)}
                />
              );
            })}
          </ul>

          <div className="mt-5 flex flex-wrap items-center justify-between gap-3">
            <span className="text-xs text-muted">
              {total === 0
                ? t('common.noResults')
                : t('common.pageOf', {
                    page: Math.floor(offset / PAGE_SIZE) + 1,
                    start: pageStart,
                    end: pageEnd,
                    total,
                  })}
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setOffset((value) => Math.max(0, value - PAGE_SIZE))}
                disabled={!canPrev}
                className="inline-flex items-center gap-1 rounded-[4px] border-2 border-line bg-surface px-3 py-1.5 text-xs font-semibold text-ink shadow-brutal-sm transition hover:-translate-y-0.5 hover:bg-surface-2 disabled:cursor-not-allowed disabled:opacity-40 disabled:shadow-none"
              >
                <ChevronLeft className="h-3.5 w-3.5" aria-hidden="true" />
                {t('common.previous')}
              </button>
              <button
                type="button"
                onClick={() => setOffset((value) => value + PAGE_SIZE)}
                disabled={!canNext}
                className="inline-flex items-center gap-1 rounded-[4px] border-2 border-line bg-surface px-3 py-1.5 text-xs font-semibold text-ink shadow-brutal-sm transition hover:-translate-y-0.5 hover:bg-surface-2 disabled:cursor-not-allowed disabled:opacity-40 disabled:shadow-none"
              >
                {t('common.next')}
                <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </div>
          </div>
        </>
      )}

      {uriParam ? (
        <ThreadDetailDrawer
          uri={uriParam}
          trail={trail.length > 0 ? trail : [uriParam]}
          threadsByUri={threadsByUri}
          onClose={closeDrawer}
          onOpenUri={openLinked}
          onJumpTrail={jumpTrail}
        />
      ) : null}
    </div>
  );
}

function ThreadCard({
  thread,
  active,
  onOpen,
}: {
  thread: Thread;
  active: boolean;
  onOpen: () => void;
}) {
  const { t, locale } = useLocale();
  const excerpt = stripMarkdown(thread.body);
  const updatedTitle = safeIsoTimestamp(thread.updated_at);
  const externalUrl = safeExternalUrl(thread.url);
  return (
    <li
      className={cn(
        'group relative rounded-[6px] border-2 bg-surface transition',
        active
          ? 'border-violet bg-violet-soft shadow-brutal-sm'
          : 'border-line hover:-translate-y-0.5 hover:shadow-brutal-sm',
      )}
    >
      <button type="button" onClick={onOpen} className="block w-full p-4 pr-12 text-left">
        <div className="flex flex-wrap items-center gap-2">
          <KindBadge kind={thread.kind} />
          <StateBadge state={thread.state} />
          {thread.repo_full_name ? (
            <span className="break-all font-mono text-[11px] text-muted">
              {thread.repo_full_name}
            </span>
          ) : thread.channel_id ? (
            <span className="font-mono text-[11px] text-muted">
              {t('explore.channel', { id: thread.channel_id })}
            </span>
          ) : null}
          {thread.number ? (
            <span className="font-mono text-[11px] text-muted">#{thread.number}</span>
          ) : null}
          <span className="ml-auto text-[11px] text-muted" title={updatedTitle}>
            {formatRelativeTime(thread.updated_at, locale)}
          </span>
        </div>
        <h3 className="mt-2 break-words text-sm font-semibold leading-snug text-ink transition group-hover:text-violet-ink [overflow-wrap:anywhere] sm:text-[15px]">
          {thread.title}
        </h3>
        {excerpt ? (
          <p className="mt-1.5 break-words text-xs leading-relaxed text-muted [overflow-wrap:anywhere]">
            {truncate(excerpt, 210)}
          </p>
        ) : null}
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <span className="text-[11px] text-muted">@{thread.author_handle}</span>
          {thread.is_bot ? (
            <span className="rounded border border-line-soft bg-surface-2 px-1.5 py-0.5 text-[10px] text-muted">
              {t('common.bot')}
            </span>
          ) : null}
          <span className="inline-flex items-center gap-1 text-[11px] text-muted">
            <MessageCircle className="h-3 w-3" aria-hidden="true" />
            {thread.comment_count}
          </span>
          {thread.labels.map((threadLabel) => (
            <LabelChip key={threadLabel} name={threadLabel} />
          ))}
        </div>
      </button>
      {externalUrl ? (
        <a
          href={externalUrl}
          target="_blank"
          rel="noreferrer"
          onClick={(event) => event.stopPropagation()}
          aria-label={t('explore.openSourceAria', { title: thread.title })}
          title={t('explore.openSourceTitle')}
          className="absolute right-3.5 top-3.5 rounded-[4px] p-1.5 text-muted transition hover:bg-surface-2 hover:text-violet-ink"
        >
          <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
        </a>
      ) : null}
    </li>
  );
}
