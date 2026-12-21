import { Compass } from 'lucide-react';
import { Link } from 'react-router-dom';
import { EmptyState, PageHeader, Panel } from '../components/States';
import { useLocale } from '../i18n/LocaleContext';

export function NotFoundPage() {
  const { t } = useLocale();
  return (
    <div className="osdi-enter">
      <PageHeader
        eyebrow="404"
        icon={<Compass className="h-3.5 w-3.5" aria-hidden="true" />}
        title={t('notFound.title')}
        description={t('notFound.description')}
      />
      <Panel>
        <EmptyState
          title={t('notFound.emptyTitle')}
          description={t('notFound.emptyDesc')}
          icon={<Compass className="h-5 w-5" aria-hidden="true" />}
        />
        <div className="flex flex-wrap justify-center gap-3 pb-6">
          <Link
            to="/"
            className="rounded-[4px] border-2 border-line bg-violet px-3 py-1.5 text-xs font-semibold text-surface shadow-brutal-sm transition hover:-translate-y-0.5"
          >
            {t('notFound.backPulse')}
          </Link>
          <Link
            to="/explore"
            className="rounded-[4px] border-2 border-line bg-surface px-3 py-1.5 text-xs font-semibold text-ink shadow-brutal-sm transition hover:-translate-y-0.5 hover:bg-surface-2"
          >
            {t('notFound.exploreThreads')}
          </Link>
        </div>
      </Panel>
    </div>
  );
}
