import { useQuery } from '@tanstack/react-query';
import {
  ArrowRight,
  ChevronRight,
  ExternalLink,
  Link2,
  MessageCircle,
  Network,
  X,
} from 'lucide-react';
import { useEffect } from 'react';
import { createPortal } from 'react-dom';
import { Link } from 'react-router-dom';
import type { TranslateFn } from '../i18n/LocaleContext';
import { useLocale } from '../i18n/LocaleContext';
import { getContext } from '../lib/api';
import { formatDateTime, formatRelativeTime, truncate } from '../lib/format';
import { queryKeys } from '../lib/queries';
import { formatThreadUri, threadUriKind } from '../lib/threadUri';
import type { ContextResponse, OrgGroup, Thread, ThreadComment, ThreadLink } from '../lib/types';
import { safeExternalUrl } from '../lib/url';
import {
  ContributorAvatar,
  GroupKindBadge,
  KindBadge,
  KindIcon,
  LabelChip,
  ReviewStateBadge,
  StateBadge,
} from './Badges';
import { MarkdownContent } from './MarkdownContent';
import { EmptyState, ErrorState, LoadingState, SkeletonBlock } from './States';

export interface ThreadDetailDrawerProps {
  uri: string;
  trail: string[];
  threadsByUri: Map<string, Thread>;
  onClose: () => void;
  onOpenUri: (uri: string) => void;
  onJumpTrail: (index: number) => void;
}

function commentKindLabel(kind: string, t: TranslateFn): string {
  switch (kind) {
    case 'comment':
      return t('thread.comment.comment');
    case 'pr_review':
      return t('thread.comment.prReview');
    case 'discussion_comment':
      return t('thread.comment.discussionComment');
    case 'discord_reply':
      return t('thread.comment.discordReply');
    default:
      return kind.replace(/_/g, ' ');
  }
}

function CommentItem({ comment }: { comment: ThreadComment }) {
  const { t, locale } = useLocale();
  const login = comment.author_github_login || comment.author_handle;
  const commentUrl = safeExternalUrl(comment.url);
  return (
    <li className="relative">
      <span
        className="absolute -left-[25px] top-1.5 flex h-3 w-3 items-center justify-center rounded-full border border-line bg-surface"
        aria-hidden="true"
      >
        <span className="h-1 w-1 rounded-full bg-muted" />
      </span>
      <div className="rounded-[4px] border border-line-soft bg-surface-2 p-3.5">
        <div className="flex flex-wrap items-center gap-2">
          <ContributorAvatar login={login} size="xs" />
          {comment.author_github_login ? (
            <Link
              to={`/c/${encodeURIComponent(comment.author_github_login)}`}
              className="text-xs font-medium text-ink transition hover:text-violet-ink"
            >
              @{comment.author_github_login}
            </Link>
          ) : (
            <span className="text-xs font-medium text-ink">
              {comment.author_handle}
              {comment.is_bot ? t('thread.botSuffix') : ''}
            </span>
          )}
          <span className="rounded border border-line-soft bg-surface px-1.5 py-0.5 text-[10px] text-muted">
            {commentKindLabel(comment.kind, t)}
          </span>
          {comment.review_state ? <ReviewStateBadge state={comment.review_state} /> : null}
          {comment.is_answer ? (
            <span className="rounded-full border border-line-soft bg-amber-soft px-2 py-0.5 text-[10px] font-medium text-amber">
              {t('thread.acceptedAnswer')}
            </span>
          ) : null}
          <span
            className="ml-auto text-[11px] text-muted"
            title={formatDateTime(comment.created_at, locale)}
          >
            {formatRelativeTime(comment.created_at, locale)}
          </span>
        </div>
        {comment.body ? (
          <MarkdownContent content={comment.body} compact className="mt-2" />
        ) : (
          <p className="mt-2 text-xs italic text-muted">{t('thread.noCommentBody')}</p>
        )}
        {commentUrl ? (
          <a
            href={commentUrl}
            target="_blank"
            rel="noreferrer"
            className="mt-2 inline-flex items-center gap-1 text-[11px] text-violet-ink transition hover:text-coral-ink"
          >
            {t('thread.viewOnSource')}
            <ExternalLink className="h-3 w-3" aria-hidden="true" />
          </a>
        ) : null}
      </div>
    </li>
  );
}

