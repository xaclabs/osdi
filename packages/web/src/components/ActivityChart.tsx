import { Activity } from 'lucide-react';
import { useCallback, useId, useMemo, useRef, useState } from 'react';
import { useLocale } from '../i18n/LocaleContext';
import type { MessageKey } from '../i18n/messages';
import { cn, formatCompactNumber, formatDayLabel, formatNumber } from '../lib/format';
import type { PulseSeriesPoint } from '../lib/types';
import { EmptyState, Panel, PanelHeader } from './States';

type MetricKey = 'prs_merged' | 'pr_reviews' | 'issues_opened' | 'community_posts';

const METRICS: Array<{ key: MetricKey; labelKey: MessageKey; color: string }> = [
  { key: 'prs_merged', labelKey: 'activity.metric.prsMerged', color: 'var(--osdi-violet)' },
  { key: 'pr_reviews', labelKey: 'activity.metric.reviews', color: 'var(--osdi-coral)' },
  { key: 'issues_opened', labelKey: 'activity.metric.issues', color: 'var(--osdi-signal)' },
  {
    key: 'community_posts',
    labelKey: 'activity.metric.communityPosts',
    color: 'var(--osdi-lilac)',
  },
];

const WIDTH = 920;
const HEIGHT = 373;
const MARGIN = { top: 18, right: 20, bottom: 36, left: 48 };

function niceCeil(value: number): number {
  if (value <= 1) return 1;
  const exponent = 10 ** Math.floor(Math.log10(value));
  const fraction = value / exponent;
  let nice: number;
  if (fraction <= 1) nice = 1;
  else if (fraction <= 2) nice = 2;
  else if (fraction <= 5) nice = 5;
  else nice = 10;
  return nice * exponent;
}

function smoothPath(points: Array<{ x: number; y: number }>): string {
  if (points.length === 0) return '';
  if (points.length === 1) return `M ${points[0].x} ${points[0].y}`;
  const minY = MARGIN.top;
  const maxY = MARGIN.top + (HEIGHT - MARGIN.top - MARGIN.bottom);
  const clampY = (value: number) => Math.min(maxY, Math.max(minY, value));
  let path = `M ${points[0].x} ${points[0].y}`;
  for (let i = 0; i < points.length - 1; i += 1) {
    const p0 = points[i - 1] ?? points[i];
    const p1 = points[i];
    const p2 = points[i + 1];
    const p3 = points[i + 2] ?? p2;
    const cp1x = p1.x + (p2.x - p0.x) / 6;
    const cp1y = clampY(p1.y + (p2.y - p0.y) / 6);
    const cp2x = p2.x - (p3.x - p1.x) / 6;
    const cp2y = clampY(p2.y - (p3.y - p1.y) / 6);
    path += ` C ${cp1x} ${cp1y}, ${cp2x} ${cp2y}, ${p2.x} ${p2.y}`;
  }
  return path;
}

