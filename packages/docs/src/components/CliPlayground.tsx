import {
  Check,
  Copy,
  ExternalLink,
  Globe,
  ListFilter,
  RotateCcw,
  SlidersHorizontal,
  Terminal,
  TextCursorInput,
} from 'lucide-react';
import { useMemo, useState } from 'react';
import { getContent, type Lang } from '../i18n/content';
import {
  type CliArgSpec,
  type CliCommandSpec,
  type CliFlagSpec,
  commandBinary,
} from '../lib/cli-spec';
import { HighlightedCode } from '../lib/code-highlight';

interface Props {
  lang: Lang;
  command: CliCommandSpec;
  apiHref?: string;
}

const FORMAT_OPTIONS = ['table', 'md', 'json', 'jsonl'];

function quoteCli(value: string): string {
  if (value === '') return '""';
  if (/^[A-Za-z0-9_./:@%+=,-]+$/.test(value)) return value;
  return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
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

function isNumericFlag(flag: CliFlagSpec): boolean {
  const type = flag.type.toLowerCase();
  return type.includes('int') || type.includes('number');
}

function initialArgValues(args: CliArgSpec[], command: CliCommandSpec): string[] {
  return args.map((_, index) => command.sampleArgs?.[index] ?? '');
}

function initialFlagValues(flags: CliFlagSpec[], command: CliCommandSpec): Record<string, string> {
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
  return initial;
}

function buildCommandLine(
  command: CliCommandSpec,
  args: CliArgSpec[],
  argValues: string[],
  flags: CliFlagSpec[],
  flagValues: Record<string, string>,
): string {
  const parts: string[] = [commandBinary(command)];
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    const value = argValues[index]?.trim() ?? '';
    if (value) parts.push(quoteCli(value));
    else if (arg.required) parts.push(`<${arg.name}>`);
  }
  for (const flag of flags) {
    const raw = flagValues[flag.name] ?? '';
    if (isBoolFlag(flag)) {
      if (raw === 'true') parts.push(`--${flag.name}`);
      continue;
    }
    const value = raw.trim();
    if (value) parts.push(`--${flag.name} ${quoteCli(value)}`);
  }
  return parts.join(' ');
}

