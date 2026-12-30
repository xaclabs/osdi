import { useId } from 'react';
import { useLocale } from '../i18n/LocaleContext';
import {
  getCommunityPostsTotal,
  getCommunityRepliesTotal,
  getIssuesTotal,
} from '../lib/contributorMetrics';
import { formatCompactNumber, formatNumber } from '../lib/format';
import type { ContributorTotals } from '../lib/types';

interface Dimension {
  key: string;
  label: string;
  value: number;
  detail: string;
  secondary?: string;
  color: string;
  textColor: string;
}

function polar(
  cx: number,
  cy: number,
  radius: number,
  angleDegrees: number,
): { x: number; y: number } {
  const radians = (angleDegrees * Math.PI) / 180;
  return { x: cx + Math.cos(radians) * radius, y: cy + Math.sin(radians) * radius };
}

export function ContributorRadar({ totals }: { totals: ContributorTotals }) {
  const { t } = useLocale();
  const radarUid = useId().replace(/:/g, '');
  const fillGradientId = `radar-fill-${radarUid}`;
  const strokeGradientId = `radar-stroke-${radarUid}`;

  const issuesOpened = totals.issues_opened ?? 0;
  const issuesReplied = totals.issues_replied ?? 0;
  const discussionsAnswered = totals.discussions_answered ?? 0;
  const communityReplied = totals.community_replied ?? 0;
  const discordPostsOpened = totals.discord_posts_opened ?? 0;
  const issuesTotal = getIssuesTotal(totals);
  const communityRepliesTotal = getCommunityRepliesTotal(totals);
  const communityPostsTotal = getCommunityPostsTotal(totals);

  const issuesDetail =
    issuesReplied > 0
      ? t('radar.issuesOpenedHelped', {
          opened: formatNumber(issuesOpened),
          replied: formatNumber(issuesReplied),
        })
      : t('radar.issuesOpened', { count: formatNumber(issuesOpened) });

  const communityDetail =
    communityReplied > 0
      ? discussionsAnswered > 0 && communityReplied > discussionsAnswered
        ? t('radar.communityRepliesAccepted', {
            count: formatNumber(communityRepliesTotal),
            accepted: formatNumber(discussionsAnswered),
          })
        : t('radar.communityReplies', { count: formatNumber(communityRepliesTotal) })
      : t('radar.answers', { count: formatNumber(discussionsAnswered) });

  const dimensions: Dimension[] = [
    {
      key: 'code',
      label: t('radar.code'),
      value: totals.prs_merged,
      detail: t('radar.mergedPrs', { count: formatNumber(totals.prs_merged) }),
      secondary: t('radar.loc', {
        additions: formatCompactNumber(totals.total_additions),
        deletions: formatCompactNumber(totals.total_deletions),
      }),
      color: 'var(--osdi-violet)',
      textColor: 'var(--osdi-violet-ink)',
    },
    {
      key: 'review',
      label: t('radar.review'),
      value: totals.prs_reviewed,
      detail: t('radar.prReviews', { count: formatNumber(totals.prs_reviewed) }),
      secondary: t('radar.prsOpened', { count: formatNumber(totals.prs_opened) }),
      color: 'var(--osdi-coral)',
      textColor: 'var(--osdi-coral-ink)',
    },
    {
      key: 'triage',
      label: t('radar.triage'),
      value: issuesTotal,
      detail: issuesDetail,
      secondary:
        discordPostsOpened > 0
          ? t('radar.communityThreads', { count: formatNumber(communityPostsTotal) })
          : t('radar.discussions', { count: formatNumber(communityPostsTotal) }),
      color: 'var(--osdi-signal)',
      textColor: 'var(--osdi-signal-ink)',
    },
    {
      key: 'qa',
      label: t('radar.qa'),
      value: communityRepliesTotal,
      detail: communityDetail,
      secondary:
        discordPostsOpened > 0
          ? t('radar.communityThreadsOpened', { count: formatNumber(communityPostsTotal) })
          : t('radar.discussionsOpened', { count: formatNumber(communityPostsTotal) }),
      color: 'var(--osdi-lilac)',
      textColor: 'var(--osdi-muted)',
    },
  ];

  const width = 360;
  const height = 330;
  const cx = 180;
  const cy = 166;
  const radius = 100;
  const angles = [-90, 0, 90, 180];
  const maxValue = Math.max(1, ...dimensions.map((dimension) => dimension.value));
  const ringFractions = [0.25, 0.5, 0.75, 1];

  const dataPoints = dimensions.map((dimension, index) => {
    const fraction = dimension.value / maxValue;
    return {
      ...polar(cx, cy, radius * fraction, angles[index]),
      color: dimension.color,
      textColor: dimension.textColor,
      label: dimension.label,
      value: dimension.value,
    };
  });
  const dataPolygon = dataPoints
    .map((point) => `${point.x.toFixed(2)},${point.y.toFixed(2)}`)
    .join(' ');

  const labelPositions = [
    { x: cx, y: cy - radius - 26, valueY: cy - radius - 11, anchor: 'middle' as const },
    { x: cx + radius + 14, y: cy - 2, valueY: cy + 13, anchor: 'start' as const },
    { x: cx, y: cy + radius + 20, valueY: cy + radius + 35, anchor: 'middle' as const },
    { x: cx - radius - 14, y: cy - 2, valueY: cy + 13, anchor: 'end' as const },
  ];

  return (
    <div className="grid gap-5 md:grid-cols-[320px_1fr] md:items-center">
      <div className="mx-auto w-full max-w-[360px]">
        <svg
          viewBox={`0 0 ${width} ${height}`}
          className="h-auto w-full"
          role="img"
          aria-label={t('radar.aria')}
          data-testid="contribution-radar"
        >
          <defs>
            <linearGradient id={fillGradientId} x1="0" y1="0" x2="1" y2="1">
              <stop offset="0%" stopColor="var(--osdi-violet)" stopOpacity="0.35" />
              <stop offset="50%" stopColor="var(--osdi-coral)" stopOpacity="0.28" />
              <stop offset="100%" stopColor="var(--osdi-signal)" stopOpacity="0.24" />
            </linearGradient>
            <linearGradient id={strokeGradientId} x1="0" y1="0" x2="1" y2="1">
              <stop offset="0%" stopColor="var(--osdi-violet)" />
              <stop offset="55%" stopColor="var(--osdi-coral)" />
              <stop offset="100%" stopColor="var(--osdi-signal)" />
            </linearGradient>
          </defs>

          {ringFractions.map((fraction) => (
            <polygon
              key={fraction}
              points={angles
                .map((angle) => {
                  const point = polar(cx, cy, radius * fraction, angle);
                  return `${point.x.toFixed(2)},${point.y.toFixed(2)}`;
                })
                .join(' ')}
              fill={fraction === 1 ? 'var(--osdi-surface-2)' : 'none'}
              stroke="var(--osdi-line-soft)"
              strokeWidth="1"
            />
          ))}

          {angles.map((angle) => {
            const edge = polar(cx, cy, radius, angle);
            return (
              <line
                key={angle}
                x1={cx}
                y1={cy}
                x2={edge.x}
                y2={edge.y}
                stroke="var(--osdi-line-soft)"
                strokeWidth="1"
              />
            );
          })}

          <polygon
            points={dataPolygon}
            fill={`url(#${fillGradientId})`}
            stroke={`url(#${strokeGradientId})`}
            strokeWidth="2.25"
            strokeLinejoin="round"
          />

          {dataPoints.map((point, index) => (
            <circle
              key={dimensions[index].key}
              cx={point.x}
              cy={point.y}
              r="4.5"
              fill="var(--osdi-surface)"
              stroke={point.color}
              strokeWidth="2.5"
            />
          ))}

          {dimensions.map((dimension, index) => {
            const position = labelPositions[index];
            return (
              <g key={dimension.key}>
                <text
                  x={position.x}
                  y={position.y}
                  textAnchor={position.anchor}
                  fontSize="11"
                  fontWeight="600"
                  fill="var(--osdi-ink)"
                  fontFamily='"Instrument Sans", "Noto Sans SC", ui-sans-serif, system-ui, sans-serif'
                >
                  {dimension.label}
                </text>
                <text
                  x={position.x}
                  y={position.valueY}
                  textAnchor={position.anchor}
                  fontSize="12"
                  fontWeight="700"
                  fill={dimension.textColor}
                  fontFamily="ui-monospace, monospace"
                  data-testid={`radar-axis-${dimension.key}`}
                >
                  {formatNumber(dimension.value)}
                </text>
              </g>
            );
          })}
        </svg>
      </div>

      <div className="space-y-3.5">
        {dimensions.map((dimension) => {
          const percentage = Math.round((dimension.value / maxValue) * 100);
          return (
            <div key={dimension.key} data-testid={`radar-dimension-${dimension.key}`}>
              <div className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5">
                <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
                  <span
                    className="h-2.5 w-2.5 shrink-0 rounded-full"
                    style={{ backgroundColor: dimension.color }}
                  />
                  <span className="text-sm font-semibold text-ink">{dimension.label}</span>
                  <span
                    className="text-[11px] tabular-nums text-muted"
                    data-testid={`radar-detail-${dimension.key}`}
                  >
                    {dimension.detail}
                  </span>
                </div>
                <span
                  className="font-mono text-xs font-semibold tabular-nums text-ink"
                  data-testid={`radar-value-${dimension.key}`}
                >
                  {formatNumber(dimension.value)}
                </span>
              </div>
              <div className="mt-1.5 h-2 overflow-hidden rounded-full border border-line-soft bg-surface-2">
                <div
                  className="h-full rounded-full transition-all duration-500"
                  style={{
                    width: `${Math.max(dimension.value > 0 ? 3 : 0, percentage)}%`,
                    background: `linear-gradient(90deg, color-mix(in srgb, ${dimension.color} 60%, transparent), ${dimension.color})`,
                  }}
                />
              </div>
              {dimension.secondary ? (
                <div
                  className="mt-1 text-[11px] tabular-nums text-muted"
                  data-testid={`radar-secondary-${dimension.key}`}
                >
                  {dimension.secondary}
                </div>
              ) : null}
            </div>
          );
        })}
      </div>
    </div>
  );
}
