import {
  ArrowRight,
  CircleDot,
  ExternalLink,
  GitPullRequest,
  Inbox,
  MessageCircle,
} from 'lucide-react';
import { Link } from 'react-router-dom';
import { useOrg } from '../context/OrgContext';
import { useLocale } from '../i18n/LocaleContext';
import type { MessageKey } from '../i18n/messages';
import { formatRelativeTime, truncate } from '../lib/format';
import type { Thread, TriageResponse } from '../lib/types';
import { safeExternalUrl } from '../lib/url';
import { StateBadge } from './Badges';
import { ErrorState, LoadingState, Panel, PanelHeader } from './States';

interface TriageSection {
  key: 'unanswered_community' | 'unlabeled_issues' | 'pending_reviews';
  kind: string;
  titleKey: MessageKey;
  descKey: MessageKey;
  icon: typeof MessageCircle;
  tone: string;
  countTone: string;
}

const SECTIONS: TriageSection[] = [
  {
    key: 'unanswered_community',
    kind: 'discord_post',
    titleKey: 'triage.section.unanswered.title',
    descKey: 'triage.section.unanswered.desc',
    icon: MessageCircle,
    tone: 'border-line bg-violet-soft text-violet',
    countTone: 'border-line bg-violet-soft text-violet-ink',
  },
  {
    key: 'unlabeled_issues',
    kind: 'issue',
    titleKey: 'triage.section.unlabeled.title',
    descKey: 'triage.section.unlabeled.desc',
    icon: CircleDot,
    tone: 'border-line bg-signal-soft text-signal',
    countTone: 'border-line bg-signal-soft text-signal-ink',
  },
  {
    key: 'pending_reviews',
    kind: 'pr',
    titleKey: 'triage.section.pending.title',
    descKey: 'triage.section.pending.desc',
    icon: GitPullRequest,
    tone: 'border-line bg-coral-soft text-coral',
    countTone: 'border-line bg-coral-soft text-coral-ink',
  },
];

function exploreHref(options: { org?: string | null; kind?: string; uri?: string }): string {
  const params = new URLSearchParams();
  if (options.uri) params.set('uri', options.uri);
  if (options.org) params.set('org', options.org);
  if (options.kind) params.set('kind', options.kind);
  const query = params.toString();
  return query ? `/explore?${query}` : '/explore';
}

function TriageItem({
  thread,
  selectedOrg,
  kind,
}: {
  thread: Thread;
  selectedOrg: string | null;
  kind: string;
}) {
  const { t, locale } = useLocale();
  const to = exploreHref({ uri: thread.uri, org: selectedOrg, kind });
  const threadUrl = safeExternalUrl(thread.url);
  return (
    <li className="group flex items-start gap-2 px-4 py-3 transition hover:bg-surface-2">
      <Link to={to} className="min-w-0 flex-1">
        <div className="text-sm font-medium leading-snug text-ink transition group-hover:text-violet-ink">
          {truncate(thread.title, 90)}
        </div>
        <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-muted">
          <StateBadge state={thread.state} />
          <span>@{thread.author_handle}</span>
          {thread.repo_full_name ? (
            <>
              <span aria-hidden="true">·</span>
              <span className="font-mono">{thread.repo_full_name}</span>
            </>
          ) : null}
          <span aria-hidden="true">·</span>
          <span>{formatRelativeTime(thread.updated_at, locale)}</span>
          {thread.comment_count > 0 ? (
            <>
              <span aria-hidden="true">·</span>
              <span>{t('triage.comments', { count: thread.comment_count })}</span>
            </>
          ) : null}
        </div>
      </Link>
      {threadUrl ? (
        <a
          href={threadUrl}
          target="_blank"
          rel="noreferrer"
          className="mt-0.5 rounded-[4px] p-1.5 text-muted opacity-70 transition hover:bg-surface-2 hover:text-violet group-hover:opacity-100"
          title={t('explore.openSourceTitle')}
          aria-label={t('explore.openSourceAria', { title: thread.title })}
        >
          <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
        </a>
      ) : null}
    </li>
  );
}

