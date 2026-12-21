import { AlertTriangle, Inbox, Loader2, RefreshCw } from 'lucide-react';
import type { ReactNode } from 'react';
import { useLocale } from '../i18n/LocaleContext';
import { ApiError } from '../lib/api';
import { cn } from '../lib/format';

export function PageHeader({
  eyebrow,
  title,
  description,
  actions,
  icon,
}: {
  eyebrow?: string;
  title: string;
  description?: ReactNode;
  actions?: ReactNode;
  icon?: ReactNode;
}) {
  return (
    <div className="mb-7 flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
      <div className="min-w-0">
        {eyebrow ? (
          <div className="mb-2 flex items-center gap-2 text-[11px] font-bold uppercase tracking-[0.18em] text-violet-ink">
            {icon}
            {eyebrow}
          </div>
        ) : null}
        <h1 className="text-2xl font-bold tracking-tight text-ink sm:text-3xl">{title}</h1>
        {description ? (
          <div className="mt-2 max-w-3xl text-sm leading-relaxed text-muted">{description}</div>
        ) : null}
      </div>
      {actions ? <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div> : null}
    </div>
  );
}

export function Panel({
  children,
  className,
  as: Tag = 'section',
}: {
  children: ReactNode;
  className?: string;
  as?: 'section' | 'div' | 'article' | 'aside';
}) {
  return (
    <Tag className={cn('rounded-[6px] border-2 border-line bg-surface shadow-brutal', className)}>
      {children}
    </Tag>
  );
}

export function PanelHeader({
  title,
  subtitle,
  icon,
  actions,
  className,
}: {
  title: ReactNode;
  subtitle?: ReactNode;
  icon?: ReactNode;
  actions?: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        'flex flex-wrap items-start justify-between gap-3 border-b border-line-soft px-5 py-4',
        className,
      )}
    >
      <div className="flex min-w-0 items-start gap-3">
        {icon ? <div className="mt-0.5 text-violet">{icon}</div> : null}
        <div className="min-w-0">
          <h2 className="text-sm font-bold tracking-tight text-ink">{title}</h2>
          {subtitle ? <p className="mt-0.5 text-xs text-muted">{subtitle}</p> : null}
        </div>
      </div>
      {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
    </div>
  );
}

export function EmptyState({
  title,
  description,
  icon,
  className,
}: {
  title: string;
  description?: ReactNode;
  icon?: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn('flex flex-col items-center justify-center px-6 py-10 text-center', className)}
    >
      <div className="mb-3 flex h-11 w-11 items-center justify-center rounded-[4px] border-2 border-line bg-surface-2 text-muted shadow-brutal-sm">
        {icon ?? <Inbox className="h-5 w-5" aria-hidden="true" />}
      </div>
      <p className="text-sm font-semibold text-ink">{title}</p>
      {description ? (
        <div className="mt-1 max-w-md text-xs leading-relaxed text-muted">{description}</div>
      ) : null}
    </div>
  );
}

export function LoadingState({ label, className }: { label?: string; className?: string }) {
  const { t } = useLocale();
  return (
    <div
      className={cn(
        'flex items-center justify-center gap-2.5 rounded-[6px] border-2 border-line bg-surface px-6 py-12 text-sm text-muted shadow-brutal',
        className,
      )}
      role="status"
    >
      <Loader2 className="h-4 w-4 animate-spin text-violet" aria-hidden="true" />
      {label ?? t('states.loading')}
    </div>
  );
}

export function ErrorState({
  error,
  title,
  onRetry,
  className,
}: {
  error: unknown;
  title?: string;
  onRetry?: () => void;
  className?: string;
}) {
  const { t } = useLocale();
  const message =
    error instanceof ApiError
      ? `${error.message}${error.status ? ` (HTTP ${error.status})` : ''}`
      : error instanceof Error
        ? error.message
        : t('states.unexpected');
  return (
    <div
      className={cn(
        'flex flex-col items-start gap-3 rounded-[6px] border-2 border-danger bg-danger-soft px-5 py-5 sm:flex-row sm:items-center sm:justify-between',
        className,
      )}
      role="alert"
    >
      <div className="flex items-start gap-3">
        <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-danger" aria-hidden="true" />
        <div>
          <p className="text-sm font-semibold text-ink">{title ?? t('states.errorTitle')}</p>
          <p className="mt-0.5 break-words text-xs text-muted">{message}</p>
        </div>
      </div>
      {onRetry ? (
        <button
          type="button"
          onClick={onRetry}
          className="inline-flex shrink-0 items-center gap-1.5 rounded-[4px] border-2 border-line bg-surface px-3 py-1.5 text-xs font-semibold text-ink shadow-brutal-sm transition hover:-translate-y-0.5 hover:bg-surface-2"
        >
          <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
          {t('states.retry')}
        </button>
      ) : null}
    </div>
  );
}

export function SkeletonBlock({ className }: { className?: string }) {
  return <div className={cn('osdi-skeleton rounded-[4px]', className)} />;
}

export function InlineStat({
  label,
  value,
  hint,
}: {
  label: string;
  value: ReactNode;
  hint?: ReactNode;
}) {
  return (
    <div className="rounded-[4px] border border-line-soft bg-surface-2 px-4 py-3">
      <div className="text-[11px] font-semibold uppercase tracking-wider text-muted">{label}</div>
      <div className="mt-1 text-lg font-bold text-ink">{value}</div>
      {hint ? <div className="mt-0.5 text-[11px] text-muted">{hint}</div> : null}
    </div>
  );
}
