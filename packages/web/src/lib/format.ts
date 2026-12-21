export function cn(...classes: Array<string | false | null | undefined>): string {
  return classes.filter(Boolean).join(' ');
}

export function formatNumber(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  return new Intl.NumberFormat('en-US').format(value);
}

export function formatCompactNumber(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  return new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 }).format(
    value,
  );
}

export function shortSha(sha: string | null | undefined, length = 7): string {
  if (!sha) return 'unknown';
  return sha.length > length ? sha.slice(0, length) : sha;
}

export function formatDuration(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms)) return '—';
  if (ms < 1000) return `${Math.round(ms)} ms`;
  const seconds = ms / 1000;
  if (seconds < 60) return `${seconds.toFixed(seconds < 10 ? 1 : 0)}s`;
  const minutes = seconds / 60;
  if (minutes < 60) return `${minutes.toFixed(minutes < 10 ? 1 : 0)}m`;
  const hours = minutes / 60;
  if (hours < 24) return `${hours.toFixed(hours < 10 ? 1 : 0)}h`;
  const days = hours / 24;
  return `${days.toFixed(days < 10 ? 1 : 0)}d`;
}

export type DisplayLocale = 'en' | 'zh';

function intlLocale(locale: DisplayLocale): string {
  return locale === 'zh' ? 'zh-CN' : 'en-US';
}

export function formatRelativeTime(
  timestamp: number | null | undefined,
  locale: DisplayLocale = 'en',
  now = Date.now(),
): string {
  if (
    timestamp === null ||
    timestamp === undefined ||
    !Number.isFinite(timestamp) ||
    timestamp <= 0
  ) {
    return locale === 'zh' ? '从未' : 'never';
  }
  const diff = now - timestamp;
  const future = diff < 0;
  const abs = Math.abs(diff);
  const seconds = Math.round(abs / 1000);
  if (locale === 'zh') {
    let text: string;
    if (seconds < 45) return '刚刚';
    else if (seconds < 90) text = '1 分钟';
    else if (seconds < 3600) text = `${Math.round(seconds / 60)} 分钟`;
    else if (seconds < 5400) text = '1 小时';
    else if (seconds < 86_400) text = `${Math.round(seconds / 3600)} 小时`;
    else if (seconds < 129_600) text = '1 天';
    else if (seconds < 2_592_000) text = `${Math.round(seconds / 86_400)} 天`;
    else if (seconds < 3_888_000) text = '1 个月';
    else if (seconds < 31_536_000) text = `${Math.round(seconds / 2_592_000)} 个月`;
    else if (seconds < 63_072_000) text = '1 年';
    else text = `${Math.round(seconds / 31_536_000)} 年`;
    return future ? `${text}后` : `${text}前`;
  }
  let text: string;
  if (seconds < 45) text = 'just now';
  else if (seconds < 90) text = '1 minute';
  else if (seconds < 3600) text = `${Math.round(seconds / 60)} minutes`;
  else if (seconds < 5400) text = '1 hour';
  else if (seconds < 86_400) text = `${Math.round(seconds / 3600)} hours`;
  else if (seconds < 129_600) text = '1 day';
  else if (seconds < 2_592_000) text = `${Math.round(seconds / 86_400)} days`;
  else if (seconds < 3_888_000) text = '1 month';
  else if (seconds < 31_536_000) text = `${Math.round(seconds / 2_592_000)} months`;
  else if (seconds < 63_072_000) text = '1 year';
  else text = `${Math.round(seconds / 31_536_000)} years`;
  if (future && text !== 'just now') return `in ${text}`;
  if (text === 'just now') return text;
  return `${text} ago`;
}

export function formatDateTime(
  timestamp: number | null | undefined,
  locale: DisplayLocale = 'en',
): string {
  if (
    timestamp === null ||
    timestamp === undefined ||
    !Number.isFinite(timestamp) ||
    timestamp <= 0
  ) {
    return '—';
  }
  return new Intl.DateTimeFormat(intlLocale(locale), {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'UTC',
    timeZoneName: 'short',
  }).format(new Date(timestamp));
}

export function formatDate(
  timestamp: number | null | undefined,
  locale: DisplayLocale = 'en',
): string {
  if (
    timestamp === null ||
    timestamp === undefined ||
    !Number.isFinite(timestamp) ||
    timestamp <= 0
  ) {
    return '—';
  }
  return new Intl.DateTimeFormat(intlLocale(locale), {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  }).format(new Date(timestamp));
}

export function formatDayLabel(day: string, locale: DisplayLocale = 'en'): string {
  const [year, month, date] = day.split('-').map(Number);
  if (!year || !month || !date) return day;
  return new Intl.DateTimeFormat(intlLocale(locale), {
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  }).format(new Date(Date.UTC(year, month - 1, date)));
}

export function formatDayLong(day: string, locale: DisplayLocale = 'en'): string {
  const [year, month, date] = day.split('-').map(Number);
  if (!year || !month || !date) return day;
  return new Intl.DateTimeFormat(intlLocale(locale), {
    weekday: 'short',
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  }).format(new Date(Date.UTC(year, month - 1, date)));
}

export function initials(value: string | null | undefined): string {
  if (!value) return '??';
  const clean = value.replace(/[@_\-\s]+/g, ' ').trim();
  if (!clean) return '??';
  const parts = clean.split(/\s+/);
  if (parts.length >= 2) return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
  return clean.slice(0, 2).toUpperCase();
}

export function safeIsoTimestamp(timestamp: number | null | undefined): string | undefined {
  if (
    timestamp === null ||
    timestamp === undefined ||
    !Number.isFinite(timestamp) ||
    timestamp <= 0
  ) {
    return undefined;
  }
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return undefined;
  return date.toISOString();
}

export function safeColorHex(color: string | null | undefined, fallback = '#64748b'): string {
  if (!color) return fallback;
  const clean = color.replace(/^#/, '');
  return /^[0-9a-fA-F]{6}$/.test(clean) ? `#${clean}` : fallback;
}

export function truncate(value: string, max: number): string {
  if (value.length <= max) return value;
  return `${value.slice(0, max - 1)}…`;
}

export function formatPercent(ratio: number | null | undefined, digits = 0): string {
  if (ratio === null || ratio === undefined || !Number.isFinite(ratio)) return '—';
  return `${(ratio * 100).toFixed(digits)}%`;
}