function GroupSummaryCard({ group }: { group: OrgGroup }) {
  const { t } = useLocale();
  const leads = group.leads ?? [];
  const members = group.members ?? [];
  return (
    <div className="rounded-[4px] border border-line-soft bg-surface-2 p-3.5">
      <div className="flex flex-wrap items-center gap-2">
        <GroupKindBadge kind={group.kind} />
        <span className="font-mono text-xs font-semibold text-ink">{group.key}</span>
        <span className="ml-auto font-mono text-[10px] text-muted">
          {leads.length === 1
            ? t('thread.leadOne', { count: leads.length })
            : t('thread.leadMany', { count: leads.length })}{' '}
          ·{' '}
          {members.length === 1
            ? t('thread.memberOne', { count: members.length })
            : t('thread.memberMany', { count: members.length })}
        </span>
      </div>
      {group.description ? <p className="mt-1.5 text-xs text-muted">{group.description}</p> : null}
      <div className="mt-2 flex flex-wrap gap-1.5 text-[10px]">
        {leads.map((lead) => (
          <span
            key={`lead-${lead}`}
            className="rounded-full border border-line-soft bg-amber-soft px-2 py-0.5 text-amber"
          >
            {t('thread.leadPrefix', { login: lead })}
          </span>
        ))}
        {members.slice(0, 8).map((member) => (
          <span
            key={`member-${member}`}
            className="rounded-full border border-line-soft bg-surface px-2 py-0.5 text-muted"
          >
            @{member}
          </span>
        ))}
        {members.length > 8 ? (
          <span className="text-muted">{t('thread.more', { count: members.length - 8 })}</span>
        ) : null}
      </div>
    </div>
  );
}

function FlowNode({
  uri,
  threadsByUri,
  current,
  label,
  onOpenUri,
}: {
  uri: string;
  threadsByUri: Map<string, Thread>;
  current: boolean;
  label: string;
  onOpenUri: (uri: string) => void;
}) {
  const kind = threadsByUri.get(uri)?.kind ?? threadUriKind(uri);
  return (
    <button
      type="button"
      onClick={() => {
        if (!current) onOpenUri(uri);
      }}
      disabled={current}
      title={`${label} · ${uri}`}
      className={`inline-flex max-w-[230px] items-center gap-1.5 rounded-[4px] border px-2.5 py-1.5 text-[11px] transition ${
        current
          ? 'cursor-default border-line bg-violet-soft text-violet-ink shadow-brutal-sm'
          : 'border-line-soft bg-surface text-muted hover:border-line hover:text-ink'
      }`}
    >
      <KindIcon kind={kind} className="h-3 w-3 shrink-0" />
      <span className="truncate">{label}</span>
    </button>
  );
}

