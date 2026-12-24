import { Activity, ShieldAlert } from 'lucide-react';
import { useLocale } from '../i18n/LocaleContext';
import type { MessageKey } from '../i18n/messages';
import { formatDateTime, formatRelativeTime } from '../lib/format';
import type { EventItem, EventsResponse } from '../lib/types';
import { EmptyState, ErrorState, LoadingState, Panel, PanelHeader } from './States';

const SOURCE_STYLES: Record<string, string> = {
  github: 'border-line-soft bg-violet-soft text-violet-ink',
  discord: 'border-line-soft bg-coral-soft text-coral-ink',
  osdi: 'border-line-soft bg-signal-soft text-signal-ink',
};

const FULL_SHA_RE = /\b[0-9a-f]{40}\b/i;
const SHORTEN_SHA_RE = /\b([0-9a-f]{7})[0-9a-f]{33}\b/gi;

function payloadRecord(event: EventItem): Record<string, unknown> {
  const value = event.payload;
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return {};
}

function shortenCommitShas(value: string): string {
  return value.replace(SHORTEN_SHA_RE, '$1');
}

function commitInfo(
  event: EventItem,
  payload: Record<string, unknown>,
): { fullSha: string; shortSha: string } | null {
  const payloadSha = typeof payload.commit_sha === 'string' ? payload.commit_sha.trim() : '';
  if (payloadSha) {
    return { fullSha: payloadSha, shortSha: payloadSha.slice(0, 7) };
  }
  for (const candidate of [event.target_uri ?? '', event.summary]) {
    const match = candidate.match(FULL_SHA_RE);
    if (match) return { fullSha: match[0], shortSha: match[0].slice(0, 7) };
  }
  const shortMatch = event.summary.match(/\bat\s+([0-9a-f]{7,40})\b/i);
  if (shortMatch) {
    return { fullSha: shortMatch[1], shortSha: shortMatch[1].slice(0, 7) };
  }
  return null;
}

function configOrg(event: EventItem, payload: Record<string, unknown>): string {
  if (event.github_org) return event.github_org;
  const payloadOrg = typeof payload.github_org === 'string' ? payload.github_org.trim() : '';
  if (payloadOrg) return payloadOrg;
  const match = event.summary.match(/Configuration synced for ([^\s]+)/i);
  if (match?.[1]) return match[1].replace(/[.,;:]+$/, '');
  if (event.repo_full_name) return event.repo_full_name.split('/')[0];
  return '—';
}

function eventTypeKey(eventType: string): MessageKey | null {
  if (eventType === 'config.synced') return 'events.type.configSynced';
  if (eventType === 'team.edited') return 'events.type.teamEdited';
  if (eventType.startsWith('team.')) return 'events.type.team';
  if (eventType.startsWith('membership.')) return 'events.type.membership';
  if (eventType.startsWith('repository.')) return 'events.type.repository';
  if (eventType.startsWith('label.')) return 'events.type.label';
  if (eventType.startsWith('organization.')) return 'events.type.organization';
  if (eventType.startsWith('installation.')) return 'events.type.installation';
  if (eventType.startsWith('issue_comment.')) return 'events.type.comment';
  if (eventType.startsWith('issues.')) return 'events.type.issue';
  if (eventType.startsWith('pull_request.')) return 'events.type.pullRequest';
  if (eventType.startsWith('discussion.')) return 'events.type.discussion';
  if (eventType.startsWith('release.')) return 'events.type.release';
  return null;
}

function actorLabel(event: EventItem, t: ReturnType<typeof useLocale>['t']): string | null {
  if (!event.actor) return null;
  if (event.actor === 'github-sync' || event.actor === 'github-webhook') {
    return t('events.actor.githubApp');
  }
  return `@${event.actor}`;
}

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
          {data.events.map((event) => {
            const payload = payloadRecord(event);
            const isConfigSynced = event.event_type === 'config.synced';
            const commit = isConfigSynced ? commitInfo(event, payload) : null;
            const members =
              typeof payload.members === 'number' && Number.isFinite(payload.members)
                ? payload.members
                : null;
            const sources =
              typeof payload.sources === 'number' && Number.isFinite(payload.sources)
                ? payload.sources
                : null;
            const typeKey = eventTypeKey(event.event_type);
            const typeLabel = typeKey ? t(typeKey) : event.event_type;
            const summary = isConfigSynced
              ? t('events.syncedSummary', { org: configOrg(event, payload) })
              : shortenCommitShas(event.summary);
            const actor = actorLabel(event, t);
            return (
              <li key={event.id} className="px-5 py-3.5 transition hover:bg-surface-2">
                <div className="flex flex-wrap items-center gap-2">
                  <span
                    className={`inline-flex items-center rounded-[4px] border px-1.5 py-0.5 font-mono text-[10px] uppercase ${
                      SOURCE_STYLES[event.source] ?? 'border-line-soft bg-surface-2 text-muted'
                    }`}
                  >
                    {event.source}
                  </span>
                  <span
                    className={
                      typeKey
                        ? 'inline-flex items-center rounded-full border border-line-soft bg-violet-soft px-2 py-0.5 text-[10px] font-semibold text-violet-ink'
                        : 'break-all font-mono text-[11px] font-semibold text-violet-ink'
                    }
                    title={typeKey ? event.event_type : undefined}
                  >
                    {typeLabel}
                  </span>
                  <span
                    className="ml-auto text-[11px] text-muted"
                    title={formatDateTime(event.occurred_at, locale)}
                  >
                    {formatRelativeTime(event.occurred_at, locale)}
                  </span>
                </div>
                <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1.5">
                  <p className="min-w-0 break-words text-sm text-ink [overflow-wrap:anywhere]">
                    {summary}
                  </p>
                  {commit ? (
                    <code
                      title={commit.fullSha}
                      className="inline-flex shrink-0 items-center rounded-[3px] border border-line-soft bg-surface-2 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-violet-ink"
                    >
                      {commit.shortSha}
                    </code>
                  ) : null}
                </div>
                <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-muted">
                  <span className="break-all font-mono">
                    {event.repo_full_name || event.github_org}
                  </span>
                  {actor ? (
                    <>
                      <span aria-hidden="true">·</span>
                      <span>{actor}</span>
                    </>
                  ) : null}
                  {members !== null ? (
                    <span className="inline-flex items-center rounded-full border border-line-soft bg-surface-2 px-2 py-0.5 text-[10px] font-medium text-muted">
                      {members === 1
                        ? t('events.members.one', { count: members })
                        : t('events.members.many', { count: members })}
                    </span>
                  ) : null}
                  {sources !== null && sources > 0 ? (
                    <span className="inline-flex items-center rounded-full border border-line-soft bg-surface-2 px-2 py-0.5 text-[10px] font-medium text-muted">
                      {sources === 1
                        ? t('events.sources.one', { count: sources })
                        : t('events.sources.many', { count: sources })}
                    </span>
                  ) : null}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </Panel>
  );
}