export default function CliPlayground({ lang, command, apiHref }: Props) {
  const t = getContent(lang).reference.cliPlayground;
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

  const [argValues, setArgValues] = useState<string[]>(() => initialArgValues(args, command));
  const [flagValues, setFlagValues] = useState<Record<string, string>>(() =>
    initialFlagValues(flags, command),
  );
  const [copied, setCopied] = useState<string | null>(null);

  const commandLine = useMemo(
    () => buildCommandLine(command, args, argValues, flags, flagValues),
    [argValues, args, command, flagValues, flags],
  );

  const formatOptions = useMemo(() => {
    const options = [...FORMAT_OPTIONS];
    const current = (flagValues.format ?? '').trim();
    if (current && !options.includes(current)) options.push(current);
    return options;
  }, [flagValues.format]);

  const commandFlags = useMemo(
    () =>
      flags.filter((flag) => !flag.inherited && flag.name !== 'limit' && flag.name !== 'offset'),
    [flags],
  );
  const paginationFlags = useMemo(
    () =>
      flags.filter((flag) => !flag.inherited && (flag.name === 'limit' || flag.name === 'offset')),
    [flags],
  );
  const globalFlags = useMemo(() => flags.filter((flag) => flag.inherited), [flags]);

  function setArg(index: number, value: string) {
    setArgValues((prev) => {
      const next = [...prev];
      next[index] = value;
      return next;
    });
  }

  function setFlag(name: string, value: string) {
    setFlagValues((prev) => ({ ...prev, [name]: value }));
  }

  function reset() {
    setArgValues(initialArgValues(args, command));
    setFlagValues(initialFlagValues(flags, command));
    setCopied(null);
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

  const safetyLabel =
    command.safety === 'read-only'
      ? t.safety.readOnly
      : command.safety === 'local-write'
        ? t.safety.localWrite
        : t.safety.networkWrite;
  const safetyColor =
    command.safety === 'read-only'
      ? 'var(--green)'
      : command.safety === 'local-write'
        ? 'var(--lilac)'
        : 'var(--coral)';

  const flagGroups = [
    {
      key: 'command',
      label: t.commandOptionsLabel,
      icon: SlidersHorizontal,
      flags: commandFlags,
    },
    {
      key: 'pagination',
      label: t.paginationLabel,
      icon: ListFilter,
      flags: paginationFlags,
    },
    {
      key: 'global',
      label: t.globalOutputLabel,
      icon: Globe,
      flags: globalFlags,
    },
  ].filter((group) => group.flags.length > 0);

  function renderFlagField(flag: CliFlagSpec) {
    const id = `cli-flag-${flag.name}`;
    if (isBoolFlag(flag)) {
      const checked = flagValues[flag.name] === 'true';
      return (
        <label
          key={flag.name}
          htmlFor={id}
          className="flex min-w-0 cursor-pointer items-start gap-2 rounded-[4px] border-2 border-line bg-[var(--surface-muted)] p-3"
        >
          <input
            id={id}
            type="checkbox"
            className="mt-0.5 h-4 w-4 shrink-0 accent-[var(--violet)]"
            checked={checked}
            onChange={(event) => setFlag(flag.name, event.target.checked ? 'true' : 'false')}
          />
          <span className="min-w-0">
            <span className="flex flex-wrap items-center gap-1.5">
              <span className="break-all font-mono text-[0.72rem] font-bold">--{flag.name}</span>
              {flag.shorthand && (
                <span className="font-mono text-[0.62rem] text-ink-muted">-{flag.shorthand}</span>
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
    const isFormat = flag.name === 'format';
    return (
      <label
        key={flag.name}
        htmlFor={id}
        className="block min-w-0 rounded-[4px] border-2 border-line bg-[var(--surface-muted)] p-3"
      >
        <span className="flex flex-wrap items-center gap-1.5">
          <span className="break-all font-mono text-[0.72rem] font-bold">--{flag.name}</span>
          {flag.shorthand && (
            <span className="font-mono text-[0.62rem] text-ink-muted">-{flag.shorthand}</span>
          )}
          <span className="rounded-[3px] border border-line bg-surface px-1.5 py-0.5 font-mono text-[0.58rem] font-semibold text-ink-muted">
            {flag.type}
          </span>
          {flag.inherited && (
            <span className="rounded-[3px] border border-line px-1 py-0.5 font-mono text-[0.56rem] uppercase tracking-[0.06em] text-ink-muted">
              {t.inherited}
            </span>
          )}
        </span>
        {flag.description && (
          <span className="mt-1 block text-xs leading-snug text-ink-muted">{flag.description}</span>
        )}
        {isFormat ? (
          <select
            id={id}
            aria-label={t.formatLabel}
            className="neo-input mt-2"
            value={flagValues[flag.name] ?? ''}
            onChange={(event) => setFlag(flag.name, event.target.value)}
          >
            <option value="">{t.formatAuto}</option>
            {formatOptions.map((option) => (
              <option key={option} value={option}>
                {option}
              </option>
            ))}
          </select>
        ) : (
          <input
            id={id}
            type="text"
            inputMode={isNumericFlag(flag) ? 'numeric' : undefined}
            className="neo-input mt-2"
            value={flagValues[flag.name] ?? ''}
            placeholder={flag.default ? `e.g. ${flag.default}` : ''}
            onChange={(event) => setFlag(flag.name, event.target.value)}
            spellCheck={false}
            autoComplete="off"
          />
        )}
        {flag.default && (
          <span className="mt-1.5 block font-mono text-[0.62rem] text-ink-muted">
            {t.defaultLabel}: {flag.default}
          </span>
        )}
      </label>
    );
  }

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
          {apiHref && (
            <a
              href={apiHref}
              className="inline-flex items-center gap-1.5 rounded-[3px] border-2 border-line bg-surface px-2.5 py-1 font-mono text-[0.68rem] font-bold text-ink transition-colors hover:bg-[var(--surface-muted)]"
            >
              <ExternalLink className="h-3 w-3" />
              {t.tryInApi}
            </a>
          )}
        </div>
      </div>

      <div className="space-y-5 p-4 sm:p-5">
        <div className="min-w-0 overflow-hidden rounded-[4px] border-2 border-line">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b-2 border-line bg-[var(--surface-muted)] px-3 py-1.5">
            <span className="neo-label inline-flex items-center gap-1.5">
              <Terminal className="h-3.5 w-3.5" />
              {t.commandPreview}
            </span>
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => copyText(commandLine, 'command')}
                className="inline-flex items-center gap-1 rounded-[3px] border-2 border-line bg-surface px-2 py-0.5 font-mono text-[0.64rem] font-bold hover:bg-[var(--surface-muted)]"
              >
                {copied === 'command' ? (
                  <Check className="h-3 w-3 text-[var(--green)]" />
                ) : (
                  <Copy className="h-3 w-3" />
                )}
                {copied === 'command' ? t.copied : t.copyCommand}
              </button>
              <button
                type="button"
                onClick={reset}
                className="inline-flex items-center gap-1 rounded-[3px] border-2 border-line bg-surface px-2 py-0.5 font-mono text-[0.64rem] font-bold hover:bg-[var(--surface-muted)]"
              >
                <RotateCcw className="h-3 w-3" />
                {t.reset}
              </button>
            </div>
          </div>
          <pre className="overflow-x-auto bg-[var(--code-bg)] px-3.5 py-3 font-mono text-[0.72rem] leading-[1.65] text-[var(--code-ink)]">
            <HighlightedCode code={`$ ${commandLine}`} language="bash" />
          </pre>
        </div>

        <div className="space-y-5">
          {args.length > 0 && (
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <p className="neo-label inline-flex items-center gap-1.5">
                  <TextCursorInput className="h-3.5 w-3.5" />
                  {t.argsLabel}
                </p>
                <span className="rounded-[3px] border-2 border-line bg-[var(--surface-muted)] px-1.5 py-0.5 font-mono text-[0.58rem] font-bold text-ink-muted">
                  {args.length}
                </span>
              </div>
              <div className="mt-2 grid gap-4 md:grid-cols-2">
                {args.map((arg, index) => {
                  const id = `cli-arg-${index}`;
                  return (
                    <label
                      key={arg.name}
                      htmlFor={id}
                      className="block min-w-0 rounded-[4px] border-2 border-line bg-[var(--surface-muted)] p-3"
                    >
                      <span className="flex flex-wrap items-center gap-1.5">
                        <span className="break-all font-mono text-[0.74rem] font-bold">
                          {arg.name}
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
                        className="neo-input mt-2"
                        value={argValues[index] ?? ''}
                        placeholder={arg.placeholder ?? `<${arg.name}>`}
                        onChange={(event) => setArg(index, event.target.value)}
                        spellCheck={false}
                        autoComplete="off"
                      />
                    </label>
                  );
                })}
              </div>
            </div>
          )}

          {flagGroups.length > 0 ? (
            flagGroups.map((group) => {
              const Icon = group.icon;
              return (
                <div key={group.key}>
                  <div className="flex flex-wrap items-center gap-2">
                    <p className="neo-label inline-flex items-center gap-1.5">
                      <Icon className="h-3.5 w-3.5" />
                      {group.label}
                    </p>
                    <span className="rounded-[3px] border-2 border-line bg-[var(--surface-muted)] px-1.5 py-0.5 font-mono text-[0.58rem] font-bold text-ink-muted">
                      {group.flags.length}
                    </span>
                  </div>
                  <div className="mt-2 grid gap-4 md:grid-cols-2">
                    {group.flags.map((flag) => renderFlagField(flag))}
                  </div>
                </div>
              );
            })
          ) : (
            <p className="text-xs text-ink-muted">{t.noFlags}</p>
          )}
        </div>
      </div>
    </section>
  );
}
