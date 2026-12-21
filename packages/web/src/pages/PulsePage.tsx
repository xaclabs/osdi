import { useQuery } from '@tanstack/react-query';
import {
  Activity,
  CircleDot,
  Clock,
  GitMerge,
  MessagesSquare,
  RefreshCw,
  Users,
} from 'lucide-react';
import { ActivityChart } from '../components/ActivityChart';
import { ContributionHeatmap } from '../components/ContributionHeatmap';
import { EventsFeed } from '../components/EventsFeed';
import { KpiCard } from '../components/KpiCard';
import { ReleasesTimeline } from '../components/ReleasesTimeline';
import { ErrorState, PageHeader, Panel, SkeletonBlock } from '../components/States';
import { TriageWidget } from '../components/TriageWidget';
import { useOrg } from '../context/OrgContext';
import { useLocale } from '../i18n/LocaleContext';
import { getEvents, getPulse, getTriage } from '../lib/api';
import {
  cn,
  formatDuration,
  formatNumber,
  formatPercent,
  formatRelativeTime,
  safeIsoTimestamp,
  shortSha,
} from '../lib/format';
import { queryKeys } from '../lib/queries';

const SKELETON_CARDS = ['card-1', 'card-2', 'card-3', 'card-4', 'card-5'] as const;

function PulseSkeleton() {
  return (
    <div className="space-y-5">
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5">
        {SKELETON_CARDS.map((card) => (
          <SkeletonBlock key={card} className="h-[118px]" />
        ))}
      </div>
      <div className="grid gap-5 xl:grid-cols-12">
        <SkeletonBlock className="h-[380px] xl:col-span-7" />
        <SkeletonBlock className="h-[380px] xl:col-span-5" />
      </div>
    </div>
  );
}

