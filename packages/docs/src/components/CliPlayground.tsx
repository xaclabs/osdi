import { useEffect, useMemo, useState } from 'react';
import { getContent, type Lang } from '../i18n/content';
import type { CliApiMapping, CliArgSpec, CliCommandSpec, CliFlagSpec } from '../lib/cli-spec';

interface Props {
  lang: Lang;
  command: CliCommandSpec;
}

type Target = 'open' | 'local' | 'custom' | 'demo';

interface LiveResult {
  kind: 'json' | 'text' | 'demo';
  data?: unknown;
  text?: string;
  status?: number;
  statusText?: string;
  durationMs?: number;
}

const OPEN_BASE = 'https://contrib.xaclabs.dev';
const LOCAL_BASE = 'http://localhost:8787';

const API_QUERY_PARAMS = new Set([
  'q',
  'org',
  'uri',
  'repo',
  'kind',
  'source',
  'state',
  'label',
  'author',
  'since',
  'limit',
  'offset',
  'days',
  'type',
  'unanswered',
  'include_bots',
]);

const FLAG_TO_API_PARAM: Record<string, string> = {
  'include-bots': 'include_bots',
  include_bots: 'include_bots',
  query: 'q',
};

function normalizeBase(value: string): string {
  return value.trim().replace(/\/+$/, '');
}

function commandBinary(command: Pick<CliCommandSpec, 'slug' | 'name' | 'path'>): string {
  const candidate = (command.path || command.name || command.slug).trim();
  if (/^osdi(\s|$)/.test(candidate)) return candidate;
  return `osdi ${candidate}`;
}

