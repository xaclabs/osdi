import { CalendarDays } from 'lucide-react';
import { Fragment, useMemo, useState } from 'react';
import { useLocale } from '../i18n/LocaleContext';
import { formatDayLong, formatNumber } from '../lib/format';
import type { PulseSeriesPoint } from '../lib/types';
import { EmptyState, Panel, PanelHeader } from './States';

interface DayTotals {
  day: string;
  prs_opened: number;
  prs_merged: number;
  pr_reviews: number;
  issues_opened: number;
  issues_closed: number;
  discussions: number;
  community_posts: number;
  total: number;
}

interface HeatCell {
  day: string;
  inWindow: boolean;
  totals: DayTotals | null;
  level: number;
}

const DAY_MS = 86_400_000;
const WEEKDAY_KEYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'] as const;
const MONTHS_EN = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
];
const MONTHS_ZH = [
  '1月',
  '2月',
  '3月',
  '4月',
  '5月',
  '6月',
  '7月',
  '8月',
  '9月',
  '10月',
  '11月',
  '12月',
];

function dayToUtc(day: string): Date {
  const [year, month, date] = day.split('-').map(Number);
  return new Date(Date.UTC(year, (month ?? 1) - 1, date ?? 1));
}

function dateToDay(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function addDays(day: string, delta: number): string {
  return dateToDay(new Date(dayToUtc(day).getTime() + delta * DAY_MS));
}

/** Single source of truth for both the heatmap cells and the legend swatches. */
const LEVEL_STYLES = [
  { backgroundColor: 'var(--osdi-surface-2)', borderColor: 'var(--osdi-cell-border)' },
  {
    backgroundColor: 'color-mix(in srgb, var(--osdi-signal) 22%, var(--osdi-surface))',
    borderColor: 'color-mix(in srgb, var(--osdi-signal) 40%, var(--osdi-cell-border))',
  },
  {
    backgroundColor: 'color-mix(in srgb, var(--osdi-signal) 45%, var(--osdi-surface))',
    borderColor: 'color-mix(in srgb, var(--osdi-signal) 60%, var(--osdi-cell-border))',
  },
  {
    backgroundColor: 'color-mix(in srgb, var(--osdi-signal) 72%, var(--osdi-surface))',
    borderColor: 'var(--osdi-signal)',
  },
  { backgroundColor: 'var(--osdi-signal)', borderColor: 'var(--osdi-signal)' },
];

export function ContributionHeatmap({ series }: { series: PulseSeriesPoint[] }) {
  const { t, locale } = useLocale();
  const [hovered, setHovered] = useState<HeatCell | null>(null);

  const model = useMemo(() => {
    const byDay = new Map<string, DayTotals>();
    for (const point of series) {
      if (!point.day) continue;
      const existing = byDay.get(point.day);
      const base: DayTotals = existing ?? {
        day: point.day,
        prs_opened: 0,
        prs_merged: 0,
        pr_reviews: 0,
        issues_opened: 0,
        issues_closed: 0,
        discussions: 0,
        community_posts: 0,
        total: 0,
      };
      base.prs_opened += Number(point.prs_opened ?? 0);
      base.prs_merged += Number(point.prs_merged ?? 0);
      base.pr_reviews += Number(point.pr_reviews ?? 0);
      base.issues_opened += Number(point.issues_opened ?? 0);
      base.issues_closed += Number(point.issues_closed ?? 0);
      base.discussions += Number(point.discussions ?? 0);
      base.community_posts += Number(point.community_posts ?? 0);
      base.total =
        base.prs_opened +
        base.prs_merged +
        base.pr_reviews +
        base.issues_opened +
        base.issues_closed +
        base.discussions +
        base.community_posts;
      byDay.set(point.day, base);
    }

    const sortedDays = Array.from(byDay.keys()).sort();
    const latestDay = sortedDays[sortedDays.length - 1];
    const today = dateToDay(new Date());
    const endDay = latestDay ?? today;
    const startDay = addDays(endDay, -89);

    const startDate = dayToUtc(startDay);
    const endDate = dayToUtc(endDay);
    const gridStart = addDays(startDay, -startDate.getUTCDay());
    const gridEnd = addDays(endDay, 6 - endDate.getUTCDay());

    const maxTotal = Math.max(
      1,
      ...Array.from(byDay.values())
        .filter((value) => value.day >= startDay && value.day <= endDay)
        .map((value) => value.total),
    );

    const cells: HeatCell[] = [];
    for (let day = gridStart; day <= gridEnd; day = addDays(day, 1)) {
      const inWindow = day >= startDay && day <= endDay;
      const totals = inWindow ? (byDay.get(day) ?? null) : null;
      const total = totals?.total ?? 0;
      const level = total <= 0 ? 0 : Math.min(4, Math.max(1, Math.ceil((total / maxTotal) * 4)));
      cells.push({ day, inWindow, totals, level });
    }

    const weeks: HeatCell[][] = [];
    for (let i = 0; i < cells.length; i += 7) weeks.push(cells.slice(i, i + 7));

    const monthLabels = locale === 'zh' ? MONTHS_ZH : MONTHS_EN;
    let lastMonth = -1;
    const weekLabels = weeks.map((week) => {
      const first = week.find((cell) => cell.inWindow) ?? week[0];
      const month = dayToUtc(first.day).getUTCMonth();
      if (month !== lastMonth) {
        lastMonth = month;
        return monthLabels[month];
      }
      return '';
    });

    const inWindowTotals = cells
      .filter((cell) => cell.inWindow && cell.totals)
      .map((cell) => cell.totals as DayTotals);
    const totalContributions = inWindowTotals.reduce((sum, item) => sum + item.total, 0);
    const activeDays = inWindowTotals.filter((item) => item.total > 0).length;
    const peak = inWindowTotals.reduce<DayTotals | null>(
      (best, item) => (item.total > (best?.total ?? 0) ? item : best),
      null,
    );

    return { weeks, weekLabels, startDay, endDay, totalContributions, activeDays, peak };
  }, [series, locale]);

  const activeCell = hovered?.totals ?? null;
  const dayLabels = [
    t('heatmap.sun'),
    '',
    t('heatmap.tue'),
    '',
    t('heatmap.thu'),
    '',
    t('heatmap.sat'),
  ];

  return (
    <Panel className="flex h-full flex-col">
      <PanelHeader
        title={t('heatmap.title')}
        subtitle={t('heatmap.subtitle', { start: model.startDay, end: model.endDay })}
        icon={<CalendarDays className="h-4 w-4" aria-hidden="true" />}
        actions={
          <div className="flex items-center gap-1.5 text-[10px] text-muted">
            <span>{t('heatmap.less')}</span>
            {LEVEL_STYLES.map((style) => (
              <span
                key={style.backgroundColor}
                className="h-2.5 w-2.5 rounded-[3px] border"
                style={style}
              />
            ))}
            <span>{t('heatmap.more')}</span>
          </div>
        }
      />
      {series.length === 0 ? (
        <div className="flex flex-1 items-center justify-center">
          <EmptyState title={t('heatmap.emptyTitle')} description={t('heatmap.emptyDesc')} />
        </div>
      ) : (
        <div className="flex flex-1 flex-col justify-between gap-3 p-4 sm:gap-4 sm:p-5">
          <section
            className="overflow-x-auto pb-1"
            aria-label={t('heatmap.title')}
            onMouseLeave={() => setHovered(null)}
          >
            <div
              data-testid="heatmap-grid"
              className="grid w-full gap-[3px]"
              style={{
                gridTemplateColumns: `28px repeat(${model.weeks.length}, minmax(0, 1fr))`,
              }}
            >
              <div aria-hidden="true" />
              {model.weekLabels.map((label, index) => (
                <div
                  key={model.weeks[index]?.[0]?.day ?? label}
                  className="min-w-0 whitespace-nowrap text-[9px] leading-none text-muted"
                >
                  {label}
                </div>
              ))}
              {WEEKDAY_KEYS.map((weekday, dayIndex) => (
                <Fragment key={weekday}>
                  <div className="flex items-center pr-1 text-[9px] leading-none text-muted">
                    {dayLabels[dayIndex] ? <span>{dayLabels[dayIndex]}</span> : null}
                  </div>
                  {model.weeks.map((week) => {
                    const cell = week[dayIndex];
                    if (!cell) {
                      return <span key={`${week[0]?.day ?? weekday}-missing`} aria-hidden="true" />;
                    }
                    if (!cell.inWindow) {
                      return (
                        <span
                          key={cell.day}
                          aria-hidden="true"
                          className="aspect-square w-full min-w-[14px] max-w-[28px] justify-self-center"
                        />
                      );
                    }
                    const total = cell.totals?.total ?? 0;
                    return (
                      <button
                        key={cell.day}
                        type="button"
                        aria-label={
                          total === 1
                            ? t('heatmap.dayAriaOne', { day: cell.day, count: total })
                            : t('heatmap.dayAriaMany', { day: cell.day, count: total })
                        }
                        onMouseEnter={() => setHovered(cell)}
                        onFocus={() => setHovered(cell)}
                        onBlur={() => setHovered(null)}
                        className="aspect-square w-full min-w-[14px] max-w-[28px] justify-self-center rounded-[3px] border border-line-soft outline-none transition hover:ring-2 hover:ring-violet focus-visible:ring-2 focus-visible:ring-violet"
                        style={LEVEL_STYLES[cell.level]}
                      />
                    );
                  })}
                </Fragment>
              ))}
            </div>
          </section>

          <div
            className="rounded-[4px] border border-line-soft bg-surface-2 px-3.5 py-3 text-xs"
            data-testid="heatmap-detail"
          >
            {activeCell ? (
              <div>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-semibold text-ink">
                    {formatDayLong(activeCell.day, locale)}
                  </span>
                  <span className="font-mono text-[11px] text-signal-ink">
                    {t('heatmap.activities', { count: activeCell.total })}
                  </span>
                </div>
                <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-muted">
                  <span>{t('heatmap.mergedPrs', { count: activeCell.prs_merged })}</span>
                  <span>{t('heatmap.reviews', { count: activeCell.pr_reviews })}</span>
                  <span>{t('heatmap.issuesOpened', { count: activeCell.issues_opened })}</span>
                  <span>{t('heatmap.issuesClosed', { count: activeCell.issues_closed })}</span>
                  <span>{t('heatmap.posts', { count: activeCell.community_posts })}</span>
                  <span>{t('heatmap.discussions', { count: activeCell.discussions })}</span>
                  <span>{t('heatmap.prsOpened', { count: activeCell.prs_opened })}</span>
                </div>
              </div>
            ) : (
              <div>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-semibold text-ink">
                    {t('heatmap.totalContributions', {
                      count: formatNumber(model.totalContributions),
                    })}
                  </span>
                  <span className="text-[11px] text-muted">{t('heatmap.hoverHint')}</span>
                </div>
                <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-muted">
                  <span>{t('heatmap.activeDays', { count: model.activeDays })}</span>
                  {model.peak && model.peak.total > 0 ? (
                    <span>
                      {t('heatmap.peak', { day: model.peak.day, count: model.peak.total })}
                    </span>
                  ) : (
                    <span>{t('heatmap.noActivity')}</span>
                  )}
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </Panel>
  );
}
