import { useQuery } from '@tanstack/react-query';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Database,
  GitBranch,
  HeartPulse,
  Radio,
  RefreshCw,
  Server,
} from 'lucide-react';
import { Link } from 'react-router-dom';
import { PriorityBadge, SyncStatusBadge } from '../components/Badges';
import { GitHubMark } from '../components/Icons';
import {
  EmptyState,
  ErrorState,
  LoadingState,
  PageHeader,
  Panel,
  PanelHeader,
} from '../components/States';
import { useOrg } from '../context/OrgContext';
import type { TranslateFn } from '../i18n/LocaleContext';
import { useLocale } from '../i18n/LocaleContext';
import { getHealth } from '../lib/api';
import { cn, formatDateTime, formatRelativeTime, shortSha } from '../lib/format';
import { queryKeys } from '../lib/queries';

const TONE_BANNER: Record<string, string> = {
  emerald: 'border-signal bg-signal-soft',
  amber: 'border-amber bg-amber-soft',
  rose: 'border-danger bg-danger-soft',
};

function webhookStatus(
  timestamp: number | null,
  t: TranslateFn,
): { tone: 'emerald' | 'amber' | 'slate'; label: string } {
  if (!timestamp) {
    return { tone: 'slate', label: t('status.webhook.never') };
  }
  const age = Date.now() - timestamp;
  if (age < 15 * 60_000) {
    return { tone: 'emerald', label: t('status.webhook.live') };
  }
  if (age < 60 * 60_000) {
    return { tone: 'amber', label: t('status.webhook.delayed') };
  }
  return { tone: 'amber', label: t('status.webhook.stale') };
}