function quoteCli(value: string): string {
  if (value === '') return '""';
  if (/^[A-Za-z0-9_./:@%+=,-]+$/.test(value)) return value;
  return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

function looksLikeJson(raw: string): boolean {
  const trimmed = raw.trim();
  return trimmed.startsWith('{') || trimmed.startsWith('[');
}

function normalizeFlags(flags: CliFlagSpec[] | undefined): CliFlagSpec[] {
  const seen = new Set<string>();
  const result: CliFlagSpec[] = [];
  for (const flag of flags ?? []) {
    const name = String(flag.name ?? '')
      .replace(/^-+/, '')
      .trim();
    if (!name || seen.has(name)) continue;
    seen.add(name);
    result.push({
      name,
      shorthand: flag.shorthand ? String(flag.shorthand).replace(/^-+/, '') : undefined,
      type: String(flag.type ?? 'string'),
      default: flag.default === undefined ? undefined : String(flag.default),
      description: String(flag.description ?? ''),
      inherited: Boolean(flag.inherited),
    });
  }
  return result;
}

function isBoolFlag(flag: CliFlagSpec): boolean {
  const type = flag.type.toLowerCase();
  if (type.includes('bool')) return true;
  return flag.default === 'true' || flag.default === 'false';
}

function stringifyCell(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value.replace(/\s+/g, ' ').trim();
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function findRows(data: unknown): unknown[] | null {
  if (Array.isArray(data)) return data;
  if (data && typeof data === 'object') {
    const record = data as Record<string, unknown>;
    for (const key of [
      'items',
      'results',
      'threads',
      'contributors',
      'rows',
      'data',
      'events',
      'orgs',
      'buckets',
      'posts',
      'members',
      'labels',
    ]) {
      if (Array.isArray(record[key])) return record[key] as unknown[];
    }
  }
  return null;
}

function collectColumns(records: Array<Record<string, unknown>>, limit = 7): string[] {
  const columns: string[] = [];
  for (const record of records.slice(0, 25)) {
    for (const key of Object.keys(record)) {
      if (!columns.includes(key)) columns.push(key);
      if (columns.length >= limit) return columns;
    }
  }
  return columns;
}

function toRecordRows(rows: unknown[]): Array<Record<string, unknown>> {
  return rows.map((row) =>
    row && typeof row === 'object' && !Array.isArray(row)
      ? (row as Record<string, unknown>)
      : { value: row },
  );
}

function formatTable(data: unknown): string {
  const rows = findRows(data);
  if (rows) {
    if (rows.length === 0) return '(no rows)';
    const records = toRecordRows(rows);
    const columns = collectColumns(records);
    if (columns.length === 0) return records.map((row) => stringifyCell(row.value)).join('\n');
    const cells = records.map((record) => columns.map((column) => stringifyCell(record[column])));
    const widths = columns.map((column, index) => {
      const maxCell = cells.reduce((max, row) => Math.max(max, row[index].length), 0);
      return Math.min(Math.max(column.length, maxCell, 3), 32);
    });
    const pad = (value: string, width: number) => value.slice(0, width).padEnd(width);
    const lines = [
      columns
        .map((column, index) => pad(column, widths[index]))
        .join('  ')
        .trimEnd(),
      widths.map((width) => '-'.repeat(width)).join('  '),
      ...cells.slice(0, 30).map((row) =>
        row
          .map((cell, index) => pad(cell, widths[index]))
          .join('  ')
          .trimEnd(),
      ),
    ];
    if (rows.length > 30) lines.push(`… ${rows.length - 30} more`);
    return lines.join('\n');
  }
  if (data && typeof data === 'object' && !Array.isArray(data)) {
    const entries = Object.entries(data as Record<string, unknown>).map(([key, value]) => [
      key,
      stringifyCell(value),
    ]);
    const keyWidth = Math.min(Math.max(...entries.map(([key]) => key.length), 5), 28);
    const lines = [
      `${'field'.padEnd(keyWidth)}  value`,
      `${'-'.repeat(keyWidth)}  -----`,
      ...entries.map(([key, value]) => `${key.slice(0, keyWidth).padEnd(keyWidth)}  ${value}`),
    ];
    return lines.join('\n');
  }
  return stringifyCell(data);
}

function markdownEscape(value: string): string {
  return value.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
}

function markdownTable(records: Array<Record<string, unknown>>, columns: string[]): string[] {
  const lines = [`| ${columns.join(' | ')} |`, `| ${columns.map(() => '---').join(' | ')} |`];
  for (const record of records.slice(0, 50)) {
    lines.push(
      `| ${columns.map((column) => markdownEscape(stringifyCell(record[column]))).join(' | ')} |`,
    );
  }
  if (records.length > 50) lines.push('', `_${records.length - 50} more rows omitted._`);
  return lines;
}

function formatMarkdown(data: unknown): string {
  const rows = findRows(data);
  if (rows) {
    if (rows.length === 0) return '_(no rows)_';
    const records = toRecordRows(rows);
    const columns = collectColumns(records);
    return markdownTable(records, columns.length ? columns : ['value']).join('\n');
  }
  if (data && typeof data === 'object' && !Array.isArray(data)) {
    const lines: string[] = [];
    for (const [key, value] of Object.entries(data as Record<string, unknown>)) {
      if (Array.isArray(value)) {
        if (value.length === 0) {
          lines.push(`- **${key}**: _empty_`);
          continue;
        }
        if (value.every((entry) => entry && typeof entry === 'object' && !Array.isArray(entry))) {
          const records = toRecordRows(value);
          const columns = collectColumns(records);
          lines.push(
            `## ${key}`,
            '',
            ...markdownTable(records, columns.length ? columns : ['value']),
          );
        } else {
          lines.push(`## ${key}`, '', ...value.map((entry) => `- ${stringifyCell(entry)}`));
        }
      } else if (value && typeof value === 'object') {
        lines.push(`## ${key}`, '');
        for (const [nestedKey, nestedValue] of Object.entries(value as Record<string, unknown>)) {
          lines.push(`- **${nestedKey}**: ${stringifyCell(nestedValue)}`);
        }
        lines.push('');
      } else {
        lines.push(`- **${key}**: ${stringifyCell(value)}`);
      }
    }
    return lines.join('\n').trim();
  }
  return stringifyCell(data);
}

function formatJsonl(data: unknown): string {
  if (Array.isArray(data)) return data.map((item) => JSON.stringify(item)).join('\n');
  const rows = findRows(data);
  if (rows) return rows.map((item) => JSON.stringify(item)).join('\n');
  return JSON.stringify(data);
}

function formatLiveData(data: unknown, format: string): string {
  const normalized = format.trim().toLowerCase();
  if (normalized === 'json') return JSON.stringify(data, null, 2);
  if (normalized === 'jsonl') return formatJsonl(data);
  if (normalized === 'md') return formatMarkdown(data);
  return formatTable(data);
}

function truncateToBudget(text: string, maxChars: number): { text: string; truncated: boolean } {
  if (maxChars <= 0 || text.length <= maxChars) return { text, truncated: false };
  if (maxChars === 1) return { text: '…', truncated: true };
  return { text: `${text.slice(0, maxChars - 1)}…`, truncated: true };
}

function lookupArgValue(args: CliArgSpec[], argValues: string[], name: string): string {
  const index = args.findIndex((arg) => arg.name === name);
  if (index === -1) return '';
  return argValues[index]?.trim() ?? '';
}

function lookupFlagValue(
  flags: CliFlagSpec[],
  flagValues: Record<string, string>,
  name: string,
): string {
  const flag = flags.find((entry) => entry.name === name);
  if (!flag) return '';
  const raw = flagValues[name] ?? '';
  if (isBoolFlag(flag)) return raw === 'true' ? 'true' : '';
  return raw.trim();
}

function buildMappedPath(
  command: CliCommandSpec,
  args: CliArgSpec[],
  argValues: string[],
  flags: CliFlagSpec[],
  flagValues: Record<string, string>,
): string | null {
  const api: CliApiMapping | undefined = command.api;
  if (!api) return null;
  let apiPath = api.path;
  for (const match of apiPath.matchAll(/\{([^}]+)\}/g)) {
    const placeholder = match[1];
    let value = '';
    if (api.pathArg) {
      value =
        lookupArgValue(args, argValues, api.pathArg) ||
        lookupFlagValue(flags, flagValues, api.pathArg);
    }
    if (!value) {
      value =
        lookupArgValue(args, argValues, placeholder) ||
        lookupFlagValue(flags, flagValues, placeholder);
    }
    if (!value && argValues.length > 0) value = argValues[0]?.trim() ?? '';
    apiPath = apiPath.replace(`{${placeholder}}`, encodeURIComponent(value || placeholder));
  }

  const search = new URLSearchParams();
  if (api.queryArg) {
    let value = lookupArgValue(args, argValues, api.queryArg);
    if (!value && argValues.length > 0) value = argValues[0]?.trim() ?? '';
    if (!value) value = lookupFlagValue(flags, flagValues, api.queryArg);
    if (value) search.set(api.queryArg, value);
  }

  for (const flag of flags) {
    if (flag.name === 'format' || flag.name === 'max-chars' || flag.name === 'endpoint') continue;
    const apiParam = FLAG_TO_API_PARAM[flag.name] ?? flag.name;
    if (!API_QUERY_PARAMS.has(apiParam)) continue;
    if (apiParam === api.queryArg) continue;
    const raw = flagValues[flag.name] ?? '';
    if (isBoolFlag(flag)) {
      if (raw === 'true') search.set(apiParam, 'true');
      continue;
    }
    const value = raw.trim();
    if (value) search.set(apiParam, value);
  }

  for (const [key, value] of Object.entries(api.fixedParams ?? {})) {
    if (!search.has(key)) search.set(key, value);
  }

  const query = search.toString();
  return `${apiPath}${query ? `?${query}` : ''}`;
}

function buildCommandLine(
  command: CliCommandSpec,
  args: CliArgSpec[],
  argValues: string[],
  flags: CliFlagSpec[],
  flagValues: Record<string, string>,
  isLiveApi: boolean,
  target: Target,
  baseUrl: string,
): string {
  const parts: string[] = [commandBinary(command)];
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    const value = argValues[index]?.trim() ?? '';
    if (value) parts.push(quoteCli(value));
    else if (arg.required) parts.push(`<${arg.name}>`);
  }

  const appendFlag = (flag: CliFlagSpec) => {
    const raw = flagValues[flag.name] ?? '';
    if (isBoolFlag(flag)) {
      if (raw === 'true') parts.push(`--${flag.name}`);
      return;
    }
    const value = raw.trim();
    if (value) parts.push(`--${flag.name} ${quoteCli(value)}`);
  };

  for (const flag of flags) {
    if (flag.name === 'format' || flag.name === 'max-chars') continue;
    if (isLiveApi && flag.name === 'endpoint') continue;
    appendFlag(flag);
  }

  const format = (flagValues.format ?? '').trim();
  if (format) parts.push(`--format ${quoteCli(format)}`);
  const maxChars = (flagValues['max-chars'] ?? '').trim();
  if (maxChars) parts.push(`--max-chars ${quoteCli(maxChars)}`);

  if (isLiveApi && target !== 'demo') {
    const activeBase = normalizeBase(baseUrl);
    if (activeBase && activeBase !== OPEN_BASE) parts.push(`--endpoint ${quoteCli(activeBase)}`);
  }
  return parts.join(' ');
}