function CausalBreadcrumbs({
  context,
  threadsByUri,
  onOpenUri,
}: {
  context: ContextResponse;
  threadsByUri: Map<string, Thread>;
  onOpenUri: (uri: string) => void;
}) {
  const { t } = useLocale();
  const { thread, links } = context;
  const knownThreads = new Map(threadsByUri);
  knownThreads.set(thread.uri, thread);
  const inbound = links.inbound ?? [];
  const outbound = links.outbound ?? [];
  const allLinks: Array<ThreadLink & { direction: 'inbound' | 'outbound' }> = [
    ...inbound.map((link) => ({ ...link, direction: 'inbound' as const })),
    ...outbound.map((link) => ({ ...link, direction: 'outbound' as const })),
  ];

  const labelFor = (uri: string): string => {
    if (uri === thread.uri) return thread.title;
    const known = threadsByUri.get(uri);
    return known ? known.title : formatThreadUri(uri);
  };

  return (
    <section>
      <div className="mb-2 flex items-center justify-between gap-2">
        <h3 className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-muted">
          <Link2 className="h-3.5 w-3.5 text-violet" aria-hidden="true" />
          {t('thread.causalTitle')}
        </h3>
        <span className="rounded-full border border-line-soft bg-surface-2 px-2 py-0.5 font-mono text-[10px] text-muted">
          {t('thread.causalCount', { inbound: inbound.length, outbound: outbound.length })}
        </span>
      </div>

      {allLinks.length === 0 ? (
        <div className="rounded-[4px] border border-dashed border-line-soft bg-surface-2 px-4 py-5 text-center text-xs text-muted">
          {t('thread.causalEmpty')}
        </div>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-x-2 gap-y-2 rounded-[4px] border border-line-soft bg-surface-2 p-3.5">
            {inbound.map((link) => (
              <span key={`${link.from_uri}-${link.relation}`} className="flex items-center gap-1.5">
                <FlowNode
                  uri={link.from_uri}
                  threadsByUri={knownThreads}
                  current={link.from_uri === thread.uri}
                  label={labelFor(link.from_uri)}
                  onOpenUri={onOpenUri}
                />
                <span className="inline-flex items-center gap-0.5 rounded-[4px] border border-line-soft bg-coral-soft px-1.5 py-0.5 font-mono text-[10px] text-coral-ink">
                  {link.relation}
                  <ArrowRight className="h-3 w-3" aria-hidden="true" />
                </span>
              </span>
            ))}

            <FlowNode
              uri={thread.uri}
              threadsByUri={knownThreads}
              current
              label={truncate(thread.title, 44)}
              onOpenUri={onOpenUri}
            />

            {outbound.map((link) => (
              <span key={`${link.to_uri}-${link.relation}`} className="flex items-center gap-1.5">
                <span className="inline-flex items-center gap-0.5 rounded-[4px] border border-line-soft bg-violet-soft px-1.5 py-0.5 font-mono text-[10px] text-violet-ink">
                  {link.relation}
                  <ArrowRight className="h-3 w-3" aria-hidden="true" />
                </span>
                <FlowNode
                  uri={link.to_uri}
                  threadsByUri={knownThreads}
                  current={link.to_uri === thread.uri}
                  label={labelFor(link.to_uri)}
                  onOpenUri={onOpenUri}
                />
              </span>
            ))}
          </div>

          <ul className="mt-2.5 space-y-1.5">
            {allLinks.map((link) => {
              const other = link.direction === 'inbound' ? link.from_uri : link.to_uri;
              return (
                <li
                  key={`${link.direction}-${link.from_uri}-${link.to_uri}-${link.relation}`}
                  className="flex flex-wrap items-center gap-2 rounded-[4px] border border-line-soft bg-surface-2 px-3 py-2 text-[11px] text-muted"
                >
                  <span
                    className={`rounded border px-1.5 py-0.5 font-mono text-[10px] ${
                      link.direction === 'inbound'
                        ? 'border-line-soft bg-coral-soft text-coral-ink'
                        : 'border-line-soft bg-violet-soft text-violet-ink'
                    }`}
                  >
                    {link.direction}
                  </span>
                  <span className="font-mono text-ink">{link.relation}</span>
                  <span className="min-w-0 flex-1 truncate font-mono text-muted">{other}</span>
                  <button
                    type="button"
                    onClick={() => onOpenUri(other)}
                    className="inline-flex items-center gap-1 rounded-[4px] border border-line-soft bg-surface px-2 py-0.5 text-[11px] text-ink transition hover:border-line hover:text-violet-ink"
                  >
                    {t('thread.open')}
                    <ChevronRight className="h-3 w-3" aria-hidden="true" />
                  </button>
                </li>
              );
            })}
          </ul>
        </>
      )}
    </section>
  );
}

