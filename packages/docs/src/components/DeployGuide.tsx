import { Fragment, type ReactNode, useState } from 'react';
import { type DeployStepCopy, getContent, type Lang } from '../i18n/content';

interface Props {
  lang: Lang;
}

type Scenario = 'self' | 'join';
type InstallTab = 'mise' | 'binary';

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

function StepCard({
  step,
  index,
  total,
  stepOf,
  copy,
  copied,
  expandDetails,
  accentIndex,
  children,
}: {
  step: DeployStepCopy;
  index: number;
  total: number;
  stepOf: string;
  copy: string;
  copied: string;
  expandDetails: string;
  accentIndex?: number;
  children?: ReactNode;
}) {
  const extra = step.extra;
  const extraLabel = step.extraLabel;
  const accent = STEP_ACCENTS[(accentIndex ?? index) % STEP_ACCENTS.length];

  return (
    <li className="relative">
      <div className="neo-card p-4 sm:p-5" style={{ boxShadow: '4px 4px 0 var(--shadow)' }}>
        <div className="flex flex-col gap-4 sm:flex-row">
          <div className="flex shrink-0 flex-row items-center gap-3 sm:flex-col sm:items-start">
            <span
              className="inline-flex h-11 w-11 items-center justify-center rounded-[4px] border-2 border-line font-mono text-base font-bold text-[#0d0d0d] shadow-[2px_2px_0_var(--shadow)]"
              style={{ background: accent }}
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
                {stepOf.replace('{current}', step.step).replace('{total}', String(total))}
              </span>
            </div>
            <p className="text-sm leading-relaxed text-ink-muted">{step.body}</p>

            <CodePanel
              code={step.command}
              label={step.commandLabel}
              copyLabel={copy}
              copiedLabel={copied}
            />

            {extra && (
              <details className="group rounded-[4px] border-2 border-line bg-[var(--surface-muted)]">
                <summary className="flex cursor-pointer list-none items-center justify-between gap-2 px-3 py-2 text-xs font-semibold text-ink">
                  <span>{extraLabel || expandDetails}</span>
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
                    copyLabel={copy}
                    copiedLabel={copied}
                  />
                </div>
              </details>
            )}

            {step.note && (
              <p className="flex gap-2 rounded-[4px] border-2 border-line bg-[var(--surface-muted)] px-3 py-2 text-xs leading-relaxed text-ink-muted">
                <span className="font-mono font-bold text-[var(--violet)]" aria-hidden="true">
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

            {children}
          </div>
        </div>
      </div>
    </li>
  );
}

function SetupReference({
  table,
  pipeline,
}: {
  table: {
    title: string;
    columns: { input: string; where: string; notes: string };
    rows: {
      input: string;
      where?: string;
      whereLink?: { label: string; href: string };
      notes: string;
    }[];
  };
  pipeline: { title: string; stages: string[] };
}) {
  return (
    <div className="space-y-4">
      <div>
        <h4 className="flex items-center gap-2 text-sm font-bold">
          <span
            className="inline-block h-3 w-3 border-2 border-line bg-[var(--coral)]"
            aria-hidden="true"
          />
          {table.title}
        </h4>
        <div className="neo-table-wrap mt-2.5 w-full max-w-full overflow-x-auto rounded-[4px] border-2 border-line bg-surface">
          <table className="w-full min-w-[620px] border-collapse text-left text-xs sm:text-sm">
            <thead>
              <tr className="border-b-2 border-line bg-[var(--surface-muted)]">
                <th className="border-r-2 border-line px-3 py-2 font-mono text-[0.68rem] font-bold uppercase tracking-[0.08em]">
                  {table.columns.input}
                </th>
                <th className="border-r-2 border-line px-3 py-2 font-mono text-[0.68rem] font-bold uppercase tracking-[0.08em]">
                  {table.columns.where}
                </th>
                <th className="px-3 py-2 font-mono text-[0.68rem] font-bold uppercase tracking-[0.08em]">
                  {table.columns.notes}
                </th>
              </tr>
            </thead>
            <tbody>
              {table.rows.map((row, rowIndex) => (
                <tr
                  key={row.input}
                  className={rowIndex < table.rows.length - 1 ? 'border-b-2 border-line' : ''}
                >
                  <td className="whitespace-nowrap border-r-2 border-line px-3 py-2.5 align-top font-mono text-[0.72rem] font-bold">
                    {row.input}
                  </td>
                  <td className="border-r-2 border-line px-3 py-2.5 align-top leading-relaxed">
                    {row.whereLink && (
                      <a
                        href={row.whereLink.href}
                        target="_blank"
                        rel="noreferrer"
                        className="font-semibold text-ink underline decoration-2 underline-offset-2 hover:text-[var(--violet)]"
                      >
                        {row.whereLink.label}{' '}
                        <span aria-hidden="true" className="inline-block no-underline">
                          ↗
                        </span>
                      </a>
                    )}
                    {row.whereLink && row.where && ' '}
                    {row.where}
                  </td>
                  <td className="px-3 py-2.5 align-top leading-relaxed text-ink-muted">
                    {row.notes}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <div className="rounded-[4px] border-2 border-line bg-[var(--surface-muted)] p-3">
        <p className="neo-label">{pipeline.title}</p>
        <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
          {pipeline.stages.map((stage, stageIndex) => (
            <Fragment key={stage}>
              {stageIndex > 0 && (
                <span className="font-mono text-xs font-bold text-ink-muted" aria-hidden="true">
                  →
                </span>
              )}
              <span className="rounded-[3px] border-2 border-line bg-surface px-2 py-1 font-mono text-[0.64rem] font-bold leading-tight sm:text-[0.68rem]">
                {stage}
              </span>
            </Fragment>
          ))}
        </div>
      </div>
    </div>
  );
}

export default function DeployGuide({ lang }: Props) {
  const t = getContent(lang).deploy.guide;
  const install = t.install;
  const [scenario, setScenario] = useState<Scenario>('self');
  const [installTab, setInstallTab] = useState<InstallTab>('mise');

  const isSelf = scenario === 'self';
  const joinTotal = t.joinSteps.length + 1;

  return (
    <div className="space-y-6">
      <section className="neo-card p-5" style={{ boxShadow: '5px 5px 0 var(--shadow)' }}>
        <div className="flex flex-wrap items-center gap-2.5">
          <span className="inline-flex h-8 items-center rounded-[4px] border-2 border-line bg-[var(--violet)] px-2.5 font-mono text-xs font-bold text-[#0d0d0d] shadow-[2px_2px_0_var(--shadow)]">
            {install.label}
          </span>
          <h2 className="text-xl font-bold">{install.title}</h2>
        </div>

        <div
          className="mt-4 grid min-w-0 gap-2.5 sm:grid-cols-2"
          role="tablist"
          aria-label={install.title}
        >
          <button
            type="button"
            role="tab"
            aria-selected={installTab === 'mise'}
            onClick={() => setInstallTab('mise')}
            className={`flex items-center gap-2 rounded-[4px] border-2 border-line px-3 py-2.5 text-left text-sm font-bold transition-all ${
              installTab === 'mise'
                ? 'bg-ink text-paper shadow-[3px_3px_0_var(--shadow)]'
                : 'bg-surface text-ink shadow-[3px_3px_0_var(--shadow)] hover:-translate-x-[1px] hover:-translate-y-[1px]'
            }`}
          >
            <span className="font-mono text-[0.64rem] opacity-70">01</span>
            <span>{install.miseTab}</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={installTab === 'binary'}
            onClick={() => setInstallTab('binary')}
            className={`flex items-center gap-2 rounded-[4px] border-2 border-line px-3 py-2.5 text-left text-sm font-bold transition-all ${
              installTab === 'binary'
                ? 'bg-ink text-paper shadow-[3px_3px_0_var(--shadow)]'
                : 'bg-surface text-ink shadow-[3px_3px_0_var(--shadow)] hover:-translate-x-[1px] hover:-translate-y-[1px]'
            }`}
          >
            <span className="font-mono text-[0.64rem] opacity-70">02</span>
            <span>{install.binaryTab}</span>
          </button>
        </div>

        <div className="mt-3" role="tabpanel">
          {installTab === 'mise' ? (
            <CodePanel
              code={install.miseCode}
              label="shell"
              copyLabel={t.copy}
              copiedLabel={t.copied}
            />
          ) : (
            <div className="flex flex-col gap-3 rounded-[4px] border-2 border-line bg-[var(--surface-muted)] p-4 sm:flex-row sm:items-center sm:justify-between">
              <p className="text-sm leading-relaxed text-ink-muted">{install.binaryBody}</p>
              <a
                href={install.binaryLink}
                target="_blank"
                rel="noreferrer"
                className="neo-btn neo-btn-violet neo-btn-sm shrink-0"
              >
                {install.binaryLinkLabel}
              </a>
            </div>
          )}
        </div>
      </section>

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
      </div>

      {isSelf ? (
        <ol className="space-y-4">
          {t.steps.map((step, index) => (
            <StepCard
              key={`self-${step.step}`}
              step={step}
              index={index}
              total={t.steps.length}
              stepOf={t.stepOf}
              copy={t.copy}
              copied={t.copied}
              expandDetails={t.expandDetails}
            >
              {index === 1 && <SetupReference table={t.setupTable} pipeline={t.pipeline} />}
            </StepCard>
          ))}
        </ol>
      ) : (
        <div className="space-y-6">
          <div className="space-y-3">
            <h2 className="flex items-center gap-2 text-base font-bold">
              <span className="neo-chip !px-2 !py-0.5 !text-[0.64rem]">{t.joinAdminTitle}</span>
            </h2>
            <ol className="space-y-4">
              <StepCard
                step={t.joinAdminStep}
                index={0}
                total={joinTotal}
                stepOf={t.stepOf}
                copy={t.copy}
                copied={t.copied}
                expandDetails={t.expandDetails}
              />
            </ol>
          </div>
          <div className="space-y-3">
            <h2 className="flex items-center gap-2 text-base font-bold">
              <span className="neo-chip !px-2 !py-0.5 !text-[0.64rem]">{t.joinOrgTitle}</span>
            </h2>
            <ol className="space-y-4">
              {t.joinSteps.map((step, index) => (
                <StepCard
                  key={`join-${step.step}`}
                  step={step}
                  index={index}
                  total={joinTotal}
                  stepOf={t.stepOf}
                  copy={t.copy}
                  copied={t.copied}
                  expandDetails={t.expandDetails}
                  accentIndex={index + 1}
                />
              ))}
            </ol>
          </div>
        </div>
      )}

      <section className="neo-card p-5" style={{ boxShadow: '5px 5px 0 var(--shadow)' }}>
        <h3 className="text-xl font-bold">{t.day2Title}</h3>
        <div className="mt-4 space-y-3">
          {t.day2.map((item) => (
            <details
              key={item.title}
              className="group rounded-[4px] border-2 border-line bg-surface"
            >
              <summary className="flex cursor-pointer list-none items-center justify-between gap-3 px-4 py-3 font-semibold">
                <span>{item.title}</span>
                <span
                  className="font-mono text-sm font-bold text-[var(--violet)] transition-transform group-open:rotate-45"
                  aria-hidden="true"
                >
                  +
                </span>
              </summary>
              <div className="space-y-3 border-t-2 border-line px-4 py-3">
                <p className="text-sm leading-relaxed text-ink-muted">{item.body}</p>
                {item.code && (
                  <CodePanel
                    code={item.code}
                    label="terminal"
                    copyLabel={t.copy}
                    copiedLabel={t.copied}
                  />
                )}
              </div>
            </details>
          ))}
        </div>
      </section>
    </div>
  );
}
