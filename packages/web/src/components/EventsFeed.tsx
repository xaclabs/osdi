import { Activity, ShieldAlert } from 'lucide-react';
import { useLocale } from '../i18n/LocaleContext';
import { formatDateTime, formatRelativeTime } from '../lib/format';
import type { EventsResponse } from '../lib/types';
import { EmptyState, ErrorState, LoadingState, Panel, PanelHeader } from './States';

const SOURCE_STYLES: Record<string, string> = {
  github: 'border-line-soft bg-violet-soft text-violet-ink',
  discord: 'border-line-soft bg-coral-soft text-coral-ink',
  osdi: 'border-line-soft bg-signal-soft text-signal-ink',
};

export function EventsFeed({
  data,
  isLoading,
  error,
  onRetry,
}: {
  data?: EventsResponse;
  isLoading: boolean;
  error: unknown;
  onRetry?: () => void;
}) {
  const { t, locale } = useLocale();
  if (isLoading) return <LoadingState label={t('events.loading')} />;
  if (error) return <ErrorState error={error} title={t('events.errorTitle')} onRetry={onRetry} />;
  if (!data) return null;

  if (data.enabled === false) {
    return (
      <Panel>
        <PanelHeader
          title={t('events.title')}
          subtitle={t('events.subtitleDisabled')}
          icon={<Activity className="h-4 w-4" aria-hidden="true" />}
        />
        <div className="flex flex-col items-center justify-center px-6 py-10 text-center">
          <div className="mb-3 flex h-11 w-11 items-center justify-center rounded-[4px] border-2 border-line bg-surface-2 text-muted shadow-brutal-sm">
            <ShieldAlert className="h-5 w-5" aria-hidden="true" />
          </div>
          <div className="flex items-center gap-2">
            <span className="rounded-full border border-line-soft bg-surface-2 px-2.5 py-0.5 text-xs font-semibold text-ink">
              {t('events.disabled')}
            </span>
          </div>
          <p className="mt-2 max-w-sm text-xs leading-relaxed text-muted">
            {t('events.disabledBefore')}
            <span className="font-mono">{t('events.disabledCode')}</span>
            {t('events.disabledAfter')}
          </p>
        </div>
      </Panel>
    );
  }

  return (
    <Panel>
      <PanelHeader
        title={t('events.title')}
        subtitle={t('events.subtitle')}
        icon={<Activity className="h-4 w-4" aria-hidden="true" />}
        actions={
          <div className="flex items-center gap-2">
            {data.mode ? (
              <span className="rounded-full border border-line-soft bg-violet-soft px-2 py-0.5 font-mono text-[10px] uppercase text-violet-ink">
                {data.mode}
              </span>
            ) : null}
            <span className="rounded-full border border-line-soft bg-surface-2 px-2 py-0.5 font-mono text-[10px] text-muted">
              {data.total ?? data.events.length}
            </span>
          </div>
        }
      />
      {data.events.length === 0 ? (
        <EmptyState title={t('events.emptyTitle')} description={t('events.emptyDesc')} />
      ) : (
        <ul className="divide-y divide-line-soft">
          {data.events.map((event) => (
            <li key={event.id} className="px-5 py-3.5 transition hover:bg-surface-2">
              <div className="flex flex-wrap items-center gap-2">
                <span
                  className={`inline-flex items-center rounded-[4px] border px-1.5 py-0.5 font-mono text-[10px] uppercase ${
                    SOURCE_STYLES[event.source] ?? 'border-line-soft bg-surface-2 text-muted'
                  }`}
                >
                  {event.source}
                </span>
                <span className="break-all font-mono text-[11px] font-semibold text-violet-ink">
                  {event.event_type}
                </span>
                <span
                  className="ml-auto text-[11px] text-muted"
                  title={formatDateTime(event.occurred_at, locale)}
                >
                  {formatRelativeTime(event.occurred_at, locale)}
                </span>
              </div>
              <p className="mt-1.5 break-words text-sm text-ink [overflow-wrap:anywhere]">
                {event.summary}
              </p>
              <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-muted">
                <span className="break-all font-mono">
                  {event.repo_full_name || event.github_org}
                </span>
                {event.actor ? (
                  <>
                    <span aria-hidden="true">·</span>
                    <span>@{event.actor}</span>
                  </>
                ) : null}
              </div>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}