export function TriageWidget({
  data,
  isLoading,
  error,
  onRetry,
}: {
  data?: TriageResponse;
  isLoading: boolean;
  error: unknown;
  onRetry?: () => void;
}) {
  const { selectedOrg } = useOrg();
  const { t } = useLocale();

  if (isLoading) return <LoadingState label={t('triage.loading')} />;
  if (error) return <ErrorState error={error} title={t('triage.errorTitle')} onRetry={onRetry} />;
  if (!data) return null;

  const total =
    data.unanswered_community.length + data.unlabeled_issues.length + data.pending_reviews.length;

  return (
    <Panel>
      <PanelHeader
        title={t('triage.title')}
        subtitle={t('triage.subtitle')}
        icon={<CircleDot className="h-4 w-4" aria-hidden="true" />}
        actions={
          <span className="rounded-full border border-line-soft bg-surface-2 px-2.5 py-0.5 font-mono text-[10px] text-muted">
            {total === 1
              ? t('triage.openItemsOne', { count: total })
              : t('triage.openItemsMany', { count: total })}
          </span>
        }
      />
      {total === 0 ? (
        <div className="flex flex-col items-center justify-center px-6 py-10 text-center">
          <div className="mb-3 flex h-11 w-11 items-center justify-center rounded-[4px] border-2 border-line bg-signal-soft text-signal shadow-brutal-sm">
            <Inbox className="h-5 w-5" aria-hidden="true" />
          </div>
          <p className="text-sm font-semibold text-ink">{t('triage.inboxZero')}</p>
          <p className="mt-1 text-xs text-muted">{t('triage.inboxZeroDesc')}</p>
        </div>
      ) : (
        <div className="grid gap-px bg-line-soft md:grid-cols-3">
          {SECTIONS.map((section) => {
            const items = data[section.key];
            const Icon = section.icon;
            return (
              <div key={section.key} className="bg-surface">
                <div className="flex items-center justify-between gap-2 px-4 py-3">
                  <div className="flex min-w-0 items-center gap-2.5">
                    <span
                      className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-[4px] border ${section.tone}`}
                    >
                      <Icon className="h-4 w-4" aria-hidden="true" />
                    </span>
                    <div className="min-w-0">
                      <h3 className="truncate text-xs font-semibold text-ink">
                        {t(section.titleKey)}
                      </h3>
                      <p className="truncate text-[10px] text-muted">{t(section.descKey)}</p>
                    </div>
                  </div>
                  <span
                    className={`shrink-0 rounded-full border px-2 py-0.5 font-mono text-[11px] font-semibold ${section.countTone}`}
                  >
                    {items.length}
                  </span>
                </div>
                {items.length === 0 ? (
                  <p className="px-4 pb-4 pt-1 text-xs text-muted">{t('triage.nothingPending')}</p>
                ) : (
                  <ul className="divide-y divide-line-soft border-t border-line-soft">
                    {items.slice(0, 5).map((thread) => (
                      <TriageItem
                        key={thread.uri}
                        thread={thread}
                        selectedOrg={selectedOrg}
                        kind={section.kind}
                      />
                    ))}
                  </ul>
                )}
                <div className="flex items-center justify-between px-4 py-2.5 text-[11px]">
                  <span className="text-muted">
                    {items.length > 5
                      ? t('triage.more', { count: items.length - 5 })
                      : t('triage.live')}
                  </span>
                  <Link
                    to={exploreHref({ org: selectedOrg, kind: section.kind })}
                    className="inline-flex items-center gap-1 font-medium text-violet-ink transition hover:text-coral-ink"
                  >
                    {t('triage.exploreAll')}
                    <ArrowRight className="h-3 w-3" aria-hidden="true" />
                  </Link>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </Panel>
  );
}
