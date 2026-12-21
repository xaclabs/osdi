import type { ReactNode } from 'react';
import { cn } from '../lib/format';

const ACCENTS = {
  sky: {
    icon: 'border-line bg-violet-soft text-violet',
    bar: 'bg-violet',
  },
  violet: {
    icon: 'border-line bg-violet-soft text-violet',
    bar: 'bg-violet',
  },
  emerald: {
    icon: 'border-line bg-signal-soft text-signal',
    bar: 'bg-signal',
  },
  amber: {
    icon: 'border-line bg-coral-soft text-coral',
    bar: 'bg-coral',
  },
  rose: {
    icon: 'border-line bg-danger-soft text-danger',
    bar: 'bg-danger',
  },
} as const;

export function KpiCard({
  label,
  value,
  hint,
  icon,
  accent = 'sky',
}: {
  label: string;
  value: ReactNode;
  hint?: ReactNode;
  icon: ReactNode;
  accent?: keyof typeof ACCENTS;
}) {
  const styles = ACCENTS[accent];
  return (
    <div className="relative min-w-0 overflow-hidden rounded-[6px] border-2 border-line bg-surface p-4 text-ink shadow-brutal">
      <div
        className={cn('pointer-events-none absolute inset-x-0 top-0 h-1', styles.bar)}
        aria-hidden="true"
      />
      <div className="relative flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-muted">
            {label}
          </div>
          <div className="mt-2 break-words text-2xl font-bold tracking-tight text-ink">{value}</div>
        </div>
        <span
          className={cn(
            'flex h-9 w-9 shrink-0 items-center justify-center rounded-[4px] border-2',
            styles.icon,
          )}
        >
          {icon}
        </span>
      </div>
      {hint ? (
        <div className="relative mt-2 text-[11px] leading-relaxed text-muted">{hint}</div>
      ) : null}
    </div>
  );
}
