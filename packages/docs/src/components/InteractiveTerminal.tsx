import { useMemo, useState } from 'react';
import { getContent, type Lang } from '../i18n/content';
import { HighlightedCode } from '../lib/code-highlight';

interface Props {
  lang: Lang;
}

export default function InteractiveTerminal({ lang }: Props) {
  const t = getContent(lang).home.terminal;
  const [activeId, setActiveId] = useState<(typeof t.tabs)[number]['id']>('plan');
  const [copied, setCopied] = useState(false);
  const activeTab = t.tabs.find((tab) => tab.id === activeId) ?? t.tabs[0];
  const outputLines = useMemo(() => {
    const occurrences = new Map<string, number>();
    return activeTab.output.split('\n').map((line) => {
      const count = occurrences.get(line) ?? 0;
      occurrences.set(line, count + 1);
      return { line, key: `${activeTab.id}-${count}-${line}` };
    });
  }, [activeTab]);

  async function copyCommand() {
    try {
      await navigator.clipboard.writeText(activeTab.command);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      /* clipboard may be unavailable in insecure contexts */
    }
  }

  function lineClass(line: string) {
    if (line.startsWith('+')) return 'text-[var(--green)]';
    if (line.startsWith('~')) return 'text-[var(--coral)]';
    if (line.startsWith('=') || line.startsWith('-')) return 'text-[var(--lilac)]';
    if (line.startsWith('#')) return 'text-[var(--violet)]';
    if (line.startsWith('Exit code')) return 'text-[var(--coral)] font-semibold';
    return 'text-[#e7e7e7]';
  }

  return (
    <div>
      <div className="neo-card overflow-hidden" style={{ boxShadow: '6px 6px 0 var(--shadow)' }}>
        <div
          className="flex items-center justify-between gap-3 border-b-2 border-line px-3 py-2"
          style={{ background: 'var(--surface-muted)' }}
        >
          <div className="flex items-center gap-2">
            <span
              className="h-3 w-3 rounded-full border-2 border-line bg-[var(--coral)]"
              aria-hidden="true"
            />
            <span
              className="h-3 w-3 rounded-full border-2 border-line bg-[var(--lilac)]"
              aria-hidden="true"
            />
            <span
              className="h-3 w-3 rounded-full border-2 border-line bg-[var(--green)]"
              aria-hidden="true"
            />
            <span className="ml-2 font-mono text-[0.72rem] font-semibold text-ink">{t.title}</span>
          </div>
          <span className="hidden font-mono text-[0.65rem] text-ink-muted sm:block">
            OSDI CLI · v0.1.0
          </span>
        </div>

        <div
          className="flex flex-wrap gap-0 border-b-2 border-line bg-surface"
          role="tablist"
          aria-label={t.tabsLabel}
        >
          {t.tabs.map((tab, index) => {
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
                className={`border-line px-3 py-2 font-mono text-[0.72rem] font-bold transition-colors first:border-l-0 ${
                  index > 0 ? 'border-l-2' : ''
                } ${index < t.tabs.length - 1 ? 'border-r-2' : ''} ${
                  isActive
                    ? 'bg-ink text-paper'
                    : 'bg-surface text-ink hover:bg-[var(--surface-muted)]'
                }`}
              >
                {tab.label}
              </button>
            );
          })}
          <div className="ml-auto flex items-center border-l-2 border-line px-2">
            <button
              type="button"
              onClick={copyCommand}
              className="font-mono text-[0.66rem] font-semibold text-ink-muted transition-colors hover:text-ink"
            >
              {copied ? `✓ ${t.copied}` : t.copy}
            </button>
          </div>
        </div>

        <div
          className="px-4 pt-3 pb-4 font-mono text-[0.76rem] leading-relaxed"
          style={{ background: 'var(--code-bg)', color: 'var(--code-ink)' }}
        >
          <p className="mb-2 text-[0.68rem] text-[#9ca3af]">{activeTab.caption}</p>
          <div className="flex gap-2 overflow-x-auto whitespace-pre">
            <span className="select-none text-[var(--green)]">$</span>
            <HighlightedCode
              code={activeTab.command}
              language="bash"
              className="font-semibold text-[#fafafa]"
            />
          </div>
          <pre className="mt-3 overflow-x-auto whitespace-pre font-mono text-[0.74rem] leading-relaxed">
            {outputLines.map(({ line, key }) => (
              <span key={key} className={`block ${lineClass(line)}`}>
                {line || '\u00a0'}
              </span>
            ))}
          </pre>
        </div>
      </div>
      <p className="mt-3 font-mono text-[0.68rem] leading-relaxed text-ink-muted">{t.footnote}</p>
    </div>
  );
}