function buildSandboxOutput(
  command: CliCommandSpec,
  args: CliArgSpec[],
  argValues: string[],
  flagValues: Record<string, string>,
): string {
  let output = command.sampleOutput ?? '';
  for (let index = 0; index < args.length; index += 1) {
    const sample = command.sampleArgs?.[index];
    const current = argValues[index]?.trim() ?? '';
    if (sample && current && sample !== current) {
      output = output.split(sample).join(current);
    }
  }
  for (const [name, sampleValue] of Object.entries(command.sampleFlags ?? {})) {
    if (typeof sampleValue !== 'string' || !sampleValue) continue;
    const current = flagValues[name];
    if (current && current !== sampleValue) output = output.split(sampleValue).join(current);
  }
  const format = (flagValues.format ?? '').trim().toLowerCase();
  if (format === 'json') {
    try {
      output = JSON.stringify(JSON.parse(output), null, 2);
    } catch {
      /* keep prose output when the sample is not JSON */
    }
  } else if (format === 'jsonl') {
    try {
      const parsed = JSON.parse(output);
      if (Array.isArray(parsed)) output = parsed.map((item) => JSON.stringify(item)).join('\n');
    } catch {
      /* keep prose output when the sample is not JSON */
    }
  }
  if (flagValues['detailed-exitcode'] === 'true' && !/exit code/i.test(output)) {
    output = `${output}\nExit code: 2 (changes detected)`;
  }
  return output;
}