export function ActivityChart({ series }: { series: PulseSeriesPoint[] }) {
  const { t, locale } = useLocale();
  const [active, setActive] = useState<Set<MetricKey>>(
    () => new Set<MetricKey>(['prs_merged', 'pr_reviews', 'issues_opened', 'community_posts']),
  );
  const [hoverIndex, setHoverIndex] = useState<number | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const gradientUid = useId().replace(/:/g, '');
  const areaGradientId = (key: MetricKey) => `area-${key}-${gradientUid}`;

  const toggleMetric = (key: MetricKey) => {
    setActive((prev) => {
      const next = new Set(prev);
      if (next.has(key)) {
        if (next.size > 1) next.delete(key);
      } else {
        next.add(key);
      }
      return next;
    });
  };

  const plotWidth = WIDTH - MARGIN.left - MARGIN.right;
  const plotHeight = HEIGHT - MARGIN.top - MARGIN.bottom;

  const activeMetrics = METRICS.filter((metric) => active.has(metric.key));

  const maxValue = useMemo(() => {
    if (series.length === 0) return 1;
    let max = 0;
    for (const point of series) {
      for (const metric of METRICS) {
        if (active.has(metric.key)) max = Math.max(max, Number(point[metric.key] ?? 0));
      }
    }
    return Math.max(1, max);
  }, [series, active]);

  const yMax = niceCeil(maxValue);

  const xFor = useCallback(
    (index: number): number => {
      if (series.length <= 1) return MARGIN.left + plotWidth / 2;
      return MARGIN.left + (index / (series.length - 1)) * plotWidth;
    },
    [series.length, plotWidth],
  );
  const yFor = useCallback(
    (value: number): number => MARGIN.top + plotHeight - (value / yMax) * plotHeight,
    [yMax, plotHeight],
  );

  const pathByMetric = useMemo(() => {
    const map = new Map<MetricKey, string>();
    for (const metric of METRICS) {
      const points = series.map((point, index) => ({
        x: xFor(index),
        y: yFor(Number(point[metric.key] ?? 0)),
      }));
      map.set(metric.key, smoothPath(points));
    }
    return map;
  }, [series, xFor, yFor]);

  const yTicks = [0, 0.25, 0.5, 0.75, 1].map((fraction) => fraction * yMax);

  const xTickIndices = useMemo(() => {
    const count = series.length;
    if (count === 0) return [];
    if (count <= 7) return series.map((_, index) => index);
    const indices = new Set<number>([0, count - 1]);
    const steps = 5;
    for (let i = 1; i < steps; i += 1) {
      indices.add(Math.round((i / steps) * (count - 1)));
    }
    return Array.from(indices).sort((a, b) => a - b);
  }, [series]);

  const hoveredPoint =
    hoverIndex !== null && series.length > 0
      ? series[Math.min(hoverIndex, series.length - 1)]
      : null;
  const hoveredIndexClamped =
    hoverIndex !== null && series.length > 0 ? Math.min(hoverIndex, series.length - 1) : null;

  const handleMouseMove = (event: React.MouseEvent<HTMLDivElement>) => {
    if (series.length === 0) return;
    const rect = containerRef.current?.getBoundingClientRect();
    if (!rect || rect.width === 0) return;
    const svgX = ((event.clientX - rect.left) / rect.width) * WIDTH;
    const ratio = (svgX - MARGIN.left) / plotWidth;
    const index = Math.max(0, Math.min(series.length - 1, Math.round(ratio * (series.length - 1))));
    setHoverIndex(index);
  };

  const formatTick = (value: number): string => {
    if (yMax <= 5) return Number.isInteger(value) ? String(value) : value.toFixed(1);
    return formatCompactNumber(value);
  };

  return (
    <Panel className="flex h-full flex-col">
      <PanelHeader
        title={t('activity.title')}
        subtitle={t('activity.subtitle')}
        icon={<Activity className="h-4 w-4" aria-hidden="true" />}
        actions={
          <div className="flex flex-wrap items-center gap-1.5">
            {METRICS.map((metric) => {
              const isActive = active.has(metric.key);
              return (
                <button
                  key={metric.key}
                  type="button"
                  aria-pressed={isActive}
                  onClick={() => toggleMetric(metric.key)}
                  className={cn(
                    'inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-medium transition',
                    isActive
                      ? 'border-line bg-surface-2 text-ink'
                      : 'border-line-soft bg-surface text-muted hover:text-ink',
                  )}
                >
                  <span
                    className="h-2 w-2 rounded-full"
                    style={{
                      backgroundColor: isActive ? metric.color : 'var(--osdi-line-soft)',
                    }}
                  />
                  {t(metric.labelKey)}
                </button>
              );
            })}
          </div>
        }
      />
      {series.length === 0 ? (
        <EmptyState title={t('activity.emptyTitle')} description={t('activity.emptyDesc')} />
      ) : (
        <div className="flex flex-1 flex-col p-4 sm:p-5">
          <section
            ref={containerRef}
            className="relative min-h-0 w-full flex-1"
            aria-label={t('activity.chartAria')}
            onMouseMove={handleMouseMove}
            onMouseLeave={() => setHoverIndex(null)}
          >
            {hoveredPoint && hoveredIndexClamped !== null ? (
              <div
                className="pointer-events-none absolute top-1 z-10 w-44 -translate-x-1/2 rounded-[4px] border-2 border-line bg-surface p-2.5 text-xs shadow-brutal"
                style={{
                  left: `${Math.min(84, Math.max(16, (xFor(hoveredIndexClamped) / WIDTH) * 100))}%`,
                }}
              >
                <div className="mb-1.5 font-semibold text-ink">
                  {formatDayLabel(hoveredPoint.day, locale)}
                </div>
                <div className="space-y-1">
                  {activeMetrics.map((metric) => (
                    <div key={metric.key} className="flex items-center justify-between gap-3">
                      <span className="flex items-center gap-1.5 text-muted">
                        <span
                          className="h-1.5 w-1.5 rounded-full"
                          style={{ backgroundColor: metric.color }}
                        />
                        {t(metric.labelKey)}
                      </span>
                      <span className="font-mono font-medium text-ink">
                        {formatNumber(hoveredPoint[metric.key])}
                      </span>
                    </div>
                  ))}
                </div>
                <div className="mt-1.5 border-t border-line-soft pt-1.5 text-[10px] text-muted">
                  {hoveredPoint.day}
                </div>
              </div>
            ) : null}

            <svg
              viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
              className="h-full w-full overflow-visible"
              role="img"
              aria-label={t('activity.chartAria')}
            >
              <title>{t('activity.chartTitle')}</title>
              <defs>
                {METRICS.map((metric) => (
                  <linearGradient
                    key={metric.key}
                    id={areaGradientId(metric.key)}
                    x1="0"
                    y1="0"
                    x2="0"
                    y2="1"
                  >
                    <stop offset="0%" stopColor={metric.color} stopOpacity="0.18" />
                    <stop offset="100%" stopColor={metric.color} stopOpacity="0" />
                  </linearGradient>
                ))}
              </defs>

              {yTicks.map((tick) => {
                const y = yFor(tick);
                return (
                  <g key={tick}>
                    <line
                      x1={MARGIN.left}
                      x2={WIDTH - MARGIN.right}
                      y1={y}
                      y2={y}
                      stroke="var(--osdi-line-soft)"
                      strokeDasharray="3 5"
                    />
                    <text
                      x={MARGIN.left - 9}
                      y={y + 3.5}
                      textAnchor="end"
                      className="fill-muted"
                      fontSize="11"
                    >
                      {formatTick(tick)}
                    </text>
                  </g>
                );
              })}

              {xTickIndices.map((index) => {
                const x = xFor(index);
                const anchor =
                  index === 0 ? 'start' : index === series.length - 1 ? 'end' : 'middle';
                return (
                  <text
                    key={index}
                    x={x}
                    y={HEIGHT - 10}
                    textAnchor={anchor}
                    className="fill-muted"
                    fontSize="11"
                  >
                    {formatDayLabel(series[index].day, locale)}
                  </text>
                );
              })}

              {activeMetrics.map((metric) => {
                const path = pathByMetric.get(metric.key) ?? '';
                const areaPath =
                  series.length > 1
                    ? `${path} L ${xFor(series.length - 1)} ${MARGIN.top + plotHeight} L ${xFor(0)} ${
                        MARGIN.top + plotHeight
                      } Z`
                    : '';
                return (
                  <g key={metric.key}>
                    {areaPath ? (
                      <path d={areaPath} fill={`url(#${areaGradientId(metric.key)})`} />
                    ) : null}
                    <path
                      d={path}
                      fill="none"
                      stroke={metric.color}
                      strokeWidth="2.25"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                    {series.length === 1 ? (
                      <circle
                        cx={xFor(0)}
                        cy={yFor(Number(series[0][metric.key] ?? 0))}
                        r="4"
                        fill={metric.color}
                      />
                    ) : null}
                  </g>
                );
              })}

              {hoveredIndexClamped !== null ? (
                <g>
                  <line
                    x1={xFor(hoveredIndexClamped)}
                    x2={xFor(hoveredIndexClamped)}
                    y1={MARGIN.top}
                    y2={MARGIN.top + plotHeight}
                    stroke="var(--osdi-line-soft)"
                    strokeDasharray="3 3"
                  />
                  {activeMetrics.map((metric) => (
                    <circle
                      key={metric.key}
                      cx={xFor(hoveredIndexClamped)}
                      cy={yFor(Number(series[hoveredIndexClamped][metric.key] ?? 0))}
                      r="4"
                      fill="var(--osdi-surface)"
                      stroke={metric.color}
                      strokeWidth="2.5"
                    />
                  ))}
                </g>
              ) : null}
            </svg>
          </section>
        </div>
      )}
    </Panel>
  );
}
