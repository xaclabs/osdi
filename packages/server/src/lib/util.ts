export function toMs(
  value: string | number | null | undefined,
  fallback: number = Date.now(),
): number {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.length > 0) {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return fallback;
}

export function toMsOrNull(value: string | number | null | undefined): number | null {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string') {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

export function lowerOrNull(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim().toLowerCase();
  return trimmed.length > 0 ? trimmed : null;
}

export function parseJson<T>(value: string | null | undefined, fallback: T): T {
  if (!value) return fallback;
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}

export function dayUtc(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

export function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (character) => `\\${character}`);
}

export function isBotUser(
  user: { type?: string; login?: string; bot?: boolean } | null | undefined,
): boolean {
  if (!user) return false;
  if (user.type === 'Bot' || user.bot === true) return true;
  const login = (user.login ?? '').toLowerCase();
  return login.endsWith('[bot]');
}

export function isBotLogin(login: string | null | undefined): boolean {
  if (!login) return false;
  return login.toLowerCase().endsWith('[bot]');
}

export function sanitizeLabels(labels: unknown): string[] {
  if (!Array.isArray(labels)) return [];
  const out: string[] = [];
  for (const label of labels) {
    if (typeof label === 'string') out.push(label);
    else if (
      label &&
      typeof label === 'object' &&
      typeof (label as { name?: unknown }).name === 'string'
    ) {
      out.push((label as { name: string }).name);
    }
  }
  return Array.from(new Set(out));
}

export function parseSince(
  value: string | null | undefined,
  now: number = Date.now(),
): number | null {
  if (!value) return null;
  const trimmed = value.trim();
  if (/^\d+$/.test(trimmed)) return Number(trimmed);
  const relative = /^(\d+)([mhdw])$/i.exec(trimmed);
  if (relative) {
    const amount = Number(relative[1]);
    const unit = relative[2].toLowerCase();
    const factor =
      unit === 'm' ? 60_000 : unit === 'h' ? 3_600_000 : unit === 'd' ? 86_400_000 : 604_800_000;
    return now - amount * factor;
  }
  const parsed = Date.parse(trimmed);
  return Number.isFinite(parsed) ? parsed : null;
}

export function clampInt(
  value: string | number | null | undefined,
  fallback: number,
  min: number,
  max: number,
): number {
  const parsed = typeof value === 'number' ? value : Number.parseInt(String(value ?? ''), 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(min, Math.min(max, Math.trunc(parsed)));
}

export function sanitizeSearchQuery(value: string): string {
  return value
    .replace(/[\p{Cc}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function formatValidationIssues(
  issues: ReadonlyArray<{ path: ReadonlyArray<PropertyKey>; message: string }>,
): Array<{ path: string; message: string }> {
  return issues.map((issue) => ({
    path: issue.path.map((part) => String(part)).join('.'),
    message: issue.message,
  }));
}

export function validationErrorBody(
  issues: ReadonlyArray<{ path: ReadonlyArray<PropertyKey>; message: string }>,
): { ok: false; error: 'validation_error'; issues: Array<{ path: string; message: string }> } {
  return { ok: false, error: 'validation_error', issues: formatValidationIssues(issues) };
}
