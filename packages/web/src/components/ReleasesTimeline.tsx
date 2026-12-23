import { ExternalLink, Tag as TagIcon } from 'lucide-react';
import { useLocale } from '../i18n/LocaleContext';
import { formatDate, formatRelativeTime, truncate } from '../lib/format';
import type { ReleaseItem } from '../lib/types';
import { safeExternalUrl } from '../lib/url';
import { stripMarkdown } from './MarkdownContent';
import { EmptyState, Panel, PanelHeader } from './States';

export function ReleasesTimeline({ releases }: { releases: ReleaseItem[] }) {
  const { t, locale } = useLocale();
  return (
    <Panel>
      <PanelHeader
        title={t('releases.title')}
        subtitle={t('releases.subtitle')}
        icon={<TagIcon className="h-4 w-4" aria-hidden="true" />}
        actions={
          <span className="rounded-full border border-line-soft bg-surface-2 px-2 py-0.5 font-mono text-[10px] text-muted">
            {releases.length}
          </span>
        }
      />
      {releases.length === 0 ? (
        <EmptyState title={t('releases.emptyTitle')} description={t('releases.emptyDesc')} />
      ) : (
        <ol className="relative space-y-0 px-5 py-4">
          <span
            className="absolute left-[27px] top-6 bottom-6 w-px bg-line-soft"
            aria-hidden="true"
          />
          {releases.map((release) => {
            const releaseUrl = safeExternalUrl(release.url);
            return (
              <li key={release.id} className="relative flex gap-4 py-3 first:pt-1 last:pb-1">
                <span className="relative z-10 mt-1 flex h-[18px] w-[18px] shrink-0 items-center justify-center rounded-full border-2 border-line bg-surface">
                  <span className="h-1.5 w-1.5 rounded-full bg-coral" />
                </span>
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    {releaseUrl ? (
                      <a
                        href={releaseUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1.5 font-mono text-xs font-semibold text-violet-ink transition hover:text-coral-ink"
                      >
                        {release.tag_name}
                        <ExternalLink className="h-3 w-3" aria-hidden="true" />
                      </a>
                    ) : (
                      <span className="font-mono text-xs font-semibold text-violet-ink">
                        {release.tag_name}
                      </span>
                    )}
                    {release.name && release.name !== release.tag_name ? (
                      <span className="truncate text-sm font-medium text-ink">{release.name}</span>
                    ) : null}
                    {release.is_prerelease ? (
                      <span className="rounded-full border border-line-soft bg-coral-soft px-2 py-0.5 text-[10px] font-medium text-coral-ink">
                        {t('releases.prerelease')}
                      </span>
                    ) : null}
                  </div>
                  <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-muted">
                    <span className="font-mono text-muted">{release.repo_full_name}</span>
                    <span aria-hidden="true">·</span>
                    <span title={formatDate(release.published_at, locale)}>
                      {formatRelativeTime(release.published_at, locale)}
                    </span>
                    {release.author_login ? (
                      <>
                        <span aria-hidden="true">·</span>
                        <span>{t('releases.by', { login: release.author_login })}</span>
                      </>
                    ) : null}
                  </div>
                  {release.body ? (
                    <p className="mt-1.5 break-words text-xs leading-relaxed text-muted [overflow-wrap:anywhere]">
                      {truncate(stripMarkdown(release.body), 180)}
                    </p>
                  ) : null}
                </div>
              </li>
            );
          })}
        </ol>
      )}
    </Panel>
  );
}