export function ThreadDetailDrawer({
  uri,
  trail,
  threadsByUri,
  onClose,
  onOpenUri,
  onJumpTrail,
}: ThreadDetailDrawerProps) {
  const { t, locale } = useLocale();
  const contextQuery = useQuery({
    queryKey: queryKeys.context(uri),
    queryFn: () => getContext(uri),
    enabled: Boolean(uri),
    retry: false,
  });

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKeyDown);
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      document.body.style.overflow = previousOverflow;
    };
  }, [onClose]);

  const context = contextQuery.data;
  const thread = context?.thread;
  const threadUrl = safeExternalUrl(thread?.url);

  const trailLabel = (item: string): string => {
    if (thread && item === thread.uri) return thread.title;
    const known = threadsByUri.get(item);
    if (known) return known.title;
    return formatThreadUri(item);
  };

  return createPortal(
    <div
      className="fixed inset-0 z-50 flex justify-end"
      role="dialog"
      aria-modal="true"
      aria-label={t('thread.dialogAria')}
    >
      <div
        className="absolute inset-0 bg-black/50 backdrop-blur-sm"
        onClick={onClose}
        aria-hidden="true"
      />
      <aside className="relative flex h-full w-full max-w-xl flex-col border-l-2 border-line bg-surface text-ink shadow-2xl">
        <div className="flex items-start justify-between gap-3 border-b border-line-soft px-5 py-4">
          <div className="min-w-0">
            <div className="text-[10px] font-bold uppercase tracking-[0.18em] text-violet-ink">
              {t('thread.bundle')}
            </div>
            <div className="mt-0.5 truncate font-mono text-[11px] text-muted" title={uri}>
              {uri}
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={t('thread.closeAria')}
            className="rounded-[4px] border-2 border-line bg-surface p-1.5 text-ink shadow-brutal-sm transition hover:-translate-y-0.5 hover:bg-surface-2"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto px-5 py-5">
          {trail.length > 1 ? (
            <nav
              aria-label={t('thread.breadcrumbAria')}
              className="mb-4 flex items-center gap-1 overflow-x-auto rounded-[4px] border border-line-soft bg-surface-2 px-3 py-2 text-[11px]"
            >
              {trail.map((item, index) => {
                const current = item === uri;
                return (
                  <span key={item} className="flex shrink-0 items-center gap-1">
                    {index > 0 ? (
                      <ChevronRight className="h-3 w-3 text-muted" aria-hidden="true" />
                    ) : null}
                    <button
                      type="button"
                      onClick={() => onJumpTrail(index)}
                      disabled={current}
                      className={`max-w-[170px] truncate rounded px-1.5 py-0.5 transition ${
                        current
                          ? 'bg-violet-soft font-medium text-violet-ink'
                          : 'text-muted hover:bg-surface hover:text-ink'
                      }`}
                      title={trailLabel(item)}
                    >
                      {trailLabel(item)}
                    </button>
                  </span>
                );
              })}
            </nav>
          ) : null}

          {contextQuery.isLoading ? (
            <div className="space-y-4">
              <LoadingState label={t('thread.loading')} />
              <SkeletonBlock className="h-40" />
              <SkeletonBlock className="h-28" />
            </div>
          ) : contextQuery.error ? (
            <ErrorState
              error={contextQuery.error}
              title={t('thread.errorTitle')}
              onRetry={() => void contextQuery.refetch()}
            />
          ) : context && thread ? (
            <div className="space-y-6">
              <section>
                <div className="flex flex-wrap items-center gap-2">
                  <KindBadge kind={thread.kind} />
                  <StateBadge state={thread.state} />
                  {thread.is_bot ? (
                    <span className="rounded border border-line-soft bg-surface-2 px-1.5 py-0.5 text-[10px] text-muted">
                      {t('common.bot')}
                    </span>
                  ) : null}
                  {thread.labels.map((label) => (
                    <LabelChip key={label} name={label} />
                  ))}
                </div>
                <h2 className="mt-3 text-lg font-bold leading-snug tracking-tight text-ink">
                  {thread.title}
                </h2>
                <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted">
                  {thread.author_github_login ? (
                    <Link
                      to={`/c/${encodeURIComponent(thread.author_github_login)}`}
                      className="text-ink transition hover:text-violet-ink"
                    >
                      @{thread.author_github_login}
                    </Link>
                  ) : (
                    <span className="text-ink">@{thread.author_handle}</span>
                  )}
                  {thread.repo_full_name ? (
                    <>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono text-muted">{thread.repo_full_name}</span>
                    </>
                  ) : null}
                  {thread.number ? (
                    <>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono">#{thread.number}</span>
                    </>
                  ) : null}
                  <span aria-hidden="true">·</span>
                  <span title={formatDateTime(thread.created_at, locale)}>
                    {t('thread.opened', { time: formatRelativeTime(thread.created_at, locale) })}
                  </span>
                  <span aria-hidden="true">·</span>
                  <span title={formatDateTime(thread.updated_at, locale)}>
                    {t('thread.updated', { time: formatRelativeTime(thread.updated_at, locale) })}
                  </span>
                </div>
                <div className="mt-3 flex flex-wrap items-center gap-2">
                  {threadUrl ? (
                    <a
                      href={threadUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1.5 rounded-[4px] border-2 border-line bg-surface px-2.5 py-1 text-xs font-semibold text-ink shadow-brutal-sm transition hover:-translate-y-0.5 hover:bg-surface-2"
                    >
                      {t('thread.openSource')}
                      <ExternalLink className="h-3 w-3" aria-hidden="true" />
                    </a>
                  ) : null}
                  {thread.closed_at ? (
                    <span
                      className="text-[11px] text-muted"
                      title={formatDateTime(thread.closed_at, locale)}
                    >
                      {t('thread.closed', { time: formatRelativeTime(thread.closed_at, locale) })}
                    </span>
                  ) : null}
                </div>
              </section>

              <section>
                <h3 className="mb-2 text-xs font-semibold uppercase tracking-wider text-muted">
                  {t('thread.fullBody')}
                </h3>
                <div className="rounded-[4px] border border-line-soft bg-surface-2 p-4 text-[13px] leading-relaxed text-ink">
                  {thread.body ? (
                    <MarkdownContent content={thread.body} />
                  ) : (
                    <p className="italic text-muted">{t('thread.noBody')}</p>
                  )}
                </div>
              </section>

              <section>
                <div className="mb-2 flex items-center justify-between gap-2">
                  <h3 className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-muted">
                    <Network className="h-3.5 w-3.5 text-violet" aria-hidden="true" />
                    {t('thread.owningSig')}
                  </h3>
                  <Link
                    to={`/governance?org=${encodeURIComponent(thread.github_org)}`}
                    className="text-[11px] font-medium text-violet-ink transition hover:text-coral-ink"
                  >
                    {t('thread.viewGovernance')}
                  </Link>
                </div>
                {context.responsible_groups.length === 0 ? (
                  <div className="rounded-[4px] border border-dashed border-line-soft bg-surface-2 px-4 py-4 text-xs text-muted">
                    {t('thread.noResponsible', { org: thread.github_org })}
                  </div>
                ) : (
                  <div className="space-y-2.5">
                    {context.responsible_groups.map((group) => (
                      <GroupSummaryCard key={group.key} group={group} />
                    ))}
                  </div>
                )}
              </section>

              <CausalBreadcrumbs
                context={context}
                threadsByUri={threadsByUri}
                onOpenUri={onOpenUri}
              />

              <section>
                <h3 className="mb-2 flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-muted">
                  <MessageCircle className="h-3.5 w-3.5 text-signal" aria-hidden="true" />
                  {t('thread.commentsTitle')}
                  <span className="rounded-full border border-line-soft bg-surface-2 px-1.5 py-0.5 font-mono text-[10px] text-muted">
                    {context.comments.length}
                  </span>
                </h3>
                {context.comments.length === 0 ? (
                  <EmptyState
                    title={t('thread.noCommentsTitle')}
                    description={t('thread.noCommentsDesc')}
                    icon={<MessageCircle className="h-5 w-5" aria-hidden="true" />}
                  />
                ) : (
                  <ol className="ml-2 space-y-3.5 border-l border-line-soft pl-5">
                    {context.comments.map((comment) => (
                      <CommentItem key={comment.id} comment={comment} />
                    ))}
                  </ol>
                )}
              </section>
            </div>
          ) : null}
        </div>
      </aside>
    </div>,
    document.body,
  );
}