export function PulsePage() {
  const { selectedOrg, selectedOrgInfo, orgs } = useOrg();
  const { t, locale } = useLocale();

  const pulseQuery = useQuery({
    queryKey: queryKeys.pulse(selectedOrg),
    queryFn: () => getPulse(selectedOrg),
    staleTime: 60_000,
  });

  const triageQuery = useQuery({
    queryKey: queryKeys.triage(selectedOrg),
    queryFn: () => getTriage(selectedOrg),
    staleTime: 60_000,
  });

  const eventsQuery = useQuery({
    queryKey: queryKeys.events(selectedOrg),
    queryFn: () => getEvents({ org: selectedOrg }),
    staleTime: 30_000,
  });

  const pulse = pulseQuery.data;
  const isFetching = pulseQuery.isFetching || triageQuery.isFetching || eventsQuery.isFetching;

  const refreshAll = () => {
    void pulseQuery.refetch();
    void triageQuery.refetch();
    void eventsQuery.refetch();
  };

  const scopeLabel = selectedOrg
    ? `${selectedOrg}${selectedOrgInfo?.commit_sha ? ` · .osdi@${shortSha(selectedOrgInfo.commit_sha)}` : ''}`
    : orgs.length === 1
      ? t('pulse.scopeAllOne', { count: orgs.length })
      : t('pulse.scopeAllMany', { count: orgs.length });

  return (
    <div className="osdi-enter">
      <PageHeader
        eyebrow={t('pulse.eyebrow')}
        icon={<Activity className="h-3.5 w-3.5" aria-hidden="true" />}
        title={selectedOrg ? t('pulse.titleOrg', { org: selectedOrg }) : t('pulse.title')}
        description={
          <>
            {t('pulse.description')}
            <span className="ml-2 inline-flex max-w-full break-all items-center rounded-full border border-line-soft bg-surface-2 px-2 py-0.5 font-mono text-[10px] text-muted">
              {scopeLabel}
            </span>
          </>
        }
        actions={
          <>
            {pulse ? (
              <span
                className="inline-flex items-center gap-2 rounded-full border border-line-soft bg-surface px-3 py-1.5 text-[11px] text-muted"
                title={safeIsoTimestamp(pulse.generated_at)}
              >
                <span className="h-1.5 w-1.5 rounded-full bg-signal osdi-live-dot" />
                {t('common.updated', { time: formatRelativeTime(pulse.generated_at, locale) })}
              </span>
            ) : null}
            <button
              type="button"
              onClick={refreshAll}
              disabled={isFetching}
              className="inline-flex items-center gap-1.5 rounded-[4px] border-2 border-line bg-surface px-3 py-1.5 text-xs font-semibold text-ink shadow-brutal-sm transition hover:-translate-y-0.5 hover:bg-surface-2 disabled:opacity-60"
            >
              <RefreshCw
                className={cn('h-3.5 w-3.5', isFetching && 'animate-spin')}
                aria-hidden="true"
              />
              {t('common.refresh')}
            </button>
          </>
        }
      />

      {pulseQuery.isLoading ? (
        <PulseSkeleton />
      ) : pulseQuery.error ? (
        <ErrorState
          error={pulseQuery.error}
          title={t('pulse.errorTitle')}
          onRetry={() => void pulseQuery.refetch()}
        />
      ) : pulse ? (
        <div className="space-y-5">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5">
            <KpiCard
              label={t('pulse.kpi.activeContributors')}
              value={formatNumber(pulse.active_contributors.days_30)}
              hint={t('pulse.kpi.activeHint', {
                count: formatNumber(pulse.active_contributors.days_90),
              })}
              icon={<Users className="h-4 w-4" aria-hidden="true" />}
              accent="sky"
            />
            <KpiCard
              label={t('pulse.kpi.mergedPrs')}
              value={formatNumber(pulse.totals.prs_merged)}
              hint={t('pulse.kpi.mergedHint', {
                percent: formatPercent(pulse.merge_rate),
                opened: formatNumber(pulse.totals.prs_opened),
              })}
              icon={<GitMerge className="h-4 w-4" aria-hidden="true" />}
              accent="violet"
            />
            <KpiCard
              label={t('pulse.kpi.reviewsGiven')}
              value={formatNumber(pulse.totals.pr_reviews)}
              hint={t('pulse.kpi.reviewsHint')}
              icon={<MessagesSquare className="h-4 w-4" aria-hidden="true" />}
              accent="emerald"
            />
            <KpiCard
              label={t('pulse.kpi.openIssuesCommunity')}
              value={
                <span className="flex items-baseline gap-1.5">
                  {formatNumber(pulse.totals.issues_opened)}
                  <span className="text-base font-medium text-muted">
                    / {formatNumber(pulse.totals.community_posts)}
                  </span>
                </span>
              }
              hint={t('pulse.kpi.openIssuesHint', {
                closed: formatNumber(pulse.totals.issues_closed),
                discussions: formatNumber(pulse.totals.discussions),
              })}
              icon={<CircleDot className="h-4 w-4" aria-hidden="true" />}
              accent="amber"
            />
            <KpiCard
              label={t('pulse.kpi.medianTtfr')}
              value={formatDuration(pulse.ttfr_median_ms)}
              hint={
                pulse.ttfr_median_ms === null ? t('pulse.kpi.ttfrNone') : t('pulse.kpi.ttfrHint')
              }
              icon={<Clock className="h-4 w-4" aria-hidden="true" />}
              accent="rose"
            />
          </div>

          <div className="grid grid-cols-[minmax(0,1fr)] gap-5 xl:grid-cols-12">
            <div className="min-w-0 xl:col-span-7">
              <ActivityChart series={pulse.series} />
            </div>
            <div className="min-w-0 xl:col-span-5">
              <ContributionHeatmap series={pulse.series} />
            </div>
          </div>
        </div>
      ) : null}

      <div className="mt-5">
        <TriageWidget
          data={triageQuery.data}
          isLoading={triageQuery.isLoading}
          error={triageQuery.error}
          onRetry={() => void triageQuery.refetch()}
        />
      </div>

      <div className="mt-5 grid grid-cols-[minmax(0,1fr)] items-start gap-5 lg:grid-cols-2">
        <div className="min-w-0">
          {pulseQuery.isLoading ? (
            <SkeletonBlock className="h-80" />
          ) : pulse ? (
            <ReleasesTimeline releases={pulse.releases} />
          ) : (
            <Panel className="p-6 text-xs text-muted">{t('pulse.releaseUnavailable')}</Panel>
          )}
        </div>
        <div className="min-w-0">
          <EventsFeed
            data={eventsQuery.data}
            isLoading={eventsQuery.isLoading}
            error={eventsQuery.error}
            onRetry={() => void eventsQuery.refetch()}
          />
        </div>
      </div>
    </div>
  );
}
