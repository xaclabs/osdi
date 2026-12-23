import { useState } from 'react';
import { getContent, type Lang } from '../i18n/content';

interface Props {
  lang: Lang;
}

type Scenario = 'self' | 'join';
type Backend = 's3' | 'hcp' | 'local';

const STEP_ACCENTS = [
  'var(--violet)',
  'var(--coral)',
  'var(--lilac)',
  'var(--green)',
  'var(--violet)',
];

function CopyButton({
  text,
  label,
  copiedLabel,
}: {
  text: string;
  label: string;
  copiedLabel: string;
}) {
  const [copied, setCopied] = useState(false);

  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      /* clipboard unavailable */
    }
  }

  return (
    <button
      type="button"
      onClick={copy}
      className="rounded-[3px] border-2 border-line bg-surface px-2 py-0.5 font-mono text-[0.64rem] font-bold text-ink transition-colors hover:bg-[var(--surface-muted)]"
    >
      {copied ? `✓ ${copiedLabel}` : label}
    </button>
  );
}

function CodePanel({
  code,
  label,
  copyLabel,
  copiedLabel,
}: {
  code: string;
  label: string;
  copyLabel: string;
  copiedLabel: string;
}) {
  return (
    <div className="overflow-hidden rounded-[4px] border-2 border-line">
      <div className="flex items-center justify-between gap-2 border-b-2 border-line bg-[var(--surface-muted)] px-3 py-1.5">
        <span className="font-mono text-[0.64rem] font-bold uppercase tracking-[0.1em] text-ink-muted">
          {label}
        </span>
        <CopyButton text={code} label={copyLabel} copiedLabel={copiedLabel} />
      </div>
      <pre
        className="overflow-x-auto px-3.5 py-3 font-mono text-[0.74rem] leading-[1.65]"
        style={{ background: 'var(--code-bg)', color: 'var(--code-ink)' }}
      >
        <code>{code}</code>
      </pre>
    </div>
  );
}

