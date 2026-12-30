import { useQueries, useQuery } from '@tanstack/react-query';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Award,
  BadgeCheck,
  Check,
  Code2,
  Copy,
  Download,
  ExternalLink,
  FileCode2,
  FileJson,
  Fingerprint,
  GitMerge,
  KeyRound,
  Layers,
  Link2,
  Loader2,
  MessageCircle,
  RefreshCw,
  Share2,
  ShieldCheck,
  Sparkles,
  X,
  XCircle,
} from 'lucide-react';
import { type ReactNode, useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { Link, useParams } from 'react-router-dom';
import {
  ContributorAvatar,
  KindBadge,
  ReviewStateBadge,
  RoleBadge,
  StateBadge,
} from '../components/Badges';
import { ContributorRadar } from '../components/ContributorRadar';
import { stripMarkdown } from '../components/MarkdownContent';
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
import { ApiError, cardUrl, getContributor, getOrg, proofUrl } from '../lib/api';
import { copyToClipboard } from '../lib/clipboard';
import {
  getCommunityPostsTotal,
  getCommunityRepliesTotal,
  getIssuesTotal,
} from '../lib/contributorMetrics';
import { formatDateTime, formatNumber, formatRelativeTime, truncate } from '../lib/format';
import { queryKeys } from '../lib/queries';
import type { ContributorDetail, ThreadComment } from '../lib/types';
import { safeExternalUrl } from '../lib/url';
import type { ProofVerificationOutcome } from '../lib/verifyProof';
import { fetchAndVerifyProof } from '../lib/verifyProof';

type Tone = 'emerald' | 'rose' | 'sky' | 'amber' | 'slate';

const TONE_CLASSES: Record<Tone, string> = {
  emerald: 'border-emerald-500/35 bg-emerald-500/10 text-signal-ink',
  rose: 'border-rose-500/35 bg-rose-500/10 text-danger',
  sky: 'border-sky-500/35 bg-sky-500/10 text-violet-ink',
  amber: 'border-amber-500/35 bg-amber-500/10 text-coral-ink',
  slate: 'border-slate-700 bg-slate-800/60 text-slate-300',
};

interface VerificationView {
  tone: Tone;
  label: string;
  sealLabel: string;
  icon: ReactNode;
  detail: string;
}

function deriveVerification(
  isLoading: boolean,
  isError: boolean,
  outcome: ProofVerificationOutcome | undefined,
  t: TranslateFn,
): VerificationView {
  if (isLoading) {
    return {
      tone: 'sky',
      label: t('proof.verification.verifying'),
      sealLabel: t('proof.seal.verifying'),
      icon: <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />,
      detail: t('proof.verification.verifyingDetail'),
    };
  }
  if (isError) {
    return {
      tone: 'amber',
      label: t('proof.verification.error'),
      sealLabel: t('proof.seal.error'),
      icon: <AlertTriangle className="h-4 w-4" aria-hidden="true" />,
      detail: t('proof.verification.errorDetail'),
    };
  }
  if (!outcome) {
    return {
      tone: 'slate',
      label: t('proof.verification.notLoaded'),
      sealLabel: t('proof.seal.notLoaded'),
      icon: <KeyRound className="h-4 w-4" aria-hidden="true" />,
      detail: t('proof.verification.notLoadedDetail'),
    };
  }
  switch (outcome.status) {
    case 'verified':
      return {
        tone: 'emerald',
        label: t('proof.verification.verified'),
        sealLabel: t('proof.seal.verified'),
        icon: <ShieldCheck className="h-4 w-4" aria-hidden="true" />,
        detail: t('proof.verification.verifiedDetail'),
      };
    case 'invalid':
      return {
        tone: 'rose',
        label: t('proof.verification.invalid'),
        sealLabel: t('proof.seal.invalid'),
        icon: <XCircle className="h-4 w-4" aria-hidden="true" />,
        detail: outcome.reason ?? t('proof.verification.invalidDetail'),
      };
    case 'unavailable':
      return {
        tone: 'slate',
        label: t('proof.verification.unavailable'),
        sealLabel: t('proof.seal.unavailable'),
        icon: <KeyRound className="h-4 w-4" aria-hidden="true" />,
        detail: outcome.reason ?? t('proof.verification.unavailableDetail'),
      };
    case 'network_error':
      return {
        tone: 'amber',
        label: t('proof.verification.networkError'),
        sealLabel: t('proof.seal.networkError'),
        icon: <AlertTriangle className="h-4 w-4" aria-hidden="true" />,
        detail: `${outcome.reason ?? t('proof.verification.networkErrorReason')} ${t('proof.verification.networkErrorSuffix')}`,
      };
    default:
      return {
        tone: 'slate',
        label: t('proof.verification.notLoaded'),
        sealLabel: t('proof.seal.notLoaded'),
        icon: <KeyRound className="h-4 w-4" aria-hidden="true" />,
        detail: t('proof.verification.notLoadedDetail'),
      };
  }
}

function commentLink(comment: ThreadComment, threadUrls: Map<string, string>): string | null {
  return (
    safeExternalUrl(comment.url) ?? safeExternalUrl(threadUrls.get(comment.thread_uri)) ?? null
  );
}

function useCopyFeedback(resetMs = 2200) {
  const [feedback, setFeedback] = useState<{ id: string; ok: boolean } | null>(null);
  useEffect(() => {
    if (!feedback) return;
    const timer = window.setTimeout(() => setFeedback(null), resetMs);
    return () => window.clearTimeout(timer);
  }, [feedback, resetMs]);

  const copy = async (id: string, text: string) => {
    const ok = await copyToClipboard(text);
    setFeedback({ id, ok });
    return ok;
  };

  return { feedback, copy };
}

function ModalShell({
  title,
  subtitle,
  icon,
  onClose,
  testId,
  children,
  maxWidth = 'max-w-2xl',
}: {
  title: string;
  subtitle?: string;
  icon?: ReactNode;
  onClose: () => void;
  testId: string;
  children: ReactNode;
  maxWidth?: string;
}) {
  const { t } = useLocale();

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

  return createPortal(
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-6"
      role="dialog"
      aria-modal="true"
      aria-label={title}
      data-testid={testId}
    >
      <div
        className="absolute inset-0 bg-black/60 backdrop-blur-sm"
        onClick={onClose}
        aria-hidden="true"
        data-testid={`${testId}-backdrop`}
      />
      <div
        className={`relative flex max-h-[90vh] w-full ${maxWidth} flex-col overflow-hidden rounded-[6px] border-2 border-line bg-surface text-ink shadow-brutal`}
      >
        <div
          className="h-1.5 w-full shrink-0 bg-gradient-to-r from-violet via-coral to-signal"
          aria-hidden="true"
        />
        <div className="flex shrink-0 items-start justify-between gap-3 border-b border-line-soft bg-surface px-4 py-3.5 sm:px-5">
          <div className="flex min-w-0 items-start gap-3">
            {icon ? (
              <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-[4px] border-2 border-line bg-surface-2 text-violet">
                {icon}
              </div>
            ) : null}
            <div className="min-w-0">
              <h2 className="text-sm font-bold tracking-tight text-ink sm:text-base">{title}</h2>
              {subtitle ? (
                <p className="mt-0.5 text-xs leading-relaxed text-muted">{subtitle}</p>
              ) : null}
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={t('proof.modal.close')}
            className="shrink-0 rounded-[4px] border-2 border-line bg-surface p-1.5 text-ink shadow-brutal-sm transition hover:-translate-y-0.5 hover:bg-surface-2"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
        <div className="osdi-scroll-thin min-h-0 flex-1 overflow-y-auto p-4 sm:p-5">{children}</div>
      </div>
    </div>,
    document.body,
  );
}

function ShareModal({
  login,
  canonicalUrl,
  absoluteCardUrl,
  absoluteDarkCardUrl,
  cardPath,
  darkCardPath,
  proofPath,
  onClose,
}: {
  login: string;
  canonicalUrl: string;
  absoluteCardUrl: string;
  absoluteDarkCardUrl: string;
  cardPath: string;
  darkCardPath: string;
  proofPath: string;
  onClose: () => void;
}) {
  const { t } = useLocale();
  const [tab, setTab] = useState<'link' | 'embed' | 'download'>('link');
  const [embedMode, setEmbedMode] = useState<'auto' | 'light' | 'dark'>('auto');
  const { feedback, copy } = useCopyFeedback();

  const autoSnippet = `<a href="${canonicalUrl}">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="${absoluteDarkCardUrl}" />
    <source media="(prefers-color-scheme: light)" srcset="${absoluteCardUrl}" />
    <img alt="OSDI Contributor Credential for ${login}" src="${absoluteCardUrl}" />
  </picture>
</a>`;
  const lightSnippet = `[![OSDI Contributor](${absoluteCardUrl})](${canonicalUrl})`;
  const darkSnippet = `[![OSDI Contributor](${absoluteDarkCardUrl})](${canonicalUrl})`;
  const embedSnippet =
    embedMode === 'auto' ? autoSnippet : embedMode === 'dark' ? darkSnippet : lightSnippet;

  const tweetText = `OSDI contributor credential for @${login}`;
  const xShareUrl = `https://twitter.com/intent/tweet?text=${encodeURIComponent(tweetText)}&url=${encodeURIComponent(canonicalUrl)}`;
  const linkedInShareUrl = `https://www.linkedin.com/sharing/share-offsite/?url=${encodeURIComponent(canonicalUrl)}`;

  const tabs: Array<{ id: 'link' | 'embed' | 'download'; label: string; icon: ReactNode }> = [
    {
      id: 'link',
      label: t('proof.share.tabLink'),
      icon: <Link2 className="h-3.5 w-3.5" aria-hidden="true" />,
    },
    {
      id: 'embed',
      label: t('proof.share.tabEmbed'),
      icon: <FileCode2 className="h-3.5 w-3.5" aria-hidden="true" />,
    },
    {
      id: 'download',
      label: t('proof.share.tabDownload'),
      icon: <Download className="h-3.5 w-3.5" aria-hidden="true" />,
    },
  ];

  const linkButtonLabel =
    feedback?.id === 'link'
      ? feedback.ok
        ? t('common.copied')
        : t('common.copyFailed')
      : t('proof.share.copyLink');
  const snippetButtonLabel =
    feedback?.id === 'snippet'
      ? feedback.ok
        ? t('common.copied')
        : t('common.copyFailed')
      : t('proof.share.copySnippet');

  return (
    <ModalShell
      title={t('proof.share.title')}
      subtitle={t('proof.share.subtitle')}
      icon={<Share2 className="h-4 w-4" aria-hidden="true" />}
      onClose={onClose}
      testId="share-modal"
    >
      <div
        role="tablist"
        aria-label={t('proof.share.tabsAria')}
        className="mb-4 flex flex-wrap gap-1.5 border-b border-line-soft pb-3"
      >
        {tabs.map((item) => {
          const active = tab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={active}
              data-testid={`share-tab-${item.id}`}
              onClick={() => setTab(item.id)}
              className={`inline-flex items-center gap-1.5 rounded-[4px] border-2 px-3 py-1.5 text-xs font-semibold transition ${
                active
                  ? 'border-line bg-ink text-surface shadow-brutal-sm'
                  : 'border-line-soft bg-surface text-muted hover:bg-surface-2 hover:text-ink'
              }`}
            >
              {item.icon}
              {item.label}
            </button>
          );
        })}
      </div>

      <div className={tab === 'link' ? 'block space-y-4' : 'hidden'}>
        <div>
          <label
            htmlFor="share-public-url"
            className="mb-1.5 block text-[11px] font-semibold uppercase tracking-wider text-muted"
          >
            {t('proof.share.canonicalUrl')}
          </label>
          <div className="flex flex-col gap-2 sm:flex-row">
            <input
              id="share-public-url"
              type="text"
              readOnly
              value={canonicalUrl}
              onFocus={(event) => event.currentTarget.select()}
              data-testid="share-public-url"
              className="min-w-0 flex-1 rounded-[4px] border-2 border-line bg-surface-2 px-3 py-2 font-mono text-[11px] text-ink outline-none focus:ring-2 focus:ring-violet"
            />
            <button
              type="button"
              onClick={() => void copy('link', canonicalUrl)}
              data-testid="share-copy-link"
              className="inline-flex shrink-0 items-center justify-center gap-1.5 rounded-[4px] border-2 border-line bg-surface px-3 py-2 text-xs font-semibold text-ink shadow-brutal-sm transition hover:-translate-y-0.5 hover:bg-surface-2"
            >
              {feedback?.id === 'link' && feedback.ok ? (
                <Check className="h-3.5 w-3.5 text-signal" aria-hidden="true" />
              ) : (
                <Copy className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              {linkButtonLabel}
            </button>
          </div>
        </div>

        <div className="flex flex-wrap gap-2">
          <a
            href={xShareUrl}
            target="_blank"
            rel="noreferrer"
            data-testid="share-x"
            className="inline-flex items-center gap-1.5 rounded-[4px] border-2 border-line bg-surface px-3 py-2 text-xs font-semibold text-ink shadow-brutal-sm transition hover:-translate-y-0.5 hover:bg-surface-2"
          >
            <Share2 className="h-3.5 w-3.5" aria-hidden="true" />
            {t('proof.share.shareOnX')}
          </a>
          <a
            href={linkedInShareUrl}
            target="_blank"
            rel="noreferrer"
            data-testid="share-linkedin"
            className="inline-flex items-center gap-1.5 rounded-[4px] border-2 border-line bg-surface px-3 py-2 text-xs font-semibold text-ink shadow-brutal-sm transition hover:-translate-y-0.5 hover:bg-surface-2"
          >
            <Share2 className="h-3.5 w-3.5" aria-hidden="true" />
            {t('proof.share.shareOnLinkedIn')}
          </a>
        </div>
      </div>

      <div className={tab === 'embed' ? 'block space-y-3' : 'hidden'}>
        <fieldset
          className="m-0 flex min-w-0 flex-wrap gap-1.5 border-0 p-0"
          aria-label={t('proof.share.embedTitle')}
        >
          {(
            [
              { id: 'auto', label: t('proof.share.embedAuto') },
              { id: 'light', label: t('proof.share.embedLight') },
              { id: 'dark', label: t('proof.share.embedDark') },
            ] as const
          ).map((mode) => (
            <button
              key={mode.id}
              type="button"
              aria-pressed={embedMode === mode.id}
              data-testid={`embed-mode-${mode.id}`}
              onClick={() => setEmbedMode(mode.id)}
              className={`rounded-[4px] border-2 px-2.5 py-1 text-[11px] font-semibold transition ${
                embedMode === mode.id
                  ? 'border-line bg-ink text-surface shadow-brutal-sm'
                  : 'border-line-soft bg-surface text-muted hover:bg-surface-2 hover:text-ink'
              }`}
            >
              {mode.label}
            </button>
          ))}
        </fieldset>
        <div data-testid="proof-embed-snippet">
          <pre
            className="osdi-scroll-thin max-h-64 max-w-full overflow-auto whitespace-pre-wrap break-all rounded-[4px] border border-line-soft bg-surface-2 p-3.5 font-mono text-[11px] leading-relaxed text-ink [overflow-wrap:anywhere]"
            data-testid="readme-badge-snippet"
          >
            {embedSnippet}
          </pre>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void copy('snippet', embedSnippet)}
            data-testid="share-copy-snippet"
            className="inline-flex items-center gap-1.5 rounded-[4px] border-2 border-line bg-surface px-3 py-1.5 text-xs font-semibold text-ink shadow-brutal-sm transition hover:-translate-y-0.5 hover:bg-surface-2"
          >
            {feedback?.id === 'snippet' && feedback.ok ? (
              <Check className="h-3.5 w-3.5 text-signal" aria-hidden="true" />
            ) : (
              <Copy className="h-3.5 w-3.5" aria-hidden="true" />
            )}
            {snippetButtonLabel}
          </button>
        </div>
        <p className="text-[11px] leading-relaxed text-muted">{t('proof.share.embedHint')}</p>
      </div>

      <div className={tab === 'download' ? 'block space-y-2.5' : 'hidden'}>
        <div className="text-[11px] font-semibold uppercase tracking-wider text-muted">
          {t('proof.share.downloadTitle')}
        </div>
        <div className="grid gap-2">
          <a
            href={cardPath}
            download={`${login}-card.svg`}
            data-testid="share-download-light"
            className="inline-flex items-center justify-between gap-2 rounded-[4px] border-2 border-line bg-surface px-3 py-2.5 text-xs font-semibold text-ink shadow-brutal-sm transition hover:-translate-y-0.5 hover:bg-surface-2"
          >
            <span className="inline-flex items-center gap-2">
              <FileCode2 className="h-4 w-4 text-violet" aria-hidden="true" />
              {t('proof.share.downloadLight')}
            </span>
            <Download className="h-3.5 w-3.5" aria-hidden="true" />
          </a>
          <a
            href={darkCardPath}
            download={`${login}-card-dark.svg`}
            data-testid="share-download-dark"
            className="inline-flex items-center justify-between gap-2 rounded-[4px] border-2 border-line bg-surface px-3 py-2.5 text-xs font-semibold text-ink shadow-brutal-sm transition hover:-translate-y-0.5 hover:bg-surface-2"
          >
            <span className="inline-flex items-center gap-2">
              <FileCode2 className="h-4 w-4 text-coral" aria-hidden="true" />
              {t('proof.share.downloadDark')}
            </span>
            <Download className="h-3.5 w-3.5" aria-hidden="true" />
          </a>
          <a
            href={proofPath}
            download={`${login}-proof.json`}
            data-testid="share-download-proof"
            className="inline-flex items-center justify-between gap-2 rounded-[4px] border-2 border-line bg-surface px-3 py-2.5 text-xs font-semibold text-ink shadow-brutal-sm transition hover:-translate-y-0.5 hover:bg-surface-2"
          >
            <span className="inline-flex items-center gap-2">
              <FileJson className="h-4 w-4 text-signal" aria-hidden="true" />
              {t('proof.downloadProof')}
            </span>
            <Download className="h-3.5 w-3.5" aria-hidden="true" />
          </a>
        </div>
      </div>
    </ModalShell>
  );
}

function VerifyModal({
  verificationView,
  outcome,
  isFetching,
  onReverify,
  onClose,
}: {
  verificationView: VerificationView;
  outcome: ProofVerificationOutcome | undefined;
  isFetching: boolean;
  onReverify: () => void;
  onClose: () => void;
}) {
  const { t, locale } = useLocale();
  const proof = outcome?.proof;

  return (
    <ModalShell
      title={t('proof.verifyTitle')}
      subtitle={t('proof.verifySubtitle')}
      icon={<KeyRound className="h-4 w-4" aria-hidden="true" />}
      onClose={onClose}
      testId="verify-modal"
    >
      <div className="space-y-4">
        <div className={`rounded-[4px] border-2 p-4 ${TONE_CLASSES[verificationView.tone]}`}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2.5 text-sm font-semibold">
              {verificationView.icon}
              <span data-testid="proof-verification-modal-label">{verificationView.label}</span>
            </div>
            <button
              type="button"
              onClick={onReverify}
              disabled={isFetching}
              data-testid="proof-reverify-button"
              className="inline-flex items-center gap-1.5 rounded-[4px] border-2 border-line bg-surface px-2.5 py-1 text-[11px] font-semibold text-ink shadow-brutal-sm transition hover:-translate-y-0.5 hover:bg-surface-2 disabled:opacity-50"
            >
              <RefreshCw
                className={`h-3 w-3 ${isFetching ? 'animate-spin' : ''}`}
                aria-hidden="true"
              />
              {t('proof.reverify')}
            </button>
          </div>
          <p
            className="mt-2 text-xs leading-relaxed opacity-85"
            data-testid="proof-verification-detail"
          >
            {verificationView.detail}
          </p>
        </div>

        <dl className="grid grid-cols-1 gap-3 text-[11px] sm:grid-cols-2">
          <div className="rounded-[4px] border border-line-soft bg-surface-2 px-3 py-2">
            <dt className="text-muted">{t('proof.algorithm')}</dt>
            <dd className="mt-0.5 font-mono text-ink">{proof?.verification.curve ?? 'Ed25519'}</dd>
          </div>
          <div className="rounded-[4px] border border-line-soft bg-surface-2 px-3 py-2">
            <dt className="text-muted">{t('proof.canonicalization')}</dt>
            <dd className="mt-0.5 text-ink">
              {t('proof.verify.canonicalizationHuman')}{' '}
              <span className="font-mono text-[10px] text-muted">
                {proof?.verification.canonicalization ?? 'json-canonical'}
              </span>
            </dd>
          </div>
          <div className="rounded-[4px] border border-line-soft bg-surface-2 px-3 py-2 sm:col-span-2">
            <dt className="text-muted">{t('proof.publicKey')}</dt>
            <dd
              className="mt-0.5 break-all font-mono text-ink [overflow-wrap:anywhere]"
              title={outcome?.publicKeyJwk?.x}
            >
              {outcome?.publicKeyJwk?.x ?? '—'}
            </dd>
          </div>
          {proof ? (
            <>
              <div className="rounded-[4px] border border-line-soft bg-surface-2 px-3 py-2">
                <dt className="text-muted">{t('proof.signedPayload')}</dt>
                <dd className="mt-0.5 font-mono text-ink">
                  {proof.type} v{proof.version}
                </dd>
              </div>
              <div className="rounded-[4px] border border-line-soft bg-surface-2 px-3 py-2">
                <dt className="text-muted">{t('proof.generated')}</dt>
                <dd className="mt-0.5 text-ink" title={formatDateTime(proof.generated_at, locale)}>
                  {formatDateTime(proof.generated_at, locale)}
                  <span className="ml-1 text-muted">
                    ({formatRelativeTime(proof.generated_at, locale)})
                  </span>
                </dd>
              </div>
            </>
          ) : null}
          <div className="rounded-[4px] border border-line-soft bg-surface-2 px-3 py-2 sm:col-span-2">
            <dt className="flex items-center gap-1.5 text-muted">
              <Fingerprint className="h-3 w-3" aria-hidden="true" />
              {t('proof.signatureFingerprint')}
            </dt>
            <dd
              className="mt-0.5 break-all font-mono text-[11px] text-ink [overflow-wrap:anywhere]"
              title={proof?.signature}
            >
              {proof?.signature ? truncate(proof.signature, 48) : '—'}
            </dd>
          </div>
        </dl>

        {proof ? (
          <details className="rounded-[4px] border border-line-soft bg-surface-2">
            <summary className="flex cursor-pointer items-center justify-between gap-2 px-3.5 py-2.5 text-xs font-medium text-ink transition hover:text-violet-ink">
              {t('proof.inspect')}
              <span className="font-mono text-[10px] text-muted">proof.json</span>
            </summary>
            <pre
              className="osdi-scroll-thin max-h-72 overflow-auto border-t border-line-soft p-3.5 font-mono text-[10px] leading-relaxed text-muted"
              data-testid="verify-proof-json"
            >
              {JSON.stringify(proof, null, 2)}
            </pre>
          </details>
        ) : null}

        <p className="text-[11px] leading-relaxed text-muted">
          {t('proof.verifyIntro')}{' '}
          <span className="break-all font-mono text-ink [overflow-wrap:anywhere]">
            crypto.subtle.verify('Ed25519', key, signature, payload)
          </span>{' '}
          {t('proof.verifyOver')}{' '}
          <span className="break-all font-mono text-ink [overflow-wrap:anywhere]">
            /c/{proof?.subject.github_login ?? 'login'}/proof.json
          </span>{' '}
          {t('proof.verifyWithKey')}{' '}
          <span className="font-mono text-ink">/.well-known/osdi-pubkey.json</span>.
        </p>
        <p className="text-[11px] leading-relaxed text-muted">{t('proof.verify.codeHint')}</p>
      </div>
    </ModalShell>
  );
}

interface HighlightChip {
  key: string;
  label: string;
  node?: ReactNode;
  icon: ReactNode;
  className: string;
}

function buildHighlights(
  detail: ContributorDetail,
  sigRoles: Array<{ org: string; key: string; kind: string; lead: boolean }>,
  t: TranslateFn,
): HighlightChip[] {
  const signals: HighlightChip[] = [];
  if (detail.totals.prs_merged > 0) {
    signals.push({
      key: 'code-contributor',
      label: t('proof.highlight.codeContributor'),
      icon: <GitMerge className="h-3 w-3" aria-hidden="true" />,
      className: 'border-line-soft bg-violet-soft text-violet-ink',
    });
  }
  if (detail.totals.prs_reviewed > 0) {
    signals.push({
      key: 'code-reviewer',
      label: t('proof.highlight.codeReviewer'),
      icon: <Check className="h-3 w-3" aria-hidden="true" />,
      className: 'border-line-soft bg-coral-soft text-coral-ink',
    });
  }
  if (getCommunityRepliesTotal(detail.totals) > 0) {
    signals.push({
      key: 'community-helper',
      label: t('proof.highlight.communityHelper'),
      icon: <MessageCircle className="h-3 w-3" aria-hidden="true" />,
      className: 'border-line-soft bg-signal-soft text-signal-ink',
    });
  }
  if (getIssuesTotal(detail.totals) > 0) {
    signals.push({
      key: 'issue-triage',
      label: t('proof.highlight.issueTriage'),
      icon: <BadgeCheck className="h-3 w-3" aria-hidden="true" />,
      className: 'border-line-soft bg-amber-soft text-amber',
    });
  }

  const roleChips: HighlightChip[] = [];
  const seenOrgs = new Set<string>();
  for (const role of detail.roles) {
    const normalized = role.org_role.toLowerCase();
    if ((normalized === 'owner' || normalized === 'lead') && !seenOrgs.has(role.github_org)) {
      seenOrgs.add(role.github_org);
      roleChips.push({
        key: `role-${role.github_org}-${normalized}`,
        label: t('proof.highlight.orgOwner', { org: role.github_org }),
        icon: <Award className="h-3 w-3" aria-hidden="true" />,
        className: 'border-line bg-amber-soft text-amber',
      });
    }
  }
  for (const sigRole of sigRoles) {
    if (!sigRole.lead) continue;
    const group = `${sigRole.kind}:${sigRole.key} @ ${sigRole.org}`;
    roleChips.push({
      key: `sig-${sigRole.org}-${sigRole.key}`,
      label: t('proof.highlight.sigLead', { group }),
      icon: <Award className="h-3 w-3" aria-hidden="true" />,
      className: 'border-line bg-violet-soft text-violet-ink',
    });
  }

  const repoCounts = new Map<string, number>();
  for (const pr of detail.recent.merged_prs) {
    if (pr.repo_full_name)
      repoCounts.set(pr.repo_full_name, (repoCounts.get(pr.repo_full_name) ?? 0) + 1);
  }
  for (const thread of detail.recent.threads) {
    if (thread.repo_full_name) {
      repoCounts.set(thread.repo_full_name, (repoCounts.get(thread.repo_full_name) ?? 0) + 1);
    }
  }
  const repoChips: HighlightChip[] = Array.from(repoCounts.entries())
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 2)
    .map(([repo]) => ({
      key: `repo-${repo}`,
      label: repo,
      node: <span className="break-all font-mono text-[11px]">{repo}</span>,
      icon: <Code2 className="h-3 w-3" aria-hidden="true" />,
      className: 'border-line-soft bg-surface-2 text-ink',
    }));

  const selected: HighlightChip[] = [];
  const reserveRoles = Math.min(roleChips.length, 1);
  const reserveRepos = Math.min(repoChips.length, 1);
  const signalBudget = Math.max(0, 6 - reserveRoles - reserveRepos);
  selected.push(...signals.slice(0, signalBudget));
  selected.push(...roleChips.slice(0, reserveRoles));
  selected.push(...repoChips.slice(0, reserveRepos));

  const used = new Set(selected.map((chip) => chip.key));
  for (const candidate of [...signals, ...roleChips, ...repoChips]) {
    if (selected.length >= 6) break;
    if (used.has(candidate.key)) continue;
    selected.push(candidate);
    used.add(candidate.key);
  }
  return selected;
}

