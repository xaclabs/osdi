import {
  Award,
  CircleDot,
  GitPullRequest,
  Hash,
  MessageCircle,
  MessagesSquare,
  ShieldCheck,
  Star,
} from 'lucide-react';
import { useState } from 'react';
import { useLocale } from '../i18n/LocaleContext';
import type { MessageKey } from '../i18n/messages';
import { cn, initials, safeColorHex } from '../lib/format';

const STATE_STYLES: Record<string, string> = {
  open: 'border-state-open bg-state-open-soft text-state-open',
  merged: 'border-state-merged bg-state-merged-soft text-state-merged',
  closed: 'border-state-closed bg-state-closed-soft text-state-closed',
  draft: 'border-state-draft bg-state-draft-soft text-state-draft',
  locked: 'border-amber bg-amber-soft text-amber',
  archived: 'border-line-soft bg-surface-2 text-muted',
};

const STATE_DOTS: Record<string, string> = {
  open: 'bg-state-open',
  merged: 'bg-state-merged',
  closed: 'bg-state-closed',
  draft: 'bg-state-draft',
  locked: 'bg-amber',
  archived: 'bg-muted',
};

const STATE_LABELS: Record<string, MessageKey> = {
  open: 'explore.state.open',
  merged: 'explore.state.merged',
  closed: 'explore.state.closed',
  draft: 'explore.state.draft',
  locked: 'explore.state.locked',
  archived: 'explore.state.archived',
};

export function StateBadge({ state, className }: { state: string; className?: string }) {
  const { t } = useLocale();
  const normalized = state.toLowerCase();
  const labelKey = STATE_LABELS[normalized];
  const label = labelKey ? t(labelKey) : normalized || 'unknown';
  const dot = STATE_DOTS[normalized];
  return (
    <span
      data-state={normalized}
      className={cn(
        'inline-flex items-center gap-1.5 rounded-full border-2 px-2.5 py-0.5 text-[11px] font-semibold capitalize leading-none',
        STATE_STYLES[normalized] ?? 'border-line-soft bg-surface-2 text-muted',
        className,
      )}
    >
      {dot ? (
        <span className={cn('h-1.5 w-1.5 shrink-0 rounded-full', dot)} aria-hidden="true" />
      ) : null}
      {label}
    </span>
  );
}

export function kindLabel(kind: string): string {
  switch (kind) {
    case 'pr':
      return 'Pull Request';
    case 'issue':
      return 'Issue';
    case 'discussion':
      return 'Discussion';
    case 'discord_post':
      return 'Discord Post';
    default:
      return kind.replace(/_/g, ' ');
  }
}

export function KindIcon({ kind, className = 'h-4 w-4' }: { kind: string; className?: string }) {
  switch (kind) {
    case 'pr':
      return <GitPullRequest className={className} aria-hidden="true" />;
    case 'issue':
      return <CircleDot className={className} aria-hidden="true" />;
    case 'discussion':
      return <MessagesSquare className={className} aria-hidden="true" />;
    case 'discord_post':
      return <MessageCircle className={className} aria-hidden="true" />;
    default:
      return <Hash className={className} aria-hidden="true" />;
  }
}

export function KindBadge({ kind, className }: { kind: string; className?: string }) {
  const { t } = useLocale();
  // Kind is a neutral label so semantic state color is never ambiguous.
  const styles: Record<string, string> = {
    pr: 'border-line-soft bg-surface-2 text-muted',
    issue: 'border-line-soft bg-surface-2 text-muted',
    discussion: 'border-line-soft bg-surface-2 text-muted',
    discord_post: 'border-line-soft bg-surface-2 text-muted',
  };
  const label =
    kind === 'pr'
      ? t('badge.kind.pr')
      : kind === 'issue'
        ? t('badge.kind.issue')
        : kind === 'discussion'
          ? t('badge.kind.discussion')
          : kind === 'discord_post'
            ? t('badge.kind.discordPost')
            : kind.replace(/_/g, ' ');
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1.5 rounded-[4px] border px-2 py-0.5 text-[11px] font-medium',
        styles[kind] ?? 'border-line-soft bg-surface-2 text-muted',
        className,
      )}
    >
      <KindIcon kind={kind} className="h-3 w-3" />
      {label}
    </span>
  );
}

export function RoleBadge({
  role,
  org,
  className,
}: {
  role: string;
  org?: string;
  className?: string;
}) {
  const { t } = useLocale();
  const normalized = role.toLowerCase();
  const styles: Record<string, string> = {
    owner: 'border-line-soft bg-amber-soft text-amber',
    member: 'border-line-soft bg-violet-soft text-violet-ink',
    emeritus: 'border-line-soft bg-surface-2 text-muted',
    lead: 'border-line-soft bg-violet-soft text-violet-ink',
  };
  const label =
    normalized === 'owner'
      ? t('badge.role.owner')
      : normalized === 'member'
        ? t('badge.role.member')
        : normalized === 'emeritus'
          ? t('badge.role.emeritus')
          : normalized === 'lead'
            ? t('badge.role.lead')
            : normalized;
  const Icon = normalized === 'owner' ? Star : normalized === 'lead' ? Award : ShieldCheck;
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-semibold capitalize',
        styles[normalized] ?? 'border-line-soft bg-surface-2 text-muted',
        className,
      )}
    >
      <Icon className="h-3 w-3" aria-hidden="true" />
      {org ? (
        <>
          <span className="font-mono text-[10px] font-normal opacity-80">{org}</span>
          <span className="opacity-40">·</span>
        </>
      ) : null}
      {label}
    </span>
  );
}