export default function DeployGuide({ lang }: Props) {
  const t = getContent(lang).deploy.guide;
  const [scenario, setScenario] = useState<Scenario>('self');
  const [backend, setBackend] = useState<Backend>('s3');

  const isSelf = scenario === 'self';
  const steps = isSelf ? t.steps : t.joinSteps;
  const backendNote =
    backend === 's3' ? t.backendNoteS3 : backend === 'hcp' ? t.backendNoteHcp : t.backendNoteLocal;

  return (
    <div className="space-y-6">
      <div className="neo-card p-5" style={{ boxShadow: '5px 5px 0 var(--shadow)' }}>
        <div>
          <p className="neo-label">{t.scenarioLabel}</p>
          <fieldset
            className="m-0 mt-2.5 grid min-w-0 gap-2.5 border-0 p-0 md:grid-cols-2"
            aria-label={t.scenarioLabel}
          >
            <button
              type="button"
              onClick={() => setScenario('self')}
              aria-pressed={isSelf}
              className={`rounded-[4px] border-2 border-line p-3 text-left transition-all ${
                isSelf
                  ? 'bg-ink text-paper shadow-[3px_3px_0_var(--shadow)]'
                  : 'bg-surface text-ink shadow-[3px_3px_0_var(--shadow)] hover:-translate-x-[1px] hover:-translate-y-[1px]'
              }`}
            >
              <span className="flex items-start gap-2">
                <span
                  className={`mt-0.5 inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full border-2 ${
                    isSelf ? 'border-paper' : 'border-line'
                  }`}
                  aria-hidden="true"
                >
                  {isSelf && <span className="h-1.5 w-1.5 rounded-full bg-paper" />}
                </span>
                <span>
                  <span className="block text-sm font-bold">{t.scenarioSelf}</span>
                  <span
                    className={`mt-0.5 block text-xs ${isSelf ? 'text-paper/75' : 'text-ink-muted'}`}
                  >
                    {t.scenarioSelfHint}
                  </span>
                </span>
              </span>
            </button>
            <button
              type="button"
              onClick={() => setScenario('join')}
              aria-pressed={!isSelf}
              className={`rounded-[4px] border-2 border-line p-3 text-left transition-all ${
                !isSelf
                  ? 'bg-ink text-paper shadow-[3px_3px_0_var(--shadow)]'
                  : 'bg-surface text-ink shadow-[3px_3px_0_var(--shadow)] hover:-translate-x-[1px] hover:-translate-y-[1px]'
              }`}
            >
              <span className="flex items-start gap-2">
                <span
                  className={`mt-0.5 inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full border-2 ${
                    !isSelf ? 'border-paper' : 'border-line'
                  }`}
                  aria-hidden="true"
                >
                  {!isSelf && <span className="h-1.5 w-1.5 rounded-full bg-paper" />}
                </span>
                <span>
                  <span className="block text-sm font-bold">{t.scenarioJoin}</span>
                  <span
                    className={`mt-0.5 block text-xs ${!isSelf ? 'text-paper/75' : 'text-ink-muted'}`}
                  >
                    {t.scenarioJoinHint}
                  </span>
                </span>
              </span>
            </button>
          </fieldset>
        </div>

        <div className="mt-5 border-t-2 border-line pt-4">
          <p className="neo-label">{t.backendLabel}</p>
          {isSelf ? (
            <>
              <fieldset
                className="m-0 mt-2.5 flex min-w-0 flex-wrap gap-2 border-0 p-0"
                aria-label={t.backendLabel}
              >
                {(
                  [
                    ['s3', t.backendS3],
                    ['hcp', t.backendHcp],
                    ['local', t.backendLocal],
                  ] as [Backend, string][]
                ).map(([id, label]) => {
                  const active = backend === id;
                  return (
                    <button
                      key={id}
                      type="button"
                      onClick={() => setBackend(id)}
                      aria-pressed={active}
                      className={`rounded-[4px] border-2 border-line px-3 py-1.5 font-mono text-[0.72rem] font-bold transition-colors ${
                        active
                          ? 'bg-[var(--violet)] text-[#0d0d0d] shadow-[2px_2px_0_var(--shadow)]'
                          : 'bg-surface text-ink hover:bg-[var(--surface-muted)]'
                      }`}
                    >
                      {label}
                    </button>
                  );
                })}
              </fieldset>
              <p className="mt-2.5 text-xs leading-relaxed text-ink-muted">{backendNote}</p>
            </>
          ) : (
            <p className="mt-2.5 rounded-[4px] border-2 border-dashed border-line bg-[var(--surface-muted)] px-3 py-2 text-xs leading-relaxed text-ink-muted">
              {t.backendJoinNote}
            </p>
          )}
        </div>
      </div>

      <ol className="space-y-4">
        {steps.map((step, index) => {
          const extraLabel = step.extraLabel;
          const extra = step.extra;
          const snippet =
            isSelf && step.backendSnippets ? step.backendSnippets[backend] : undefined;
          return (
            <li key={`${scenario}-${step.step}`} className="relative">
              <div className="neo-card p-4 sm:p-5" style={{ boxShadow: '4px 4px 0 var(--shadow)' }}>
                <div className="flex flex-col gap-4 sm:flex-row">
                  <div className="flex shrink-0 flex-row items-center gap-3 sm:flex-col sm:items-start">
                    <span
                      className="inline-flex h-11 w-11 items-center justify-center rounded-[4px] border-2 border-line font-mono text-base font-bold text-[#0d0d0d] shadow-[2px_2px_0_var(--shadow)]"
                      style={{ background: STEP_ACCENTS[index % STEP_ACCENTS.length] }}
                    >
                      {step.step}
                    </span>
                    <span
                      className="hidden h-full w-[2px] flex-1 bg-[var(--border)] opacity-20 sm:mt-1 sm:block"
                      aria-hidden="true"
                    />
                  </div>

                  <div className="min-w-0 flex-1 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <h3 className="text-lg font-bold leading-tight">{step.title}</h3>
                      <span className="neo-chip !px-2 !py-0.5 !text-[0.62rem]">
                        {t.stepOf
                          .replace('{current}', step.step)
                          .replace('{total}', String(steps.length))}
                      </span>
                    </div>
                    <p className="text-sm leading-relaxed text-ink-muted">{step.body}</p>

                    <CodePanel
                      code={step.command}
                      label={step.commandLabel}
                      copyLabel={t.copy}
                      copiedLabel={t.copied}
                    />

                    {snippet && (
                      <details className="group rounded-[4px] border-2 border-line bg-[var(--surface-muted)]">
                        <summary className="flex cursor-pointer list-none items-center justify-between gap-2 px-3 py-2 text-xs font-semibold text-ink">
                          <span>
                            {lang === 'zh' ? '查看后端配置' : 'Backend config'} ·{' '}
                            {backend === 's3'
                              ? t.backendS3
                              : backend === 'hcp'
                                ? t.backendHcp
                                : t.backendLocal}
                          </span>
                          <span
                            className="font-mono text-sm font-bold text-[var(--violet)] transition-transform group-open:rotate-45"
                            aria-hidden="true"
                          >
                            +
                          </span>
                        </summary>
                        <div className="border-t-2 border-line p-2.5">
                          <CodePanel
                            code={snippet}
                            label={backend === 's3' ? 'infra/backend.hcl' : 'infra/versions.tf'}
                            copyLabel={t.copy}
                            copiedLabel={t.copied}
                          />
                        </div>
                      </details>
                    )}

                    {extra && (
                      <details className="group rounded-[4px] border-2 border-line bg-[var(--surface-muted)]">
                        <summary className="flex cursor-pointer list-none items-center justify-between gap-2 px-3 py-2 text-xs font-semibold text-ink">
                          <span>{extraLabel || t.expandDetails}</span>
                          <span
                            className="font-mono text-sm font-bold text-[var(--violet)] transition-transform group-open:rotate-45"
                            aria-hidden="true"
                          >
                            +
                          </span>
                        </summary>
                        <div className="border-t-2 border-line p-2.5">
                          <CodePanel
                            code={extra}
                            label={extraLabel ?? ''}
                            copyLabel={t.copy}
                            copiedLabel={t.copied}
                          />
                        </div>
                      </details>
                    )}

                    {step.note && (
                      <p className="flex gap-2 rounded-[4px] border-2 border-line bg-[var(--surface-muted)] px-3 py-2 text-xs leading-relaxed text-ink-muted">
                        <span
                          className="font-mono font-bold text-[var(--violet)]"
                          aria-hidden="true"
                        >
                          i
                        </span>
                        <span>
                          {step.note}
                          {step.noteLink && (
                            <>
                              {' '}
                              <a
                                href={step.noteLink.href}
                                target="_blank"
                                rel="noreferrer"
                                className="font-semibold text-ink underline decoration-2 underline-offset-2 hover:text-[var(--violet)]"
                              >
                                {step.noteLink.label}
                              </a>
                            </>
                          )}
                        </span>
                      </p>
                    )}
                  </div>
                </div>
              </div>
            </li>
          );
        })}
      </ol>

      <section className="neo-card p-5" style={{ boxShadow: '5px 5px 0 var(--shadow)' }}>
        <h3 className="text-xl font-bold">{t.notesTitle}</h3>
        <div className="mt-4 space-y-3">
          {t.notes.map((note) => (
            <details
              key={note.title}
              className="group rounded-[4px] border-2 border-line bg-surface"
            >
              <summary className="flex cursor-pointer list-none items-center justify-between gap-3 px-4 py-3 font-semibold">
                <span>{note.title}</span>
                <span
                  className="font-mono text-sm font-bold text-[var(--violet)] transition-transform group-open:rotate-45"
                  aria-hidden="true"
                >
                  +
                </span>
              </summary>
              <div className="border-t-2 border-line px-4 py-3 text-sm leading-relaxed text-ink-muted">
                {note.body}
                {note.code && (
                  <pre
                    className="mt-3 overflow-x-auto rounded-[4px] border-2 border-line px-3 py-2 font-mono text-[0.72rem]"
                    style={{ background: 'var(--code-bg)', color: 'var(--code-ink)' }}
                  >
                    <code>{note.code}</code>
                  </pre>
                )}
              </div>
            </details>
          ))}

          <details className="group rounded-[4px] border-2 border-line bg-surface">
            <summary className="flex cursor-pointer list-none items-center justify-between gap-3 px-4 py-3 font-semibold">
              <span>{t.upgradeTitle}</span>
              <span
                className="font-mono text-sm font-bold text-[var(--violet)] transition-transform group-open:rotate-45"
                aria-hidden="true"
              >
                +
              </span>
            </summary>
            <div className="space-y-3 border-t-2 border-line px-4 py-3">
              <p className="text-sm leading-relaxed text-ink-muted">{t.upgradeBody}</p>
              <CodePanel
                code={t.upgradeCode}
                label="terminal"
                copyLabel={t.copy}
                copiedLabel={t.copied}
              />
            </div>
          </details>

          <details className="group rounded-[4px] border-2 border-line bg-surface">
            <summary className="flex cursor-pointer list-none items-center justify-between gap-3 px-4 py-3 font-semibold">
              <span>{t.backfillTitle}</span>
              <span
                className="font-mono text-sm font-bold text-[var(--violet)] transition-transform group-open:rotate-45"
                aria-hidden="true"
              >
                +
              </span>
            </summary>
            <div className="space-y-3 border-t-2 border-line px-4 py-3">
              <p className="text-sm leading-relaxed text-ink-muted">{t.backfillBody}</p>
              <CodePanel
                code={t.backfillCode}
                label="terminal"
                copyLabel={t.copy}
                copiedLabel={t.copied}
              />
            </div>
          </details>
        </div>
      </section>
    </div>
  );
}
