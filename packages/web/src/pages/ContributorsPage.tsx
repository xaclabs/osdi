import { useQuery } from '@tanstack/react-query';
import {
  ArrowRight,
  BadgeCheck,
  ChevronLeft,
  ChevronRight,
  GitMerge,
  MessageCircle,
  Search,
  Users,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { ContributorAvatar } from '../components/Badges';
import { EmptyState, ErrorState, PageHeader, Panel, SkeletonBlock } from '../components/States';
import { useOrg } from '../context/OrgContext';
import { useLocale } from '../i18n/LocaleContext';
import { getContributors } from '../lib/api';
import { getCommunityRepliesTotal, getIssuesTotal } from '../lib/contributorMetrics';
import { cn, formatNumber, formatRelativeTime, truncate } from '../lib/format';
import { queryKeys } from '../lib/queries';
import { useDebouncedValue } from '../lib/useDebouncedValue';

const PAGE_SIZE = 20;
const SKELETON_ROWS = ['row-1', 'row-2', 'row-3', 'row-4', 'row-5', 'row-6'] as const;

export function ContributorsPage() {
  const { orgs, selectedOrg, setSelectedOrg } = useOrg();
  const { t, locale } = useLocale();
  const [q, setQ] = useState('');
  const [includeBots, setIncludeBots] = useState(false);
  const [offset, setOffset] = useState(0);

  const debouncedQ = useDebouncedValue(q, 200);

  // biome-ignore lint/correctness/useExhaustiveDependencies: reset pagination whenever filters change
  useEffect(() => {
    setOffset(0);
  }, [debouncedQ, selectedOrg, includeBots]);

  const queryParams = useMemo(
    () => ({
      org: selectedOrg,
      q: debouncedQ.trim() || undefined,
      include_bots: includeBots || undefined,
      limit: PAGE_SIZE,
      offset,
    }),
    [selectedOrg, debouncedQ, includeBots, offset],
  );

  const contributorsQuery = useQuery({
    queryKey: queryKeys.contributors(queryParams as Record<string, unknown>),
    queryFn: () => getContributors(queryParams),
    placeholderData: (previous) => previous,
  });

  const data = contributorsQuery.data;
  const contributors = data?.contributors ?? [];
  const total = data?.total ?? 0;
  const pageStart = total === 0 ? 0 : offset + 1;
  const pageEnd = Math.min(offset + PAGE_SIZE, total);
  const inputClass =
    'w-full rounded-[4px] border-2 border-line bg-surface px-3 py-2 text-sm text-ink placeholder:text-muted outline-none transition focus:border-violet focus:ring-2 focus:ring-violet/30';

  return (
    <div className="osdi-enter">
      <PageHeader
        eyebrow={t('contributors.eyebrow')}
        icon={<Users className="h-3.5 w-3.5" aria-hidden="true" />}
        title={t('contributors.title')}
        description={t('contributors.description')}
        actions={
          <span className="inline-flex items-center gap-2 rounded-full border border-line-soft bg-surface px-3 py-1.5 text-[11px] text-muted">
            <BadgeCheck className="h-3.5 w-3.5 text-signal" aria-hidden="true" />
            {total === 1
              ? t('contributors.countOne', { count: formatNumber(total) })
              : t('contributors.countMany', { count: formatNumber(total) })}
          </span>
        }
      />

      <Panel className="mb-5 p-4 sm:p-5">
        <div className="grid grid-cols-1 gap-3 md:grid-cols-[1fr_220px_auto] md:items-end">
          <label className="block">
            <span className="mb-1 block text-[10px] font-semibold uppercase tracking-wider text-muted">
              {t('contributors.searchLabel')}
            </span>
            <div className="relative">
              <Search
                className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted"
                aria-hidden="true"
              />
              <input
                type="search"
                value={q}
                onChange={(event) => setQ(event.target.value)}
                placeholder={t('contributors.searchPlaceholder')}
                aria-label={t('contributors.searchAria')}
                className={cn(inputClass, 'pl-9 pr-9')}
              />
              {q ? (
                <button
                  type="button"
                  onClick={() => setQ('')}
                  aria-label={t('contributors.clearSearch')}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded-[4px] p-1 text-muted transition hover:bg-surface-2 hover:text-ink"
                >
                  <X className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              ) : null}
            </div>
          </label>
          <label className="block">
            <span className="mb-1 block text-[10px] font-semibold uppercase tracking-wider text-muted">
              {t('contributors.org')}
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
          <label className="flex cursor-pointer items-center gap-2.5 rounded-[4px] border-2 border-line bg-surface px-3 py-2 text-xs font-medium text-ink">
            <input
              type="checkbox"
              checked={includeBots}
              onChange={(event) => setIncludeBots(event.target.checked)}
              className="h-3.5 w-3.5 accent-violet"
            />
            {t('contributors.includeBots')}
          </label>
        </div>
        {debouncedQ.trim() ? (
          <p className="mt-3 text-xs text-muted">
            {t('contributors.filtering', { query: truncate(debouncedQ.trim(), 32) })}
          </p>
        ) : null}
      </Panel>

      {contributorsQuery.isLoading ? (
        <div className="grid gap-3">
          {SKELETON_ROWS.map((row) => (
            <SkeletonBlock key={row} className="h-[92px]" />
          ))}
        </div>
      ) : contributorsQuery.error ? (
        <ErrorState
          error={contributorsQuery.error}
          title={t('contributors.errorTitle')}
          onRetry={() => void contributorsQuery.refetch()}
        />
      ) : contributors.length === 0 ? (
        <Panel>
          <EmptyState
            title={t('contributors.emptyTitle')}
            description={
              debouncedQ.trim() || selectedOrg
                ? t('contributors.emptyDescFiltered')
                : t('contributors.emptyDescNone')
            }
            icon={<Users className="h-5 w-5" aria-hidden="true" />}
          />
        </Panel>
      ) : (
        <>
          <ul className="space-y-3">
            {contributors.map((contributor, index) => {
              const rank = offset + index + 1;
              const rankStyle =
                rank === 1
                  ? 'border-line bg-coral-soft text-coral-ink'
                  : rank === 2
                    ? 'border-line bg-violet-soft text-violet-ink'
                    : rank === 3
                      ? 'border-line bg-signal-soft text-signal-ink'
                      : 'border-line-soft bg-surface-2 text-muted';
              return (
                <li key={contributor.github_login}>
                  <Link
                    to={`/c/${encodeURIComponent(contributor.github_login)}`}
                    className="group flex flex-col gap-4 rounded-[6px] border-2 border-line bg-surface p-4 text-ink transition hover:-translate-y-0.5 hover:shadow-brutal sm:flex-row sm:items-center"
                  >
                    <div className="flex min-w-0 flex-1 items-center gap-3.5">
                      <span
                        className={cn(
                          'flex h-8 w-8 shrink-0 items-center justify-center rounded-[4px] border-2 font-mono text-xs font-semibold',
                          rankStyle,
                        )}
                      >
                        {rank}
                      </span>
                      <ContributorAvatar
                        login={contributor.github_login}
                        src={contributor.avatar_url}
                        size="md"
                      />
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="truncate text-sm font-semibold text-ink transition group-hover:text-violet-ink">
                            @{contributor.github_login}
                          </span>
                          {contributor.is_bot ? (
                            <span className="rounded border border-line-soft bg-surface-2 px-1.5 py-0.5 text-[10px] text-muted">
                              {t('common.bot')}
                            </span>
                          ) : null}
                        </div>
                        <div className="mt-1 flex flex-wrap items-center gap-1.5">
                          {contributor.orgs.map((org) => (
                            <span
                              key={org}
                              className="rounded-[4px] border border-line-soft bg-surface-2 px-1.5 py-0.5 font-mono text-[10px] text-muted"
                            >
                              {org}
                            </span>
                          ))}
                        </div>
                        <div className="mt-1 text-[11px] text-muted">
                          {t('contributors.lastActive', {
                            time: formatRelativeTime(contributor.last_active_at, locale),
                          })}
                        </div>
                      </div>
                    </div>

                    <div className="grid shrink-0 grid-cols-2 gap-2 sm:grid-cols-4 sm:gap-4">
                      <Metric
                        label={t('contributors.metric.merged')}
                        value={formatNumber(contributor.prs_merged)}
                        icon={<GitMerge className="h-3 w-3" />}
                        accent="text-violet-ink"
                      />
                      <Metric
                        label={t('contributors.metric.reviews')}
                        value={formatNumber(contributor.prs_reviewed)}
                        icon={<MessageCircle className="h-3 w-3" />}
                        accent="text-coral-ink"
                      />
                      <Metric
                        label={t('contributors.metric.issues')}
                        value={formatNumber(getIssuesTotal(contributor))}
                        accent="text-signal-ink"
                        title={t('radar.issuesOpenedHelped', {
                          opened: formatNumber(contributor.issues_opened ?? 0),
                          replied: formatNumber(contributor.issues_replied ?? 0),
                        })}
                        testId={`metric-issues-${contributor.github_login}`}
                      />
                      <Metric
                        label={t('contributors.metric.qa')}
                        value={formatNumber(getCommunityRepliesTotal(contributor))}
                        accent="text-amber"
                        title={t('proof.table.communityRepliesHint', {
                          count: formatNumber(getCommunityRepliesTotal(contributor)),
                          accepted: formatNumber(contributor.discussions_answered ?? 0),
                        })}
                        testId={`metric-qa-${contributor.github_login}`}
                      />
                    </div>

                    <div className="flex shrink-0 items-center justify-between gap-3 border-t border-line-soft pt-3 sm:justify-end sm:border-t-0 sm:pt-0">
                      <div className="text-right text-[11px] text-muted">
                        <div className="font-mono text-signal-ink">
                          +{formatNumber(contributor.total_additions)}
                        </div>
                        <div className="font-mono text-danger">
                          −{formatNumber(contributor.total_deletions)}
                        </div>
                      </div>
                      <span className="inline-flex items-center gap-1 rounded-[4px] border-2 border-line bg-surface px-2.5 py-1.5 text-xs font-semibold text-ink transition group-hover:border-violet group-hover:bg-violet-soft group-hover:text-violet-ink">
                        {t('contributors.proof')}
                        <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                      </span>
                    </div>
                  </Link>
                </li>
              );
            })}
          </ul>

          <div className="mt-5 flex flex-wrap items-center justify-between gap-3">
            <span className="text-xs text-muted">
              {total === 0
                ? t('contributors.emptyFooter')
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
                disabled={offset === 0}
                className="inline-flex items-center gap-1 rounded-[4px] border-2 border-line bg-surface px-3 py-1.5 text-xs font-semibold text-ink shadow-brutal-sm transition hover:-translate-y-0.5 hover:bg-surface-2 disabled:cursor-not-allowed disabled:opacity-40 disabled:shadow-none"
              >
                <ChevronLeft className="h-3.5 w-3.5" aria-hidden="true" />
                {t('common.previous')}
              </button>
              <button
                type="button"
                onClick={() => setOffset((value) => value + PAGE_SIZE)}
                disabled={offset + PAGE_SIZE >= total}
                className="inline-flex items-center gap-1 rounded-[4px] border-2 border-line bg-surface px-3 py-1.5 text-xs font-semibold text-ink shadow-brutal-sm transition hover:-translate-y-0.5 hover:bg-surface-2 disabled:cursor-not-allowed disabled:opacity-40 disabled:shadow-none"
              >
                {t('common.next')}
                <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </div>
          </div>
        </>
      )}
    </div>
  );
}

function Metric({
  label,
  value,
  accent,
  icon,
  title,
  testId,
}: {
  label: string;
  value: string;
  accent: string;
  icon?: React.ReactNode;
  title?: string;
  testId?: string;
}) {
  return (
    <div className="min-w-0" title={title}>
      <div className="flex items-center gap-1 whitespace-nowrap text-[9px] font-semibold uppercase tracking-wider text-muted">
        {icon}
        {label}
      </div>
      <div
        className={cn('mt-0.5 font-mono text-sm font-semibold tabular-nums', accent)}
        data-testid={testId}
      >
        {value}
      </div>
    </div>
  );
}