export function GroupKindBadge({ kind }: { kind?: string }) {
  const normalized = (kind ?? 'group').toLowerCase();
  const styles: Record<string, string> = {
    committee: 'border-line-soft bg-coral-soft text-coral-ink',
    sig: 'border-line-soft bg-violet-soft text-violet-ink',
    wg: 'border-line-soft bg-violet-soft text-violet-ink',
    team: 'border-line-soft bg-signal-soft text-signal-ink',
  };
  return (
    <span
      className={cn(
        'inline-flex items-center rounded-[4px] border px-2 py-0.5 font-mono text-[10px] font-semibold uppercase tracking-wider',
        styles[normalized] ?? 'border-line-soft bg-surface-2 text-muted',
      )}
    >
      {normalized}
    </span>
  );
}

export function LabelChip({
  name,
  color,
  title,
  className,
}: {
  name: string;
  color?: string;
  title?: string;
  className?: string;
}) {
  const hex = safeColorHex(color);
  return (
    <span
      title={title}
      className={cn(
        'inline-flex items-center gap-1.5 rounded-full border border-line-soft bg-surface-2 px-2 py-0.5 text-[11px] text-ink',
        className,
      )}
    >
      <span className="h-2 w-2 shrink-0 rounded-full" style={{ backgroundColor: hex }} />
      {name}
    </span>
  );
}

export function ReviewStateBadge({ state }: { state: string }) {
  const normalized = state.toUpperCase();
  const styles: Record<string, string> = {
    APPROVED: 'border-line-soft bg-signal-soft text-signal-ink',
    CHANGES_REQUESTED: 'border-line-soft bg-danger-soft text-danger',
    COMMENTED: 'border-line-soft bg-violet-soft text-violet-ink',
    DISMISSED: 'border-line-soft bg-surface-2 text-muted',
  };
  return (
    <span
      className={cn(
        'inline-flex items-center rounded-[4px] border px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide',
        styles[normalized] ?? 'border-line-soft bg-surface-2 text-muted',
      )}
    >
      {normalized.replace(/_/g, ' ')}
    </span>
  );
}

export function PriorityBadge({ priority }: { priority: number }) {
  return (
    <span
      className={cn(
        'inline-flex items-center rounded-[4px] border px-1.5 py-0.5 font-mono text-[10px] font-semibold',
        priority === 1
          ? 'border-line-soft bg-coral-soft text-coral-ink'
          : priority === 2
            ? 'border-line-soft bg-violet-soft text-violet-ink'
            : 'border-line-soft bg-surface-2 text-muted',
      )}
    >
      P{priority}
    </span>
  );
}

export function SyncStatusBadge({ status }: { status: string }) {
  const normalized = status.toLowerCase();
  const styles: Record<string, string> = {
    idle: 'border-line-soft bg-surface-2 text-muted',
    running: 'border-line-soft bg-violet-soft text-violet-ink',
    error: 'border-line-soft bg-danger-soft text-danger',
  };
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[11px] font-medium capitalize',
        styles[normalized] ?? 'border-line-soft bg-amber-soft text-amber',
      )}
    >
      <span
        className={cn(
          'h-1.5 w-1.5 rounded-full',
          normalized === 'idle' && 'bg-muted',
          normalized === 'running' && 'bg-violet',
          normalized === 'error' && 'bg-danger',
        )}
      />
      {normalized}
    </span>
  );
}

export function ContributorAvatar({
  login,
  src,
  size = 'md',
  className,
}: {
  login: string;
  src?: string | null;
  size?: 'xs' | 'sm' | 'md' | 'lg' | 'xl';
  className?: string;
}) {
  const [brokenSrc, setBrokenSrc] = useState<string | null>(null);
  const sizeClasses: Record<string, string> = {
    xs: 'h-6 w-6 text-[9px]',
    sm: 'h-8 w-8 text-[11px]',
    md: 'h-10 w-10 text-xs',
    lg: 'h-14 w-14 text-base',
    xl: 'h-20 w-20 text-2xl',
  };
  const pxSizes: Record<string, number> = { xs: 24, sm: 32, md: 40, lg: 56, xl: 80 };
  const imageSrc =
    src || `https://github.com/${encodeURIComponent(login)}.png?size=${pxSizes[size] * 2}`;
  if (brokenSrc === imageSrc || !login) {
    return (
      <span
        className={cn(
          'inline-flex shrink-0 items-center justify-center rounded-full border-2 border-line bg-violet-soft font-semibold text-violet-ink',
          sizeClasses[size],
          className,
        )}
        aria-hidden="true"
      >
        {initials(login)}
      </span>
    );
  }
  return (
    <img
      src={imageSrc}
      alt={`@${login}`}
      loading="lazy"
      onError={() => setBrokenSrc(imageSrc)}
      className={cn(
        'shrink-0 rounded-full border border-line-soft bg-surface-2 object-cover',
        sizeClasses[size],
        className,
      )}
    />
  );
}
