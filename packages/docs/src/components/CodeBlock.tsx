import { Check, Copy } from 'lucide-react';
import { Fragment, type ReactNode, useMemo, useState } from 'react';
import { type CodeLanguage, type Token, tokenizeCode } from '../lib/code-highlight';

export interface CodeBlockProps {
  code: string;
  language: CodeLanguage;
  label?: string;
  copyLabel?: string;
  copiedLabel?: string;
  headerLeft?: ReactNode;
  headerRight?: ReactNode;
  bare?: boolean;
  showLineNumbers?: boolean;
  wrap?: boolean;
  maxHeightClass?: string;
  className?: string;
}

interface LineTokens {
  tokens: Token[];
  start: number;
}

function splitLines(tokens: Token[]): LineTokens[] {
  const lines: LineTokens[] = [{ tokens: [], start: 0 }];
  let offset = 0;
  for (const token of tokens) {
    const parts = token.text.split('\n');
    parts.forEach((part, index) => {
      if (index > 0) {
        offset += 1;
        lines.push({ tokens: [], start: offset });
      }
      if (part) {
        lines[lines.length - 1].tokens.push({ text: part, color: token.color });
        offset += part.length;
      }
    });
  }
  return lines;
}

function renderTokens(tokens: Token[]) {
  let offset = 0;
  return tokens.map((token) => {
    const start = offset;
    offset += token.text.length;
    return token.color ? (
      <span key={start} style={{ color: token.color }}>
        {token.text}
      </span>
    ) : (
      token.text
    );
  });
}

export default function CodeBlock({
  code,
  language,
  label,
  copyLabel,
  copiedLabel,
  headerLeft,
  headerRight,
  bare = false,
  showLineNumbers = false,
  wrap = false,
  maxHeightClass,
  className,
}: CodeBlockProps) {
  const [copied, setCopied] = useState(false);
  const tokens = useMemo(() => tokenizeCode(code, language), [code, language]);

  const hasCopy = Boolean(copyLabel && copiedLabel);
  const hasHeader =
    !bare && Boolean(label || hasCopy || headerLeft !== undefined || headerRight !== undefined);

  async function copy() {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      /* clipboard unavailable */
    }
  }

  const preClass = [
    'bg-[var(--code-bg)] px-3.5 py-3 font-mono leading-[1.65] text-[var(--code-ink)]',
    wrap ? 'whitespace-pre-wrap break-words' : 'whitespace-pre',
    maxHeightClass ? `overflow-auto ${maxHeightClass}` : 'overflow-x-auto',
    bare ? 'text-[0.72rem]' : '',
    bare ? (className ?? '') : '',
  ]
    .filter(Boolean)
    .join(' ');

  const body = showLineNumbers ? (
    <code data-language={language}>
      {splitLines(tokens).map((line, index, lines) => (
        <Fragment key={line.start}>
          <span className="inline-block w-9 shrink-0 select-none pr-3 text-right text-[#9ca3af]">
            {index + 1}
          </span>
          {renderTokens(line.tokens)}
          {index < lines.length - 1 ? '\n' : null}
        </Fragment>
      ))}
    </code>
  ) : (
    <code data-language={language}>{renderTokens(tokens)}</code>
  );

  if (bare) {
    return <pre className={preClass}>{body}</pre>;
  }

  return (
    <div
      className={[
        'overflow-hidden rounded-[4px] border-2 border-line text-[0.72rem]',
        className ?? '',
      ]
        .filter(Boolean)
        .join(' ')}
    >
      {hasHeader && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b-2 border-line bg-[var(--surface-muted)] px-3 py-1.5">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            {headerLeft ??
              (label ? (
                <span className="font-mono text-[0.64rem] font-bold uppercase tracking-[0.1em] text-ink-muted">
                  {label}
                </span>
              ) : null)}
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            {headerRight}
            {hasCopy && (
              <button
                type="button"
                onClick={copy}
                className="inline-flex items-center gap-1 rounded-[3px] border-2 border-line bg-surface px-2 py-0.5 font-mono text-[0.64rem] font-bold text-ink transition-colors hover:bg-[var(--surface-muted)]"
              >
                {copied ? (
                  <Check className="h-3 w-3 text-[var(--green)]" />
                ) : (
                  <Copy className="h-3 w-3" />
                )}
                {copied ? copiedLabel : copyLabel}
              </button>
            )}
          </div>
        </div>
      )}
      <pre className={preClass}>{body}</pre>
    </div>
  );
}