export default function CliPlayground({ lang, command }: Props) {
  const t = getContent(lang).reference.cliPlayground;
  const isLiveApi = command.mode === 'live-api' && Boolean(command.api);
  const flags = useMemo(() => normalizeFlags(command.flags), [command.flags]);
  const args = useMemo<CliArgSpec[]>(() => {
    if (command.args && command.args.length > 0) return command.args;
    if (command.sampleArgs && command.sampleArgs.length > 0) {
      return command.sampleArgs.map((_, index) => ({
        name: `arg${index + 1}`,
        required: false,
        placeholder: '',
      }));
    }
    return [];
  }, [command.args, command.sampleArgs]);

  const hasFormatFlag = flags.some((flag) => flag.name === 'format');
  const hasMaxCharsFlag = flags.some((flag) => flag.name === 'max-chars');
  const showFormat = isLiveApi || hasFormatFlag;
  const showMaxChars = isLiveApi || hasMaxCharsFlag;

  const genericFlags = useMemo(
    () =>
      flags.filter((flag) => {
        if (flag.name === 'format' || flag.name === 'max-chars') return false;
        if (isLiveApi && (flag.name === 'endpoint' || flag.name === 'token')) return false;
        return true;
      }),
    [flags, isLiveApi],
  );

  const [argValues, setArgValues] = useState<string[]>(() =>
    args.map((_, index) => command.sampleArgs?.[index] ?? ''),
  );
  const [flagValues, setFlagValues] = useState<Record<string, string>>(() => {
    const initial: Record<string, string> = {};
    for (const flag of flags) {
      const sample = command.sampleFlags?.[flag.name];
      if (isBoolFlag(flag)) {
        initial[flag.name] = sample === true || sample === 'true' ? 'true' : 'false';
      } else if (typeof sample === 'string') {
        initial[flag.name] = sample;
      } else if (sample === true) {
        initial[flag.name] = 'true';
      } else {
        initial[flag.name] = '';
      }
    }
    if (showFormat && initial.format === undefined) {
      const sample = command.sampleFlags?.format;
      initial.format = typeof sample === 'string' ? sample : '';
    }
    if (showMaxChars && initial['max-chars'] === undefined) {
      const sample = command.sampleFlags?.['max-chars'];
      initial['max-chars'] = typeof sample === 'string' ? sample : '';
    }
    return initial;
  });

  const [target, setTarget] = useState<Target>('open');
  const [baseUrl, setBaseUrl] = useState(OPEN_BASE);
  const [baseFromQuery, setBaseFromQuery] = useState(false);
  const [liveResult, setLiveResult] = useState<LiveResult | null>(null);
  const [simulatedOutput, setSimulatedOutput] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [noticeTone, setNoticeTone] = useState<'warn' | 'error'>('warn');
  const [copied, setCopied] = useState<string | null>(null);

  useEffect(() => {
    if (!isLiveApi) return;
    try {
      const incoming = new URLSearchParams(window.location.search).get('base');
      if (!incoming) return;
      const cleaned = normalizeBase(incoming);
      if (!/^https?:\/\//i.test(cleaned)) return;
      setBaseUrl(cleaned);
      setTarget(cleaned === OPEN_BASE ? 'open' : cleaned === LOCAL_BASE ? 'local' : 'custom');
      setBaseFromQuery(true);
    } catch {
      /* ignore malformed URLs */
    }
  }, [isLiveApi]);

  const activeBase = normalizeBase(baseUrl) || OPEN_BASE;
  const mappedPath = useMemo(
    () => (isLiveApi ? buildMappedPath(command, args, argValues, flags, flagValues) : null),
    [argValues, args, command, flagValues, flags, isLiveApi],
  );
  const mappedUrl = mappedPath ? `${activeBase}${mappedPath}` : null;

  const commandLine = useMemo(
    () => buildCommandLine(command, args, argValues, flags, flagValues, isLiveApi, target, baseUrl),
    [argValues, args, baseUrl, command, flagValues, flags, isLiveApi, target],
  );

  const formatValue = (flagValues.format ?? '').trim();
  const maxCharsRaw = (flagValues['max-chars'] ?? '').trim();
  const parsedMaxChars = (() => {
    const parsed = Number.parseInt(maxCharsRaw, 10);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
  })();

  const formatOptions = useMemo(() => {
    const options = ['table', 'md', 'json', 'jsonl'];
    if (formatValue && !options.includes(formatValue)) options.push(formatValue);
    return options;
  }, [formatValue]);

  const baseOutput = useMemo<{ text: string; kind: 'sample' | 'demo' | 'live' | 'sim' }>(() => {
    if (isLiveApi) {
      if (!liveResult) return { text: command.sampleOutput ?? '', kind: 'sample' };
      if (liveResult.kind === 'demo') return { text: command.sampleOutput ?? '', kind: 'demo' };
      if (liveResult.kind === 'json') {
        return { text: formatLiveData(liveResult.data, formatValue || 'table'), kind: 'live' };
      }
      return { text: liveResult.text ?? '', kind: 'live' };
    }
    if (simulatedOutput !== null) return { text: simulatedOutput, kind: 'sim' };
    return { text: command.sampleOutput ?? '', kind: 'sample' };
  }, [command.sampleOutput, formatValue, isLiveApi, liveResult, simulatedOutput]);

  const budgeted = useMemo(
    () => truncateToBudget(baseOutput.text, showMaxChars ? parsedMaxChars : 0),
    [baseOutput.text, parsedMaxChars, showMaxChars],
  );
  const displayedOutput = budgeted.text;
  const truncated = budgeted.truncated;
  const usedChars = displayedOutput.length;
  const budgetPercent =
    showMaxChars && parsedMaxChars > 0
      ? Math.min(100, Math.round((usedChars / parsedMaxChars) * 100))
      : 0;
  const budgetText =
    showMaxChars && parsedMaxChars > 0
      ? t.chars.replace('{used}', String(usedChars)).replace('{max}', String(parsedMaxChars))
      : t.chars.replace('{used}', String(usedChars)).replace('{max}', '∞');

  function setFlag(name: string, value: string) {
    setFlagValues((prev) => ({ ...prev, [name]: value }));
  }

  async function copyText(text: string, key: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(key);
      window.setTimeout(() => setCopied((current) => (current === key ? null : current)), 1600);
    } catch {
      /* clipboard unavailable */
    }
  }

  function simulate() {
    setSimulatedOutput(buildSandboxOutput(command, args, argValues, flagValues));
    setNotice(null);
  }

  async function runLive() {
    setNotice(null);
    if (target === 'demo' || !command.api) {
      setLiveResult({ kind: 'demo' });
      return;
    }
    if (!mappedUrl) {
      setLiveResult({ kind: 'demo' });
      setNotice(t.errorHint);
      setNoticeTone('error');
      return;
    }
    setRunning(true);
    const started = performance.now();
    try {
      const response = await fetch(mappedUrl, { method: 'GET', cache: 'no-store' });
      const contentType = response.headers.get('content-type') ?? '';
      const raw = await response.text();
      let kind: 'json' | 'text' = 'text';
      let data: unknown = raw;
      if (contentType.includes('json') || looksLikeJson(raw)) {
        try {
          data = JSON.parse(raw);
          kind = 'json';
        } catch {
          data = raw;
          kind = 'text';
        }
      }
      setLiveResult({
        kind,
        data: kind === 'json' ? data : undefined,
        text: kind === 'text' ? raw : undefined,
        status: response.status,
        statusText: response.statusText,
        durationMs: Math.round(performance.now() - started),
      });
    } catch {
      setLiveResult({ kind: 'demo' });
      setNotice(t.offlineHint);
      setNoticeTone('warn');
    } finally {
      setRunning(false);
    }
  }

  const safetyLabel =
    command.safety === 'read-only'
      ? t.safety.readOnly
      : command.safety === 'local-write'
        ? t.safety.localWrite
        : t.safety.humanConfirmed;
  const safetyColor =
    command.safety === 'read-only'
      ? 'var(--green)'
      : command.safety === 'local-write'
        ? 'var(--lilac)'
        : 'var(--coral)';

  const outputLabel =
    baseOutput.kind === 'live'
      ? t.liveOutput
      : baseOutput.kind === 'demo'
        ? t.sampleOutput
        : baseOutput.kind === 'sim'
          ? t.simulatedOutput
          : t.sampleOutput;

  const showBudget = showMaxChars;

  return (
    <section
      className="neo-card min-w-0 overflow-hidden"
      style={{ boxShadow: '5px 5px 0 var(--shadow)' }}
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b-2 border-line bg-[var(--surface-muted)] px-4 py-3">
        <div className="min-w-0">
          <h2 className="text-lg font-bold leading-tight">{t.title}</h2>
          <p className="mt-0.5 text-xs text-ink-muted">{t.subtitle}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <span
            className="neo-chip max-w-full whitespace-normal break-all"
            style={{ background: safetyColor, color: '#0d0d0d' }}
          >
            {safetyLabel}
          </span>
          <span className="neo-chip max-w-full whitespace-normal break-all bg-[var(--violet)] !text-[#0d0d0d]">
            {commandBinary(command)}
          </span>
        </div>
      </div>

      <div className="space-y-5 p-4 sm:p-5">
        {isLiveApi && (
          <div className="min-w-0">
            <p className="neo-label">{t.baseLabel}</p>
            <div className="mt-2 flex flex-wrap gap-1.5">
              {(
                [
                  ['open', t.presetOpen],
                  ['local', t.presetLocal],
                  ['custom', t.presetCustom],
                  ['demo', t.presetDemo],
                ] as Array<[Target, string]>
              ).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => {
                    setTarget(id);
                    setNotice(null);
                    if (id === 'open') setBaseUrl(OPEN_BASE);
                    if (id === 'local') setBaseUrl(LOCAL_BASE);
                    if (
                      id === 'custom' &&
                      !baseFromQuery &&
                      (baseUrl === OPEN_BASE || baseUrl === LOCAL_BASE)
                    ) {
                      setBaseUrl('');
                    }
                  }}
                  className={`rounded-[3px] border-2 border-line px-2 py-0.5 font-mono text-[0.64rem] font-semibold transition-colors ${
                    target === id
                      ? 'bg-ink text-paper'
                      : 'bg-surface text-ink hover:bg-[var(--surface-muted)]'
                  }`}
                  aria-pressed={target === id}
                >
                  {label}
                </button>
              ))}
            </div>
            {target === 'custom' && (
              <input
                type="url"
                className="neo-input mt-2"
                value={baseUrl}
                onChange={(event) => setBaseUrl(event.target.value)}
                placeholder={t.customBasePlaceholder}
                spellCheck={false}
                autoComplete="off"
                aria-label={t.baseLabel}
              />
            )}
            {target === 'demo' && <p className="mt-1.5 text-xs text-ink-muted">{t.demoHint}</p>}
            {baseFromQuery && (
              <p className="mt-1.5 inline-flex items-center gap-1.5 rounded-[3px] border-2 border-line bg-[var(--green)] px-2 py-0.5 font-mono text-[0.62rem] font-bold text-[#0d0d0d]">
                ✓ {t.baseFromQuery}
              </p>
            )}
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <span className="neo-label">{t.mappingLabel}</span>
              {mappedPath ? (
                <code className="min-w-0 max-w-full overflow-x-auto whitespace-pre rounded-[3px] border-2 border-line bg-[var(--surface-muted)] px-2 py-0.5 font-mono text-[0.64rem] text-ink">
                  GET {target === 'demo' ? mappedPath : mappedUrl}
                </code>
              ) : (
                <span className="font-mono text-[0.64rem] text-ink-muted">{t.unmapped}</span>
              )}
            </div>
          </div>
        )}

        {args.length > 0 ? (
          <div>
            <p className="neo-label">{t.argsLabel}</p>
            <div className="mt-2 grid gap-3 sm:grid-cols-2">
              {args.map((arg, index) => {
                const id = `cli-arg-${index}`;
                const placeholder = arg.placeholder ?? `<${arg.name}>`;
                return (
                  <label key={arg.name} htmlFor={id} className="block min-w-0">
                    <span className="flex flex-wrap items-center gap-1.5">
                      <span className="break-all font-mono text-[0.74rem] font-bold">
                        {arg.placeholder ?? arg.name}
                      </span>
                      <span
                        className={`font-mono text-[0.6rem] font-bold uppercase tracking-[0.08em] ${
                          arg.required ? 'text-[var(--coral)]' : 'text-ink-muted'
                        }`}
                      >
                        {arg.required ? t.requiredLabel : t.optionalLabel}
                      </span>
                    </span>
                    <input
                      id={id}
                      type="text"
                      className="neo-input mt-1.5"
                      value={argValues[index] ?? ''}
                      placeholder={placeholder}
                      onChange={(event) =>
                        setArgValues((prev) => {
                          const next = [...prev];
                          next[index] = event.target.value;
                          return next;
                        })
                      }
                      spellCheck={false}
                      autoComplete="off"
                    />
                  </label>
                );
              })}
            </div>
          </div>
        ) : (
          <p className="text-xs text-ink-muted">{t.noArgs}</p>
        )}

        <div>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="neo-label">{t.flagsLabel}</p>
            {showFormat && (
              <div className="flex flex-wrap items-center gap-2">
                <label
                  htmlFor="cli-format"
                  className="font-mono text-[0.64rem] font-semibold text-ink-muted"
                >
                  {t.formatLabel}
                </label>
                <select
                  id="cli-format"
                  className="rounded-[3px] border-2 border-line bg-surface px-2 py-1 font-mono text-[0.68rem] font-semibold text-ink"
                  value={flagValues.format ?? ''}
                  onChange={(event) => setFlag('format', event.target.value)}
                >
                  <option value="">auto</option>
                  {formatOptions.map((option) => (
                    <option key={option} value={option}>
                      {option}
                    </option>
                  ))}
                </select>
              </div>
            )}
          </div>
          {genericFlags.length > 0 ? (
            <div className="mt-2 grid gap-3 sm:grid-cols-2">
              {genericFlags.map((flag) => {
                const id = `cli-flag-${flag.name}`;
                if (isBoolFlag(flag)) {
                  const checked = flagValues[flag.name] === 'true';
                  return (
                    <label
                      key={flag.name}
                      htmlFor={id}
                      className="flex min-w-0 cursor-pointer items-start gap-2 rounded-[4px] border-2 border-line bg-[var(--surface-muted)] p-2.5"
                    >
                      <input
                        id={id}
                        type="checkbox"
                        className="mt-0.5 h-4 w-4 shrink-0 accent-[var(--violet)]"
                        checked={checked}
                        onChange={(event) =>
                          setFlag(flag.name, event.target.checked ? 'true' : 'false')
                        }
                      />
                      <span className="min-w-0">
                        <span className="flex flex-wrap items-center gap-1.5">
                          <span className="font-mono text-[0.72rem] font-bold">--{flag.name}</span>
                          {flag.shorthand && (
                            <span className="font-mono text-[0.62rem] text-ink-muted">
                              -{flag.shorthand}
                            </span>
                          )}
                          {flag.inherited && (
                            <span className="rounded-[3px] border border-line px-1 py-0.5 font-mono text-[0.56rem] uppercase tracking-[0.06em] text-ink-muted">
                              {t.inherited}
                            </span>
                          )}
                        </span>
                        {flag.description && (
                          <span className="mt-1 block text-xs leading-snug text-ink-muted">
                            {flag.description}
                          </span>
                        )}
                      </span>
                    </label>
                  );
                }
                const numeric =
                  flag.type.toLowerCase().includes('int') ||
                  flag.type.toLowerCase().includes('number');
                return (
                  <label key={flag.name} htmlFor={id} className="block min-w-0">
                    <span className="flex flex-wrap items-center gap-1.5">
                      <span className="break-all font-mono text-[0.72rem] font-bold">
                        --{flag.name}
                      </span>
                      {flag.shorthand && (
                        <span className="font-mono text-[0.62rem] text-ink-muted">
                          -{flag.shorthand}
                        </span>
                      )}
                      <span className="rounded-[3px] border border-line bg-[var(--surface-muted)] px-1.5 py-0.5 font-mono text-[0.58rem] font-semibold text-ink-muted">
                        {flag.type}
                      </span>
                      {flag.inherited && (
                        <span className="rounded-[3px] border border-line px-1 py-0.5 font-mono text-[0.56rem] uppercase tracking-[0.06em] text-ink-muted">
                          {t.inherited}
                        </span>
                      )}
                    </span>
                    {flag.description && (
                      <span className="mt-1 block text-xs leading-snug text-ink-muted">
                        {flag.description}
                      </span>
                    )}
                    <input
                      id={id}
                      type="text"
                      inputMode={numeric ? 'numeric' : undefined}
                      className="neo-input mt-1.5"
                      value={flagValues[flag.name] ?? ''}
                      placeholder={flag.default ? `e.g. ${flag.default}` : ''}
                      onChange={(event) => setFlag(flag.name, event.target.value)}
                      spellCheck={false}
                      autoComplete="off"
                    />
                    {flag.default && (
                      <span className="mt-1 block font-mono text-[0.62rem] text-ink-muted">
                        {t.defaultLabel}: {flag.default}
                      </span>
                    )}
                  </label>
                );
              })}
            </div>
          ) : (
            <p className="mt-2 text-xs text-ink-muted">{t.noFlags}</p>
          )}
          {showMaxChars && (
            <div className="mt-3 grid gap-3 sm:grid-cols-2">
              <label htmlFor="cli-max-chars" className="block min-w-0">
                <span className="flex flex-wrap items-center gap-1.5">
                  <span className="font-mono text-[0.72rem] font-bold">--max-chars</span>
                  <span className="rounded-[3px] border border-line bg-[var(--surface-muted)] px-1.5 py-0.5 font-mono text-[0.58rem] font-semibold text-ink-muted">
                    int
                  </span>
                </span>
                <span className="mt-1 block text-xs leading-snug text-ink-muted">
                  {t.maxCharsLabel}
                </span>
                <input
                  id="cli-max-chars"
                  type="text"
                  inputMode="numeric"
                  className="neo-input mt-1.5"
                  value={flagValues['max-chars'] ?? ''}
                  placeholder={t.maxCharsPlaceholder}
                  onChange={(event) =>
                    setFlag('max-chars', event.target.value.replace(/[^0-9]/g, ''))
                  }
                  spellCheck={false}
                  autoComplete="off"
                />
              </label>
            </div>
          )}
        </div>

        <div className="min-w-0 overflow-hidden rounded-[4px] border-2 border-line">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b-2 border-line bg-[var(--surface-muted)] px-3 py-1.5">
            <span className="neo-label">{t.commandPreview}</span>
            <button
              type="button"
              onClick={() => copyText(commandLine, 'command')}
              className="rounded-[3px] border-2 border-line bg-surface px-2 py-0.5 font-mono text-[0.64rem] font-bold hover:bg-[var(--surface-muted)]"
            >
              {copied === 'command' ? `✓ ${t.copied}` : t.copyCommand}
            </button>
          </div>
          <pre className="overflow-x-auto bg-[var(--code-bg)] px-3.5 py-3 font-mono text-[0.72rem] leading-[1.65] text-[var(--code-ink)]">
            <span className="select-none text-[#9ca3af]">$ </span>
            {commandLine}
          </pre>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          {isLiveApi ? (
            <button
              type="button"
              onClick={runLive}
              disabled={running}
              className="neo-btn neo-btn-primary shrink-0"
            >
              {running ? t.running : target === 'demo' ? t.simulate : t.run}
            </button>
          ) : (
            <button type="button" onClick={simulate} className="neo-btn neo-btn-violet shrink-0">
              {t.simulate}
            </button>
          )}
          <p className="min-w-0 flex-1 text-xs leading-relaxed text-ink-muted">
            {isLiveApi ? t.liveNote : t.sandboxNote}
          </p>
        </div>

        {notice && (
          <p
            className={`rounded-[4px] border-2 border-line px-3 py-2 font-mono text-[0.68rem] leading-relaxed ${
              noticeTone === 'error'
                ? 'bg-[var(--coral)] text-[#0d0d0d]'
                : 'bg-[var(--lilac)] text-[#0d0d0d]'
            }`}
          >
            {notice}
          </p>
        )}

        <div className="min-w-0 overflow-hidden rounded-[4px] border-2 border-line">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b-2 border-line bg-[var(--surface-muted)] px-3 py-1.5">
            <div className="flex flex-wrap items-center gap-2">
              <span className="neo-label">{t.terminal}</span>
              <span className="rounded-[3px] border-2 border-line bg-surface px-1.5 py-0.5 font-mono text-[0.62rem] font-bold text-ink">
                {outputLabel}
              </span>
              {baseOutput.kind === 'live' && liveResult?.status !== undefined && (
                <>
                  <span
                    className={`rounded-[3px] border-2 border-line px-1.5 py-0.5 font-mono text-[0.62rem] font-bold text-[#0d0d0d] ${
                      liveResult.status >= 200 && liveResult.status < 300
                        ? 'bg-[var(--green)]'
                        : 'bg-[var(--coral)]'
                    }`}
                  >
                    {liveResult.status} {liveResult.statusText}
                  </span>
                  {liveResult.durationMs !== undefined && (
                    <span className="font-mono text-[0.62rem] text-ink-muted">
                      {liveResult.durationMs} ms
                    </span>
                  )}
                </>
              )}
            </div>
            <button
              type="button"
              onClick={() => copyText(displayedOutput, 'output')}
              className="rounded-[3px] border-2 border-line bg-surface px-2 py-0.5 font-mono text-[0.64rem] font-bold hover:bg-[var(--surface-muted)]"
            >
              {copied === 'output' ? `✓ ${t.copied}` : t.copyOutput}
            </button>
          </div>
          {showBudget && (
            <div className="flex flex-wrap items-center gap-2 border-b-2 border-line bg-surface px-3 py-2">
              <span className="neo-label">{t.budgetLabel}</span>
              <span className="font-mono text-[0.64rem] font-bold text-ink">{budgetText}</span>
              {parsedMaxChars > 0 ? (
                <div className="min-w-[80px] flex-1 basis-[120px] overflow-hidden rounded-[2px] border-2 border-line bg-[var(--surface-muted)]">
                  <div
                    className="h-2"
                    style={{
                      width: `${Math.max(budgetPercent, usedChars > 0 ? 4 : 0)}%`,
                      background: truncated ? 'var(--coral)' : 'var(--green)',
                    }}
                  />
                </div>
              ) : (
                <span className="font-mono text-[0.62rem] text-ink-muted">{t.budgetOff}</span>
              )}
              {truncated && (
                <span className="rounded-[3px] border-2 border-line bg-[var(--coral)] px-1.5 py-0.5 font-mono text-[0.6rem] font-bold text-[#0d0d0d]">
                  {t.budgetOver}
                </span>
              )}
            </div>
          )}
          <div
            className="min-h-[132px]"
            style={{ background: 'var(--code-bg)', color: 'var(--code-ink)' }}
          >
            {displayedOutput ? (
              <pre className="max-h-[420px] overflow-auto whitespace-pre-wrap break-words px-3.5 py-3 font-mono text-[0.72rem] leading-[1.65]">
                {displayedOutput}
              </pre>
            ) : (
              <p className="px-3.5 py-4 font-mono text-[0.72rem] leading-relaxed text-[#9ca3af]">
                {t.empty}
              </p>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}