export function ContributorProofPage() {
  const params = useParams();
  const login = (params.login ?? '').trim().toLowerCase();
  const { selectedOrg, meta } = useOrg();
  const { t, locale } = useLocale();

  const detailQuery = useQuery({
    queryKey: queryKeys.contributor(login, selectedOrg),
    queryFn: () => getContributor(login, selectedOrg),
    enabled: Boolean(login),
    retry: false,
  });

  const detail = detailQuery.data;

  const verificationQuery = useQuery({
    queryKey: queryKeys.proofVerification(login),
    queryFn: () => fetchAndVerifyProof(login),
    enabled: Boolean(detailQuery.data),
    retry: false,
    staleTime: 30_000,
  });

  const outcome = verificationQuery.data;

  const orgNames = useMemo(() => {
    if (!detail) return [];
    return Array.from(
      new Set([
        ...(detail.roles ?? []).map((role) => role.github_org),
        ...(detail.orgs ?? []).map((org) => org.github_org),
      ]),
    );
  }, [detail]);

  const orgSnapshotQueries = useQueries({
    queries: orgNames.map((org) => ({
      queryKey: queryKeys.org(org),
      queryFn: () => getOrg(org),
      staleTime: 60_000,
      retry: false,
    })),
  });

  const sigRoles = useMemo(() => {
    const found: Array<{ org: string; key: string; kind: string; lead: boolean }> = [];
    orgNames.forEach((org, index) => {
      const snapshot = orgSnapshotQueries[index]?.data;
      if (!org || !snapshot) return;
      for (const group of snapshot.groups ?? []) {
        const leads = (group.leads ?? []).map((item) => item.toLowerCase());
        const members = (group.members ?? []).map((item) => item.toLowerCase());
        if (leads.includes(login)) {
          found.push({ org, key: group.key, kind: group.kind ?? 'group', lead: true });
        } else if (members.includes(login)) {
          found.push({ org, key: group.key, kind: group.kind ?? 'group', lead: false });
        }
      }
    });
    return found;
  }, [orgNames, orgSnapshotQueries, login]);

  const identityEntries = useMemo(() => {
    if (!detail) return [];
    const merged = new Map<string, { provider: string; handle: unknown }>();
    for (const role of detail.roles ?? []) {
      for (const [provider, handle] of Object.entries(role.identities ?? {})) {
        const key = `${provider}:${String(handle)}`;
        if (!merged.has(key)) merged.set(key, { provider, handle });
      }
    }
    return Array.from(merged.values());
  }, [detail]);

  const [cardTheme, setCardTheme] = useState<'light' | 'dark'>('light');
  const [activeModal, setActiveModal] = useState<'share' | 'verify' | null>(null);
  const [evidenceTab, setEvidenceTab] = useState<'prs' | 'threads' | 'comments'>('prs');

  const verificationView = deriveVerification(
    verificationQuery.isLoading,
    verificationQuery.isError,
    outcome,
    t,
  );

  if (detailQuery.isLoading) {
    return (
      <div className="osdi-enter">
        <PageHeader
          eyebrow={t('proof.eyebrow')}
          icon={<BadgeCheck className="h-3.5 w-3.5" aria-hidden="true" />}
          title={`@${login}`}
          description={t('proof.descriptionShort')}
        />
        <LoadingState label={t('proof.loading', { login })} />
      </div>
    );
  }

  if (detailQuery.error) {
    const notFound = detailQuery.error instanceof ApiError && detailQuery.error.status === 404;
    return (
      <div className="osdi-enter">
        <PageHeader
          eyebrow={t('proof.eyebrow')}
          icon={<BadgeCheck className="h-3.5 w-3.5" aria-hidden="true" />}
          title={`@${login}`}
          description={t('proof.descriptionShort')}
        />
        {notFound ? (
          <Panel>
            <EmptyState
              title={t('proof.notFoundTitle', { login })}
              description={t('proof.notFoundDesc')}
              icon={<BadgeCheck className="h-5 w-5" aria-hidden="true" />}
            />
            <div className="flex justify-center pb-6">
              <Link
                to="/contributors"
                className="inline-flex items-center gap-1.5 rounded-[4px] border-2 border-line bg-surface px-3 py-1.5 text-xs font-semibold text-ink shadow-brutal-sm transition hover:-translate-y-0.5 hover:bg-surface-2"
              >
                <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
                {t('proof.backToContributors')}
              </Link>
            </div>
          </Panel>
        ) : (
          <ErrorState
            error={detailQuery.error}
            title={t('proof.loadError', { login })}
            onRetry={() => void detailQuery.refetch()}
          />
        )}
      </div>
    );
  }

  if (!detail) return null;

  const primaryRole = detail.roles[0];
  const displayName = detail.roles.find((role) => role.name)?.name ?? null;
  const bio = detail.roles.find((role) => role.bio)?.bio ?? null;
  const threadUrls = new Map(detail.recent.threads.map((thread) => [thread.uri, thread.url]));
  const publicBaseUrl = (
    meta?.public_url || (typeof window !== 'undefined' ? window.location.origin : '')
  ).replace(/\/+$/, '');
  const encodedLogin = encodeURIComponent(detail.login);
  const defaultCanonicalUrl = `${publicBaseUrl}/c/${encodedLogin}`;
  const windowPathname =
    typeof window !== 'undefined' && window.location ? window.location.pathname : '';
  const canonicalUrl =
    typeof window !== 'undefined' && window.location?.href && /\/c\/[^/?#]+/.test(windowPathname)
      ? window.location.href
      : defaultCanonicalUrl;
  const cardPath = cardUrl(detail.login, cardTheme);
  const lightCardPath = cardUrl(detail.login);
  const darkCardPath = cardUrl(detail.login, 'dark');
  const absoluteCardUrl = `${publicBaseUrl}${lightCardPath}`;
  const absoluteDarkCardUrl = `${publicBaseUrl}${darkCardPath}`;
  const proofPath = proofUrl(detail.login);
  const issuerOrgs = orgNames.length > 0 ? orgNames.join(', ') : (meta?.site_name ?? 'OSDI');
  const highlights = buildHighlights(detail, sigRoles, t);

  const issuesOpened = detail.totals.issues_opened ?? 0;
  const issuesReplied = detail.totals.issues_replied ?? 0;
  const issuesTotal = getIssuesTotal(detail.totals);
  const discussionsAnswered = detail.totals.discussions_answered ?? 0;
  const communityReplied = detail.totals.community_replied ?? 0;
  const communityRepliesTotal = getCommunityRepliesTotal(detail.totals);
  const discordPostsOpened = detail.totals.discord_posts_opened ?? 0;
  const communityPostsTotal = getCommunityPostsTotal(detail.totals);
  const hasReplyBreakdown = issuesReplied > 0 || communityReplied > 0 || discordPostsOpened > 0;

  const summaryStats: Array<{
    key: string;
    label: string;
    value: string;
    hint?: string;
    title?: string;
  }> = [
    {
      key: 'prs-opened',
      label: t('proof.prsOpenedLabel'),
      value: formatNumber(detail.totals.prs_opened),
    },
    {
      key: 'pr-reviews',
      label: t('proof.stat.prReviews'),
      value: formatNumber(detail.totals.prs_reviewed),
    },
    {
      key: 'issues',
      label: t('proof.facts.threads'),
      value: formatNumber(issuesTotal),
      hint:
        issuesReplied > 0
          ? t('radar.issuesOpenedHelped', {
              opened: formatNumber(issuesOpened),
              replied: formatNumber(issuesReplied),
            })
          : undefined,
      title: t('proof.table.issuesHint'),
    },
    {
      key: 'qa',
      label: t('proof.stat.issuesQa'),
      value: formatNumber(communityRepliesTotal),
      hint:
        communityReplied > 0
          ? t('proof.stat.acceptedHint', { count: formatNumber(discussionsAnswered) })
          : undefined,
      title: t('proof.table.answersHint'),
    },
  ];

  const evidenceTabs: Array<{
    id: 'prs' | 'threads' | 'comments';
    label: string;
    count: number;
    icon: ReactNode;
  }> = [
    {
      id: 'prs',
      label: t('proof.facts.mergedPrs'),
      count: detail.recent.merged_prs.length,
      icon: <GitMerge className="h-3.5 w-3.5" aria-hidden="true" />,
    },
    {
      id: 'threads',
      label: t('proof.facts.threads'),
      count: detail.recent.threads.length,
      icon: <BadgeCheck className="h-3.5 w-3.5" aria-hidden="true" />,
    },
    {
      id: 'comments',
      label: t('proof.facts.comments'),
      count: detail.recent.comments.length,
      icon: <MessageCircle className="h-3.5 w-3.5" aria-hidden="true" />,
    },
  ];

  return (
    <div className="osdi-enter">
      {/* Top credential issuer & live verification banner */}
      <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <Link
            to="/contributors"
            className="inline-flex items-center gap-1.5 rounded-[4px] border-2 border-line bg-surface px-2.5 py-1.5 text-xs font-semibold text-ink shadow-brutal-sm transition hover:-translate-y-0.5 hover:bg-surface-2"
          >
            <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
            {t('proof.backToContributors')}
          </Link>
          <span className="inline-flex min-w-0 max-w-full items-center gap-1.5 rounded-full border border-line-soft bg-surface-2 px-3 py-1.5 text-[11px] text-muted">
            <BadgeCheck className="h-3.5 w-3.5 shrink-0 text-violet" aria-hidden="true" />
            <span className="min-w-0 break-words [overflow-wrap:anywhere]">
              {t('proof.issuerLabel', { orgs: issuerOrgs })}
            </span>
          </span>
        </div>
        <div className="flex items-center gap-2">
          <span className="hidden text-[10px] font-bold uppercase tracking-[0.16em] text-muted sm:inline">
            {t('proof.liveVerification')}
          </span>
          <button
            type="button"
            onClick={() => setActiveModal('verify')}
            data-testid="proof-verification-badge"
            aria-haspopup="dialog"
            className={`inline-flex items-center gap-2 rounded-[6px] border-2 px-3 py-2 text-xs font-semibold shadow-brutal-sm transition hover:-translate-y-0.5 focus:outline-none focus-visible:ring-2 focus-visible:ring-violet ${TONE_CLASSES[verificationView.tone]}`}
          >
            {verificationView.icon}
            <span data-testid="proof-verification-label">{verificationView.sealLabel}</span>
          </button>
        </div>
      </div>

      <div className="space-y-5">
        {/* Hero credential stage */}
        <div className="grid gap-5 lg:grid-cols-12 lg:items-stretch">
          <div className="min-w-0 lg:col-span-7">
            <Panel className="flex h-full flex-col overflow-hidden">
              <div
                className="h-1.5 w-full shrink-0 bg-gradient-to-r from-violet via-coral to-signal"
                aria-hidden="true"
              />
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line-soft px-4 py-3 sm:px-5">
                <div className="min-w-0">
                  <div className="text-[10px] font-bold uppercase tracking-[0.18em] text-violet-ink">
                    {t('proof.credentialStage')}
                  </div>
                  <div className="mt-0.5 text-[11px] text-muted">{t('proof.cardDimensions')}</div>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <fieldset
                    aria-label={t('proof.liveSvg')}
                    className="m-0 inline-flex min-w-0 overflow-hidden rounded-[4px] border-2 border-line bg-surface p-0 shadow-brutal-sm"
                  >
                    <button
                      type="button"
                      aria-pressed={cardTheme === 'light'}
                      onClick={() => setCardTheme('light')}
                      data-testid="proof-card-theme-light"
                      className={`px-2.5 py-1 text-[10px] font-semibold transition ${
                        cardTheme === 'light'
                          ? 'bg-ink text-surface'
                          : 'bg-surface text-ink hover:bg-surface-2'
                      }`}
                    >
                      {t('layout.themeLight')}
                    </button>
                    <button
                      type="button"
                      aria-pressed={cardTheme === 'dark'}
                      onClick={() => setCardTheme('dark')}
                      data-testid="proof-card-theme-dark"
                      className={`border-l-2 border-line px-2.5 py-1 text-[10px] font-semibold transition ${
                        cardTheme === 'dark'
                          ? 'bg-ink text-surface'
                          : 'bg-surface text-ink hover:bg-surface-2'
                      }`}
                    >
                      {t('layout.themeDark')}
                    </button>
                  </fieldset>
                  <a
                    href={cardPath}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1.5 rounded-[4px] border-2 border-line bg-surface px-2.5 py-1 text-[10px] font-semibold text-ink shadow-brutal-sm transition hover:-translate-y-0.5 hover:bg-surface-2"
                  >
                    {t('proof.openCard')}
                    <ExternalLink className="h-3 w-3" aria-hidden="true" />
                  </a>
                </div>
              </div>
              <div className="relative flex flex-1 items-center justify-center overflow-hidden bg-surface-2 p-3 [background-image:radial-gradient(var(--osdi-grid)_1px,transparent_1px)] [background-size:18px_18px] sm:p-5">
                <img
                  src={cardPath}
                  alt={t('proof.liveSvgAlt', { login: detail.login })}
                  className="block h-auto w-full"
                  data-testid="proof-card-image"
                />
              </div>
              <p className="border-t border-line-soft px-4 py-3 text-[11px] leading-relaxed text-muted sm:px-5">
                {t('proof.liveSvgDescA')}{' '}
                <span className="break-all font-mono text-ink [overflow-wrap:anywhere]">
                  {cardPath}
                </span>
                {t('proof.liveSvgDescB')}
              </p>
            </Panel>
          </div>

          <div className="min-w-0 lg:col-span-5">
            <Panel className="flex h-full flex-col overflow-hidden">
              <div
                className="h-1.5 w-full shrink-0 bg-gradient-to-r from-signal via-violet to-coral"
                aria-hidden="true"
              />
              <div className="flex flex-1 flex-col gap-4 p-4 sm:p-5">
                <div className="flex min-w-0 items-start gap-4">
                  <ContributorAvatar
                    login={detail.login}
                    src={detail.avatar_url}
                    size="xl"
                    className="border-2 border-line shadow-brutal-sm"
                  />
                  <div className="min-w-0 flex-1">
                    <div className="text-[10px] font-bold uppercase tracking-[0.18em] text-violet-ink">
                      {t('proof.recipientDossier')}
                    </div>
                    <h1 className="mt-0.5 truncate text-2xl font-bold tracking-tight text-ink">
                      @{detail.login}
                    </h1>
                    {displayName ? (
                      <div className="mt-0.5 truncate text-sm font-semibold text-ink">
                        {displayName}
                      </div>
                    ) : null}
                    {bio ? <p className="mt-2 text-xs leading-relaxed text-muted">{bio}</p> : null}
                  </div>
                </div>

                <div
                  className="flex flex-wrap items-center gap-1.5"
                  data-testid="contributor-role-badges"
                >
                  {detail.roles.length === 0 && sigRoles.length === 0 ? (
                    <span className="text-[11px] text-muted">{t('proof.noRole')}</span>
                  ) : null}
                  {detail.roles.map((role) => (
                    <RoleBadge
                      key={`${role.github_org}-${role.key}-${role.org_role}`}
                      role={role.org_role}
                      org={role.github_org}
                    />
                  ))}
                  {sigRoles.map((sigRole) => (
                    <span
                      key={`${sigRole.org}-${sigRole.key}`}
                      className="inline-flex max-w-full items-center gap-1.5 rounded-full border border-line-soft bg-violet-soft px-2.5 py-0.5 text-[11px] font-semibold text-violet-ink"
                    >
                      <Award className="h-3 w-3 shrink-0" aria-hidden="true" />
                      {sigRole.lead ? t('proof.sigLead') : t('proof.groupMember')}
                      <span className="break-all font-mono text-[10px] font-normal opacity-85 [overflow-wrap:anywhere]">
                        {sigRole.kind}:{sigRole.key} @ {sigRole.org}
                      </span>
                    </span>
                  ))}
                </div>

                {identityEntries.length > 0 ? (
                  <div className="flex flex-wrap gap-1.5" data-testid="contributor-identity-badges">
                    {identityEntries.map(({ provider, handle }) => (
                      <span
                        key={`${provider}:${String(handle)}`}
                        className="max-w-full break-all rounded border border-line-soft bg-surface-2 px-1.5 py-0.5 font-mono text-[10px] text-muted [overflow-wrap:anywhere]"
                      >
                        {provider}:{String(handle)}
                      </span>
                    ))}
                  </div>
                ) : null}

                <div className="flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-muted">
                  <span>
                    {t('proof.firstSeen')}{' '}
                    <span className="text-ink">
                      {formatRelativeTime(detail.first_seen_at, locale)}
                    </span>
                  </span>
                  <span>
                    {t('proof.lastActive')}{' '}
                    <span className="text-ink">
                      {formatRelativeTime(detail.last_active_at, locale)}
                    </span>
                  </span>
                </div>
                <div
                  className="rounded-[4px] border border-line-soft bg-surface-2 px-3 py-2 text-[11px] tabular-nums text-muted"
                  data-testid="proof-summary"
                >
                  <div>
                    {t('proof.summary', {
                      prs: formatNumber(detail.totals.prs_opened),
                      reviews: formatNumber(detail.totals.prs_reviewed),
                      issues: formatNumber(issuesTotal),
                      qa: formatNumber(communityRepliesTotal),
                    })}
                  </div>
                  {hasReplyBreakdown ? (
                    <div
                      className="mt-1 text-[10px] leading-relaxed tabular-nums"
                      data-testid="proof-summary-breakdown"
                    >
                      {t('proof.summaryBreakdown', {
                        opened: formatNumber(issuesOpened),
                        helped: formatNumber(issuesReplied),
                        posts: formatNumber(communityPostsTotal),
                        replied: formatNumber(communityReplied),
                      })}
                    </div>
                  ) : null}
                </div>

                <div data-testid="proof-highlights">
                  <div className="mb-2 flex items-center gap-2">
                    <Sparkles className="h-3.5 w-3.5 text-violet" aria-hidden="true" />
                    <div>
                      <div className="text-[11px] font-bold uppercase tracking-wider text-muted">
                        {t('proof.highlightsTitle')}
                      </div>
                      <div className="text-[10px] text-muted">{t('proof.highlightsSubtitle')}</div>
                    </div>
                  </div>
                  {highlights.length > 0 ? (
                    <div className="flex flex-wrap gap-1.5">
                      {highlights.map((chip) => (
                        <span
                          key={chip.key}
                          title={chip.label}
                          className={`inline-flex max-w-full items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-semibold ${chip.className}`}
                        >
                          <span className="shrink-0">{chip.icon}</span>
                          {chip.node ?? <span className="break-words">{chip.label}</span>}
                        </span>
                      ))}
                    </div>
                  ) : (
                    <p className="text-[11px] text-muted">{t('proof.noHighlights')}</p>
                  )}
                </div>

                <div className="mt-auto flex flex-col gap-2 pt-1 sm:flex-row">
                  <button
                    type="button"
                    onClick={() => setActiveModal('share')}
                    data-testid="proof-share-button"
                    className="inline-flex flex-1 items-center justify-center gap-2 rounded-[4px] border-2 border-line bg-violet px-4 py-2.5 text-xs font-bold text-surface shadow-brutal-sm transition hover:-translate-y-0.5"
                  >
                    <Share2 className="h-3.5 w-3.5" aria-hidden="true" />
                    {t('proof.action.share')}
                  </button>
                  <button
                    type="button"
                    onClick={() => setActiveModal('verify')}
                    data-testid="proof-verify-button"
                    className="inline-flex flex-1 items-center justify-center gap-2 rounded-[4px] border-2 border-line bg-surface px-4 py-2.5 text-xs font-semibold text-ink shadow-brutal-sm transition hover:-translate-y-0.5 hover:bg-surface-2"
                  >
                    <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
                    {t('proof.action.verify')}
                  </button>
                </div>
              </div>
            </Panel>
          </div>
        </div>

        {/* Contribution profile row */}
        <div className="grid gap-5 lg:grid-cols-2">
          <Panel className="flex min-w-0 flex-col">
            <PanelHeader
              title={t('proof.radarTitle')}
              subtitle={t('proof.radarSubtitle')}
              icon={<BadgeCheck className="h-4 w-4" aria-hidden="true" />}
            />
            <div className="flex flex-1 flex-col p-4 sm:p-5">
              <ContributorRadar totals={detail.totals} />
              <div className="mt-5 grid grid-cols-2 gap-3 border-t border-line-soft pt-4 sm:grid-cols-4">
                {summaryStats.map((stat) => (
                  <div
                    key={stat.key}
                    data-testid={`proof-kpi-${stat.key}`}
                    title={stat.title}
                    className="min-w-0 rounded-[4px] border border-line-soft bg-surface-2 px-3 py-2.5"
                  >
                    <div
                      className="truncate text-[10px] font-semibold uppercase tracking-wider text-muted"
                      title={stat.label}
                    >
                      {stat.label}
                    </div>
                    <div
                      className="mt-1 break-all font-mono text-base font-bold tabular-nums text-ink"
                      data-testid={`proof-kpi-${stat.key}-value`}
                    >
                      {stat.value}
                    </div>
                    {stat.hint ? (
                      <div className="mt-0.5 text-[10px] leading-snug tabular-nums text-muted">
                        {stat.hint}
                      </div>
                    ) : null}
                  </div>
                ))}
              </div>
              <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-[4px] border border-line-soft bg-surface-2 px-3 py-2 text-[11px]">
                <span className="text-muted">{t('proof.stat.codeVolume')}</span>
                <span className="font-mono">
                  <span className="text-signal-ink">
                    +{formatNumber(detail.totals.total_additions)}
                  </span>{' '}
                  <span className="text-danger">
                    −{formatNumber(detail.totals.total_deletions)}
                  </span>{' '}
                  <span className="text-muted">
                    {t('proof.stat.lines', { count: formatNumber(detail.totals.total_deletions) })}
                  </span>
                </span>
              </div>
            </div>
          </Panel>

          <Panel className="flex min-w-0 flex-col">
            <PanelHeader
              title={t('proof.orgAndTenureTitle')}
              subtitle={t('proof.orgAndTenureSubtitle')}
              icon={<Award className="h-4 w-4" aria-hidden="true" />}
              actions={
                <span className="rounded-full border border-line-soft bg-surface-2 px-2 py-0.5 font-mono text-[10px] text-muted">
                  {detail.orgs.length === 1
                    ? t('proof.orgCountOne', { count: detail.orgs.length })
                    : t('proof.orgCountMany', { count: detail.orgs.length })}
                </span>
              }
            />
            {detail.orgs.length === 0 ? (
              <EmptyState
                title={t('proof.noOrgStatsTitle')}
                description={t('proof.noOrgStatsDesc')}
              />
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[560px] text-left text-xs">
                  <thead>
                    <tr className="border-b border-line-soft text-[10px] uppercase tracking-wider text-muted">
                      <th className="px-4 py-3 font-semibold">{t('proof.table.org')}</th>
                      <th className="px-3 py-3 font-semibold">{t('proof.table.role')}</th>
                      <th className="px-3 py-3 text-right font-semibold">
                        {t('proof.table.mergedPrs')}
                      </th>
                      <th className="px-3 py-3 text-right font-semibold">
                        {t('proof.table.reviews')}
                      </th>
                      <th
                        className="px-3 py-3 text-right font-semibold"
                        title={t('proof.table.issuesHint')}
                      >
                        {t('proof.table.issues')}
                      </th>
                      <th
                        className="px-3 py-3 text-right font-semibold"
                        title={t('proof.table.answersHint')}
                      >
                        {t('proof.table.answers')}
                      </th>
                      <th className="px-4 py-3 text-right font-semibold">
                        {t('proof.table.lastActive')}
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line-soft">
                    {detail.orgs.map((org) => (
                      <tr key={org.github_org} className="transition hover:bg-surface-2">
                        <td className="px-4 py-3.5">
                          <Link
                            to={`/governance?org=${encodeURIComponent(org.github_org)}`}
                            className="font-mono font-semibold text-violet-ink transition hover:text-coral-ink"
                          >
                            {org.github_org}
                          </Link>
                        </td>
                        <td className="px-3 py-3.5">
                          {org.role ? (
                            <RoleBadge role={org.role} />
                          ) : (
                            <span className="text-muted">—</span>
                          )}
                        </td>
                        <td className="px-3 py-3.5 text-right font-mono tabular-nums text-ink">
                          {formatNumber(org.prs_merged)}
                        </td>
                        <td className="px-3 py-3.5 text-right font-mono tabular-nums text-ink">
                          {formatNumber(org.prs_reviewed)}
                        </td>
                        <td
                          className="px-3 py-3.5 text-right font-mono tabular-nums text-ink"
                          data-testid={`org-issues-${org.github_org}`}
                          title={
                            (org.issues_replied ?? 0) > 0
                              ? t('radar.issuesOpenedHelped', {
                                  opened: formatNumber(org.issues_opened ?? 0),
                                  replied: formatNumber(org.issues_replied ?? 0),
                                })
                              : undefined
                          }
                        >
                          {formatNumber(getIssuesTotal(org))}
                        </td>
                        <td
                          className="px-3 py-3.5 text-right font-mono tabular-nums text-ink"
                          data-testid={`org-qa-${org.github_org}`}
                          title={
                            (org.community_replied ?? 0) > 0
                              ? t('proof.table.communityRepliesHint', {
                                  count: formatNumber(getCommunityRepliesTotal(org)),
                                  accepted: formatNumber(org.discussions_answered ?? 0),
                                })
                              : undefined
                          }
                        >
                          {formatNumber(getCommunityRepliesTotal(org))}
                        </td>
                        <td
                          className="px-4 py-3.5 text-right text-muted"
                          title={formatDateTime(org.last_active_at, locale)}
                        >
                          {formatRelativeTime(org.last_active_at, locale)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {detail.roles.length > 0 ? (
              <div className="border-t border-line-soft px-4 py-3 text-[11px] text-muted">
                {t('proof.officialRoleKey')}{' '}
                <span className="font-mono text-ink">{primaryRole?.key ?? detail.login}</span>
                {identityEntries.length > 0 ? (
                  <>
                    {' '}
                    · {t('proof.linkedIdentities')}{' '}
                    <span className="break-all font-mono text-ink [overflow-wrap:anywhere]">
                      {identityEntries
                        .map(({ provider, handle }) => `${provider}=${String(handle)}`)
                        .join(', ')}
                    </span>
                  </>
                ) : null}
              </div>
            ) : null}
          </Panel>
        </div>

        {/* Verifiable public evidence */}
        <Panel>
          <PanelHeader
            title={t('proof.evidenceTitle')}
            subtitle={t('proof.evidenceSubtitle')}
            icon={<Layers className="h-4 w-4" aria-hidden="true" />}
          />
          <div className="border-b border-line-soft px-4 pt-3 sm:px-5">
            <div
              role="tablist"
              aria-label={t('proof.evidenceTablistAria')}
              className="flex flex-wrap gap-1.5"
            >
              {evidenceTabs.map((item) => {
                const active = evidenceTab === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    data-testid={`evidence-tab-${item.id}`}
                    onClick={() => setEvidenceTab(item.id)}
                    className={`inline-flex items-center gap-1.5 rounded-t-[4px] border-2 border-b-0 px-3 py-2 text-xs font-semibold transition ${
                      active
                        ? 'border-line bg-surface text-ink'
                        : 'border-transparent text-muted hover:text-ink'
                    }`}
                  >
                    {item.icon}
                    {item.label}
                    <span className="rounded-full border border-line-soft bg-surface-2 px-1.5 py-0.5 font-mono text-[10px] text-muted">
                      {item.count}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          <div data-testid="verifiable-facts">
            <div
              role="tabpanel"
              aria-label={t('proof.facts.mergedPrs')}
              className={evidenceTab === 'prs' ? 'block' : 'hidden'}
            >
              {detail.recent.merged_prs.length === 0 ? (
                <p className="px-5 py-6 text-xs text-muted">{t('proof.facts.noMerged')}</p>
              ) : (
                <ul className="divide-y divide-line-soft">
                  {detail.recent.merged_prs.map((pr) => {
                    const href = safeExternalUrl(pr.url);
                    const inner = (
                      <>
                        <div className="flex items-start gap-2">
                          <span className="min-w-0 flex-1 text-xs font-medium leading-snug text-ink transition group-hover:text-violet-ink">
                            {pr.title}
                          </span>
                          <ExternalLink
                            className="mt-0.5 h-3 w-3 shrink-0 text-muted group-hover:text-violet-ink"
                            aria-hidden="true"
                          />
                        </div>
                        <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-[10px] text-muted">
                          <span className="font-mono text-ink">{pr.repo_full_name}</span>
                          <span aria-hidden="true">·</span>
                          <span className="font-mono text-signal-ink">
                            +{formatNumber(pr.additions)}
                          </span>
                          <span className="font-mono text-danger">
                            −{formatNumber(pr.deletions)}
                          </span>
                          <span>{t('proof.facts.files', { count: pr.changed_files })}</span>
                          {pr.review_count > 0 ? (
                            <>
                              <span aria-hidden="true">·</span>
                              <span>
                                {t('proof.facts.reviewCount', { count: pr.review_count })}
                              </span>
                            </>
                          ) : null}
                          {pr.merged_at ? (
                            <>
                              <span aria-hidden="true">·</span>
                              <span>{formatRelativeTime(pr.merged_at, locale)}</span>
                            </>
                          ) : null}
                        </div>
                      </>
                    );
                    return (
                      <li key={pr.thread_uri}>
                        {href ? (
                          <a
                            href={href}
                            target="_blank"
                            rel="noreferrer"
                            className="group block px-4 py-3 transition hover:bg-surface-2 sm:px-5"
                          >
                            {inner}
                          </a>
                        ) : (
                          <div className="group block px-4 py-3 sm:px-5">{inner}</div>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>

            <div
              role="tabpanel"
              aria-label={t('proof.facts.threads')}
              className={evidenceTab === 'threads' ? 'block' : 'hidden'}
            >
              {detail.recent.threads.length === 0 ? (
                <p className="px-5 py-6 text-xs text-muted">{t('proof.facts.noThreads')}</p>
              ) : (
                <ul className="divide-y divide-line-soft">
                  {detail.recent.threads.map((thread) => {
                    const href = safeExternalUrl(thread.url);
                    const inner = (
                      <>
                        <div className="flex flex-wrap items-center gap-1.5">
                          <KindBadge kind={thread.kind} />
                          <StateBadge state={thread.state} />
                        </div>
                        <div className="mt-1.5 flex items-start gap-2">
                          <span className="min-w-0 flex-1 text-xs font-medium leading-snug text-ink transition group-hover:text-violet-ink">
                            {thread.title}
                          </span>
                          <ExternalLink
                            className="mt-0.5 h-3 w-3 shrink-0 text-muted group-hover:text-violet-ink"
                            aria-hidden="true"
                          />
                        </div>
                        <div className="mt-1.5 flex flex-wrap items-center gap-x-2 text-[10px] text-muted">
                          {thread.repo_full_name ? (
                            <span className="font-mono">{thread.repo_full_name}</span>
                          ) : null}
                          <span>{formatRelativeTime(thread.created_at, locale)}</span>
                        </div>
                      </>
                    );
                    return (
                      <li key={thread.uri}>
                        {href ? (
                          <a
                            href={href}
                            target="_blank"
                            rel="noreferrer"
                            className="group block px-4 py-3 transition hover:bg-surface-2 sm:px-5"
                          >
                            {inner}
                          </a>
                        ) : (
                          <div className="group block px-4 py-3 sm:px-5">{inner}</div>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>

            <div
              role="tabpanel"
              aria-label={t('proof.facts.comments')}
              className={evidenceTab === 'comments' ? 'block' : 'hidden'}
            >
              {detail.recent.comments.length === 0 ? (
                <p className="px-5 py-6 text-xs text-muted">{t('proof.facts.noComments')}</p>
              ) : (
                <ul className="divide-y divide-line-soft">
                  {detail.recent.comments.map((comment) => {
                    const href = commentLink(comment, threadUrls);
                    const inner = (
                      <>
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="rounded border border-line-soft bg-surface-2 px-1.5 py-0.5 text-[10px] text-muted">
                            {comment.kind.replace(/_/g, ' ')}
                          </span>
                          {comment.review_state ? (
                            <ReviewStateBadge state={comment.review_state} />
                          ) : null}
                          {comment.is_answer ? (
                            <span className="rounded-full border border-line-soft bg-amber-soft px-2 py-0.5 text-[10px] font-medium text-amber">
                              {t('proof.facts.acceptedAnswer')}
                            </span>
                          ) : null}
                        </div>
                        {comment.body ? (
                          <p className="mt-1.5 text-xs leading-relaxed text-ink transition group-hover:text-violet-ink">
                            {truncate(stripMarkdown(comment.body), 130)}
                          </p>
                        ) : null}
                        <div className="mt-1.5 flex flex-wrap items-center gap-x-2 text-[10px] text-muted">
                          <span className="break-all font-mono [overflow-wrap:anywhere]">
                            {comment.thread_uri}
                          </span>
                          <span>{formatRelativeTime(comment.created_at, locale)}</span>
                        </div>
                      </>
                    );
                    return (
                      <li key={comment.id}>
                        {href ? (
                          <a
                            href={href}
                            target="_blank"
                            rel="noreferrer"
                            className="group block px-4 py-3 transition hover:bg-surface-2 sm:px-5"
                          >
                            {inner}
                          </a>
                        ) : (
                          <Link
                            to={`/explore?uri=${encodeURIComponent(comment.thread_uri)}`}
                            className="group block px-4 py-3 transition hover:bg-surface-2 sm:px-5"
                          >
                            {inner}
                          </Link>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          </div>
        </Panel>

        <div className="flex flex-wrap gap-x-4 gap-y-1 px-1 text-[11px] text-muted">
          <Link
            to="/contributors"
            className="inline-flex items-center gap-1 transition hover:text-violet-ink"
          >
            <ArrowLeft className="h-3 w-3" aria-hidden="true" />
            {t('proof.allContributors')}
          </Link>
          <span className="text-line-soft">·</span>
          <Link
            to={`/explore?author=${encodeURIComponent(detail.login)}`}
            className="inline-flex items-center gap-1 transition hover:text-violet-ink"
          >
            {t('proof.exploreThreads')}
            <ArrowRight className="h-3 w-3" aria-hidden="true" />
          </Link>
        </div>
      </div>

      {activeModal === 'share' ? (
        <ShareModal
          login={detail.login}
          canonicalUrl={canonicalUrl}
          absoluteCardUrl={absoluteCardUrl}
          absoluteDarkCardUrl={absoluteDarkCardUrl}
          cardPath={lightCardPath}
          darkCardPath={darkCardPath}
          proofPath={proofPath}
          onClose={() => setActiveModal(null)}
        />
      ) : null}

      {activeModal === 'verify' ? (
        <VerifyModal
          verificationView={verificationView}
          outcome={outcome}
          isFetching={verificationQuery.isFetching}
          onReverify={() => void verificationQuery.refetch()}
          onClose={() => setActiveModal(null)}
        />
      ) : null}
    </div>
  );
}