export function StatusPage() {
  const { orgs } = useOrg();
  const { t, locale } = useLocale();
  const healthQuery = useQuery({
    queryKey: queryKeys.health,
    queryFn: () => getHealth(),
    staleTime: 0,
    refetchInterval: 30_000,
  });

  const health = healthQuery.data;

  return (
    <div className="osdi-enter">
      <PageHeader
        eyebrow={t('status.eyebrow')}
        icon={<HeartPulse className="h-3.5 w-3.5" aria-hidden="true" />}
        title={t('status.title')}
        description={t('status.description')}
        actions={
          <>
            {health ? (
              <span
                className="inline-flex items-center gap-2 rounded-full border border-line-soft bg-surface px-3 py-1.5 text-[11px] text-muted"
                title={formatDateTime(health.generated_at, locale)}
              >
                <Clock className="h-3.5 w-3.5" aria-hidden="true" />
                {t('status.generated', { time: formatRelativeTime(health.generated_at, locale) })}
              </span>
            ) : null}
            <button
              type="button"
              onClick={() => void healthQuery.refetch()}
              disabled={healthQuery.isFetching}
              className="inline-flex items-center gap-1.5 rounded-[4px] border-2 border-line bg-surface px-3 py-1.5 text-xs font-semibold text-ink shadow-brutal-sm transition hover:-translate-y-0.5 hover:bg-surface-2 disabled:opacity-60"
            >
              <RefreshCw
                className={cn('h-3.5 w-3.5', healthQuery.isFetching && 'animate-spin')}
                aria-hidden="true"
              />
              {t('common.refresh')}
            </button>
          </>
        }
      />

      {healthQuery.isLoading ? (
        <LoadingState label={t('status.loading')} />
      ) : healthQuery.error ? (
        <ErrorState
          error={healthQuery.error}
          title={t('status.errorTitle')}
          onRetry={() => void healthQuery.refetch()}
        />
      ) : health ? (
        <div className="space-y-5">
          {(() => {
            const tasks = health.sync_tasks ?? [];
            const errors = health.errors?.length
              ? health.errors
              : tasks.filter((task) => task.error_count > 0 || task.last_error);
            const errorCount = errors.length;
            const tone = !health.ok ? 'rose' : errorCount > 0 ? 'amber' : 'emerald';
            const headline = !health.ok
              ? t('status.systemUnavailable')
              : errorCount > 0
                ? errorCount === 1
                  ? t('status.degradedOne', { count: errorCount })
                  : t('status.degradedMany', { count: errorCount })
                : t('status.allOperational');
            const webhook = webhookStatus(health.webhook_last_received_at, t);
            const configuredOrgs = new Set(health.org_configs.map((row) => row.github_org));
            const missingOrgs = orgs
              .map((org) => org.github_org)
              .filter((org) => !configuredOrgs.has(org));

            return (
              <>
                <div
                  className={cn(
                    'rounded-[6px] border-2 p-5 text-ink shadow-brutal-sm sm:p-6',
                    TONE_BANNER[tone],
                  )}
                >
                  <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
                    <div className="flex items-start gap-3">
                      <span
                        className={cn(
                          'flex h-11 w-11 shrink-0 items-center justify-center rounded-[4px] border-2 border-line',
                          tone === 'emerald' && 'bg-surface text-signal',
                          tone === 'amber' && 'bg-surface text-coral',
                          tone === 'rose' && 'bg-surface text-danger',
                        )}
                      >
                        {tone === 'emerald' ? (
                          <CheckCircle2 className="h-5 w-5" aria-hidden="true" />
                        ) : (
                          <AlertTriangle className="h-5 w-5" aria-hidden="true" />
                        )}
                      </span>
                      <div>
                        <h2 className="text-lg font-bold tracking-tight text-ink">{headline}</h2>
                        <p className="mt-1 text-xs text-muted">
                          {t('status.publicReadonly', { site: health.site_name })}
                        </p>
                      </div>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <span className="inline-flex items-center gap-1.5 rounded-full border border-line-soft bg-surface px-2.5 py-1 text-[11px] text-muted">
                        <Database className="h-3.5 w-3.5 text-signal" aria-hidden="true" />
                        D1: <span className="font-mono text-ink">{health.d1}</span>
                      </span>
                      <span className="inline-flex items-center gap-1.5 rounded-full border border-line-soft bg-surface px-2.5 py-1 text-[11px] text-muted">
                        <Server className="h-3.5 w-3.5 text-violet" aria-hidden="true" />
                        {t('status.eventsLabel')}{' '}
                        <span className="font-mono text-ink">{health.events_mode}</span>
                      </span>
                      <span className="inline-flex items-center gap-1.5 rounded-full border border-line-soft bg-surface px-2.5 py-1 text-[11px] text-muted">
                        <Radio className="h-3.5 w-3.5 text-coral" aria-hidden="true" />
                        {t('status.webhookLabel')}{' '}
                        <span className="font-mono text-ink">{webhook.label}</span>
                      </span>
                    </div>
                  </div>
                </div>

                <div className="grid gap-5 lg:grid-cols-12">
                  <Panel className="lg:col-span-5">
                    <PanelHeader
                      title={t('status.webhookLiveness')}
                      subtitle={t('status.webhookLivenessSubtitle')}
                      icon={<Radio className="h-4 w-4" aria-hidden="true" />}
                      actions={
                        <span
                          className={cn(
                            'inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-medium',
                            webhook.tone === 'emerald'
                              ? 'border-line-soft bg-signal-soft text-signal-ink'
                              : webhook.tone === 'amber'
                                ? 'border-line-soft bg-coral-soft text-coral-ink'
                                : 'border-line-soft bg-surface-2 text-muted',
                          )}
                        >
                          <span
                            className={cn(
                              'h-1.5 w-1.5 rounded-full',
                              webhook.tone === 'emerald'
                                ? 'bg-signal osdi-live-dot'
                                : webhook.tone === 'amber'
                                  ? 'bg-coral'
                                  : 'bg-muted',
                            )}
                          />
                          {webhook.label}
                        </span>
                      }
                    />
                    <div className="p-4 sm:p-5">
                      {health.webhook_last_received_at ? (
                        <div className="space-y-2">
                          <div className="text-2xl font-bold tracking-tight text-ink">
                            {formatRelativeTime(health.webhook_last_received_at, locale)}
                          </div>
                          <div className="text-xs text-muted">
                            {formatDateTime(health.webhook_last_received_at, locale)}
                          </div>
                          <div className="mt-3 rounded-[4px] border border-line-soft bg-surface-2 px-3.5 py-3 text-[11px] text-muted">
                            {t('status.webhookHeartbeatBefore')}
                            <span className="font-mono text-ink">
                              system_kv.webhook_last_received_at
                            </span>
                            {t('status.webhookHeartbeatAfter')}
                          </div>
                        </div>
                      ) : (
                        <EmptyState
                          title={t('status.webhookEmptyTitle')}
                          description={t('status.webhookEmptyDesc')}
                          icon={<Radio className="h-5 w-5" aria-hidden="true" />}
                          className="py-6"
                        />
                      )}
                    </div>
                  </Panel>

                  <Panel className="lg:col-span-7">
                    <PanelHeader
                      title={t('status.orgConfigs')}
                      subtitle={t('status.orgConfigsSubtitle')}
                      icon={<GitBranch className="h-4 w-4" aria-hidden="true" />}
                      actions={
                        <span className="rounded-full border border-line-soft bg-surface-2 px-2 py-0.5 font-mono text-[10px] text-muted">
                          {health.org_configs.length}
                        </span>
                      }
                    />
                    {health.org_configs.length === 0 ? (
                      <EmptyState
                        title={t('status.orgConfigsEmptyTitle')}
                        description={t('status.orgConfigsEmptyDesc')}
                        icon={<GitBranch className="h-5 w-5" aria-hidden="true" />}
                      />
                    ) : (
                      <ul className="divide-y divide-line-soft">
                        {health.org_configs.map((config) => (
                          <li
                            key={config.github_org}
                            className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5"
                          >
                            <div className="min-w-0">
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="font-mono text-sm font-medium text-ink">
                                  {config.github_org}/.osdi
                                </span>
                                <a
                                  href={`https://github.com/${config.github_org}/.osdi/commit/${config.commit_sha}`}
                                  target="_blank"
                                  rel="noreferrer"
                                  className="inline-flex items-center gap-1.5 rounded-full border border-line-soft bg-signal-soft px-2 py-0.5 font-mono text-[10px] text-signal-ink transition hover:border-signal"
                                >
                                  <GitHubMark className="h-3 w-3" />
                                  {shortSha(config.commit_sha, 10)}
                                </a>
                              </div>
                              <div
                                className="mt-1 text-[11px] text-muted"
                                title={formatDateTime(config.pushed_at, locale)}
                              >
                                {t('status.pushed', {
                                  time: formatRelativeTime(config.pushed_at, locale),
                                })}
                              </div>
                            </div>
                            <Link
                              to={`/governance?org=${encodeURIComponent(config.github_org)}`}
                              className="text-[11px] font-semibold text-violet-ink transition hover:text-coral-ink"
                            >
                              {t('status.viewGovernance')}
                            </Link>
                          </li>
                        ))}
                      </ul>
                    )}
                    {missingOrgs.length > 0 ? (
                      <div className="border-t border-line-soft px-5 py-3 text-[11px] text-coral-ink">
                        {t('status.awaitingPush')}{' '}
                        <span className="font-mono">{missingOrgs.join(', ')}</span>
                      </div>
                    ) : null}
                  </Panel>
                </div>

                <Panel>
                  <PanelHeader
                    title={t('status.syncTasks')}
                    subtitle={t('status.syncTasksSubtitle')}
                    icon={<Server className="h-4 w-4" aria-hidden="true" />}
                    actions={
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="rounded-full border border-line-soft bg-surface-2 px-2 py-0.5 font-mono text-[10px] text-muted">
                          {t('status.tasksCount', { count: tasks.length })}
                        </span>
                        <span className="rounded-full border border-line-soft bg-violet-soft px-2 py-0.5 font-mono text-[10px] text-violet-ink">
                          {t('status.runningCount', {
                            count: tasks.filter((task) => task.status === 'running').length,
                          })}
                        </span>
                        <span
                          className={cn(
                            'rounded-full border px-2 py-0.5 font-mono text-[10px]',
                            errorCount > 0
                              ? 'border-line-soft bg-danger-soft text-danger'
                              : 'border-line-soft bg-surface-2 text-muted',
                          )}
                        >
                          {t('status.errorCount', { count: errorCount })}
                        </span>
                      </div>
                    }
                  />
                  {tasks.length === 0 ? (
                    <EmptyState
                      title={t('status.syncTasksEmptyTitle')}
                      description={t('status.syncTasksEmptyDesc')}
                      icon={<Radio className="h-5 w-5" aria-hidden="true" />}
                    />
                  ) : (
                    <div className="overflow-x-auto">
                      <table className="w-full min-w-[900px] text-left text-xs">
                        <thead>
                          <tr className="border-b border-line-soft text-[10px] uppercase tracking-wider text-muted">
                            <th className="px-5 py-3 font-semibold">{t('status.table.task')}</th>
                            <th className="px-4 py-3 font-semibold">{t('status.table.org')}</th>
                            <th className="px-4 py-3 font-semibold">
                              {t('status.table.priority')}
                            </th>
                            <th className="px-4 py-3 font-semibold">{t('status.table.status')}</th>
                            <th className="px-4 py-3 font-semibold">{t('status.table.cursor')}</th>
                            <th className="px-4 py-3 font-semibold">{t('status.table.lastRun')}</th>
                            <th className="px-4 py-3 font-semibold">{t('status.table.nextRun')}</th>
                            <th className="px-5 py-3 text-right font-semibold">
                              {t('status.table.errors')}
                            </th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-line-soft">
                          {tasks.map((task) => (
                            <tr
                              key={task.task_key}
                              className="align-top transition hover:bg-surface-2"
                            >
                              <td className="px-5 py-3.5">
                                <div className="max-w-[240px] break-all font-mono text-[11px] text-ink">
                                  {task.task_key}
                                </div>
                              </td>
                              <td className="px-4 py-3.5 font-mono text-[11px] text-muted">
                                {task.github_org}
                              </td>
                              <td className="px-4 py-3.5">
                                <PriorityBadge priority={task.priority} />
                              </td>
                              <td className="px-4 py-3.5">
                                <SyncStatusBadge status={task.status} />
                              </td>
                              <td className="px-4 py-3.5">
                                <div
                                  className="max-w-[220px] truncate font-mono text-[11px] text-muted"
                                  title={task.cursor ?? undefined}
                                >
                                  cursor: {task.cursor ?? '—'}
                                </div>
                                <div
                                  className="max-w-[220px] truncate font-mono text-[10px] text-muted"
                                  title={task.etag ?? undefined}
                                >
                                  etag: {task.etag ?? '—'}
                                </div>
                              </td>
                              <td
                                className="px-4 py-3.5 text-[11px] text-muted"
                                title={
                                  task.last_run_at
                                    ? formatDateTime(task.last_run_at, locale)
                                    : undefined
                                }
                              >
                                {task.last_run_at
                                  ? formatRelativeTime(task.last_run_at, locale)
                                  : t('status.never')}
                              </td>
                              <td
                                className="px-4 py-3.5 text-[11px] text-muted"
                                title={
                                  task.next_run_at
                                    ? formatDateTime(task.next_run_at, locale)
                                    : undefined
                                }
                              >
                                {task.next_run_at
                                  ? formatRelativeTime(task.next_run_at, locale)
                                  : '—'}
                              </td>
                              <td className="px-5 py-3.5 text-right">
                                <span
                                  className={cn(
                                    'inline-flex rounded-full border px-2 py-0.5 font-mono text-[10px]',
                                    task.error_count > 0 || task.last_error
                                      ? 'border-line-soft bg-danger-soft text-danger'
                                      : 'border-line-soft bg-surface-2 text-muted',
                                  )}
                                >
                                  {task.error_count}
                                </span>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </Panel>

                <Panel>
                  <PanelHeader
                    title={t('status.syncErrors')}
                    subtitle={t('status.syncErrorsSubtitle')}
                    icon={<AlertTriangle className="h-4 w-4" aria-hidden="true" />}
                    actions={
                      <span
                        className={cn(
                          'rounded-full border px-2.5 py-0.5 font-mono text-[10px]',
                          errorCount > 0
                            ? 'border-line-soft bg-danger-soft text-danger'
                            : 'border-line-soft bg-signal-soft text-signal-ink',
                        )}
                      >
                        {errorCount === 1
                          ? t('status.errorOne', { count: errorCount })
                          : t('status.errorMany', { count: errorCount })}
                      </span>
                    }
                  />
                  {errorCount === 0 ? (
                    <div className="flex items-center gap-3 px-5 py-5 text-xs text-ink">
                      <CheckCircle2 className="h-4 w-4 text-signal" aria-hidden="true" />
                      {t('status.allHealthy')}
                    </div>
                  ) : (
                    <ul className="space-y-3 p-4 sm:p-5">
                      {errors.map((task) => (
                        <li
                          key={task.task_key}
                          className="rounded-[4px] border border-danger bg-danger-soft p-4"
                        >
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="break-all font-mono text-xs font-medium text-ink">
                              {task.task_key}
                            </span>
                            <SyncStatusBadge status={task.status} />
                            <span className="rounded-full border border-line-soft bg-surface px-2 py-0.5 font-mono text-[10px] text-danger">
                              {t('status.taskErrors', { count: task.error_count })}
                            </span>
                            <span className="ml-auto text-[11px] text-muted">
                              {task.last_run_at
                                ? formatRelativeTime(task.last_run_at, locale)
                                : t('status.neverRan')}
                            </span>
                          </div>
                          <div className="mt-1 text-[11px] text-muted">
                            {t('status.orgLabel')}{' '}
                            <span className="font-mono text-ink">{task.github_org}</span>
                          </div>
                          {task.last_error ? (
                            <pre className="osdi-scroll-thin mt-2.5 max-h-40 overflow-auto whitespace-pre-wrap rounded-[4px] border border-danger bg-surface p-3 font-mono text-[11px] leading-relaxed text-ink">
                              {task.last_error}
                            </pre>
                          ) : (
                            <p className="mt-2 text-[11px] text-muted">
                              {t('status.nonZeroError')}
                            </p>
                          )}
                        </li>
                      ))}
                    </ul>
                  )}
                </Panel>
              </>
            );
          })()}
        </div>
      ) : null}
    </div>
  );
}
