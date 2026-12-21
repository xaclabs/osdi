import { useState } from 'react';
import { getContent, type Lang } from '../i18n/content';

interface Props {
  lang: Lang;
}

export default function AiLoopDemo({ lang }: Props) {
  const t = getContent(lang).insights.aiDemo;
  const [activeId, setActiveId] = useState<(typeof t.tabs)[number]['id']>('search');
  const [copied, setCopied] = useState(false);
  const activeTab = t.tabs.find((tab) => tab.id === activeId) ?? t.tabs[0];
  const budgetMatch = activeTab.aiFormat.match(/--max-chars\s+(\d+)/);
  const budget = budgetMatch ? Number(budgetMatch[1]) : null;

  async function copyCommand() {
    try {
      await navigator.clipboard.writeText(activeTab.command);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      /* clipboard unavailable */
    }
  }

  return (
    <div className="neo-card overflow-hidden" style={{ boxShadow: '6px 6px 0 var(--shadow)' }}>
      <div
        className="flex flex-wrap border-b-2 border-line bg-surface"
        role="tablist"
        aria-label="AI CLI demo"
      >
        {t.tabs.map((tab) => {
          const isActive = tab.id === activeTab.id;
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={isActive}
              onClick={() => {
                setActiveId(tab.id);
                setCopied(false);
              }}
              className={`border-r-2 border-line px-3.5 py-2.5 text-left transition-colors ${
                isActive
                  ? 'bg-ink text-paper'
                  : 'bg-surface text-ink hover:bg-[var(--surface-muted)]'
              }`}
            >
              <span className="block font-mono text-[0.74rem] font-bold">{tab.label}</span>
              <span
                className={`mt-0.5 hidden text-[0.65rem] xl:block ${isActive ? 'text-paper/70' : 'text-ink-muted'}`}
              >
                {tab.caption}
              </span>
            </button>
          );
        })}
      </div>

      <div className="border-b-2 border-line bg-[var(--surface-muted)] px-4 py-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2">
            <span className="select-none font-mono text-xs font-bold text-[var(--green)]">$</span>
            <code className="overflow-x-auto whitespace-pre font-mono text-[0.74rem] font-semibold text-ink">
              {activeTab.command}
            </code>
          </div>
          <button type="button" onClick={copyCommand} className="neo-btn neo-btn-sm bg-surface">
            {copied ? `✓ ${t.copied}` : t.copy}
          </button>
        </div>
        <p className="mt-1.5 font-mono text-[0.66rem] text-ink-muted xl:hidden">
          {activeTab.caption}
        </p>
      </div>

      <div className="grid lg:grid-cols-2">
        <div className="flex flex-col border-b-2 border-line lg:border-b-0 lg:border-r-2">
          <div className="flex items-center justify-between gap-2 border-b-2 border-line bg-[var(--lilac)] px-4 py-2 text-[#0d0d0d]">
            <span className="font-mono text-[0.68rem] font-bold uppercase tracking-[0.1em]">
              {t.humanLabel}
            </span>
            <span className="font-mono text-[0.62rem] font-semibold">TTY · human</span>
          </div>
          <pre
            className="max-h-[420px] flex-1 overflow-auto whitespace-pre-wrap break-words px-4 py-4 font-mono text-[0.72rem] leading-[1.65]"
            style={{ background: 'var(--code-bg)', color: 'var(--code-ink)' }}
          >
            {activeTab.humanOutput}
          </pre>
        </div>

        <div className="flex flex-col">
          <div className="flex items-center justify-between gap-2 border-b-2 border-line bg-[var(--violet)] px-4 py-2 text-[#0d0d0d]">
            <span className="font-mono text-[0.68rem] font-bold uppercase tracking-[0.1em]">
              {t.aiLabel}
            </span>
            <span className="font-mono text-[0.62rem] font-semibold">{activeTab.aiFormat}</span>
          </div>
          <pre
            className="max-h-[420px] flex-1 overflow-auto whitespace-pre-wrap break-words px-4 py-4 font-mono text-[0.72rem] leading-[1.65]"
            style={{ background: 'var(--code-bg)', color: 'var(--code-ink)' }}
          >
            {activeTab.aiOutput}
          </pre>
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 border-t-2 border-line bg-surface px-4 py-2.5">
        <p className="text-xs leading-relaxed text-ink">{activeTab.note}</p>
        <div className="flex items-center gap-2 font-mono text-[0.64rem] text-ink-muted">
          <span>{t.budgetLabel}:</span>
          <span className="neo-chip !px-2 !py-0.5">
            {activeTab.aiOutput.length} chars
            {budget ? ` / ${budget}` : ''}
          </span>
        </div>
      </div>
    </div>
  );
}
