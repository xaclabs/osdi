import { createContext, type ReactNode, useContext } from 'react';
import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { cn } from '../lib/format';

export interface MarkdownContentProps {
  content: string;
  compact?: boolean;
  className?: string;
}

const ALLOWED_URL_SCHEME = /^(?:https?|mailto):/i;
const ALLOWED_IMAGE_SCHEME = /^https?:/i;

function normalizeForSchemeCheck(url: string): string {
  let result = '';
  for (const char of url) {
    const code = char.charCodeAt(0);
    if (code > 0x20 && code !== 0x7f) result += char;
  }
  return result;
}

function sanitizeUrl(url: string): string {
  const trimmed = url.trim();
  if (!trimmed) return '';
  const normalized = normalizeForSchemeCheck(trimmed);
  if (normalized.startsWith('#')) return trimmed;
  if (ALLOWED_URL_SCHEME.test(normalized)) return trimmed;
  return '';
}

function sanitizeImageUrl(src: string | undefined): string {
  if (!src) return '';
  const trimmed = src.trim();
  if (!trimmed) return '';
  if (!ALLOWED_IMAGE_SCHEME.test(normalizeForSchemeCheck(trimmed))) return '';
  return trimmed;
}

const BlockCodeContext = createContext(false);

function MarkdownPre({ children }: { children?: ReactNode }) {
  return (
    <BlockCodeContext.Provider value={true}>
      <pre className="osdi-scroll-thin my-3 overflow-x-auto rounded-[4px] border border-line-soft bg-surface p-3 font-mono text-xs leading-relaxed text-ink first:mt-0 last:mb-0">
        {children}
      </pre>
    </BlockCodeContext.Provider>
  );
}

function MarkdownCode({ className, children }: { className?: string; children?: ReactNode }) {
  const isBlock = useContext(BlockCodeContext);
  if (isBlock) {
    return <code className={cn('font-mono', className)}>{children}</code>;
  }
  return (
    <code className="break-words rounded-[3px] border border-line-soft bg-surface px-1.5 py-0.5 font-mono text-[0.88em] text-ink [overflow-wrap:anywhere]">
      {children}
    </code>
  );
}

function MarkdownLink({
  href,
  title,
  children,
}: {
  href?: string;
  title?: string;
  children?: ReactNode;
}) {
  if (!href) return <span>{children}</span>;
  const className =
    'font-medium text-violet-ink underline decoration-violet/40 underline-offset-2 transition hover:text-coral-ink';
  if (href.startsWith('#')) {
    return (
      <a href={href} title={title} className={className}>
        {children}
      </a>
    );
  }
  return (
    <a href={href} title={title} target="_blank" rel="noreferrer" className={className}>
      {children}
    </a>
  );
}

function MarkdownImage({ src, alt, title }: { src?: string; alt?: string; title?: string }) {
  const safeSrc = sanitizeImageUrl(src);
  if (!safeSrc) return null;
  return (
    <img
      src={safeSrc}
      alt={alt ?? ''}
      title={title}
      loading="lazy"
      className="max-w-full rounded-[4px] border border-line-soft"
    />
  );
}

function MarkdownInput({ type, checked }: { type?: string; checked?: boolean }) {
  if (type !== 'checkbox') return null;
  return (
    <input
      type="checkbox"
      defaultChecked={Boolean(checked)}
      disabled
      readOnly
      className="mr-1.5 h-3.5 w-3.5 translate-y-[0.5px] accent-violet"
    />
  );
}

function createComponents(compact: boolean): Components {
  const h1 = compact ? 'text-sm' : 'text-xl';
  const h2 = compact ? 'text-sm' : 'text-lg';
  const h3 = compact ? 'text-xs' : 'text-base';
  const h4 = compact ? 'text-xs' : 'text-sm';
  const h5 = compact ? 'text-[11px]' : 'text-xs';
  const h6 = compact ? 'text-[10px]' : 'text-[11px]';

  return {
    h1: ({ children }) => (
      <h1
        className={cn(
          'mb-2 mt-4 border-b border-line-soft pb-1.5 font-bold tracking-tight text-ink first:mt-0 last:mb-0',
          h1,
        )}
      >
        {children}
      </h1>
    ),
    h2: ({ children }) => (
      <h2
        className={cn(
          'mb-2 mt-4 border-b border-line-soft pb-1 font-semibold tracking-tight text-ink first:mt-0 last:mb-0',
          h2,
        )}
      >
        {children}
      </h2>
    ),
    h3: ({ children }) => (
      <h3
        className={cn('mb-1.5 mt-3 font-semibold tracking-tight text-ink first:mt-0 last:mb-0', h3)}
      >
        {children}
      </h3>
    ),
    h4: ({ children }) => (
      <h4
        className={cn('mb-1.5 mt-3 font-semibold tracking-tight text-ink first:mt-0 last:mb-0', h4)}
      >
        {children}
      </h4>
    ),
    h5: ({ children }) => (
      <h5
        className={cn('mb-1 mt-2 font-semibold tracking-tight text-ink first:mt-0 last:mb-0', h5)}
      >
        {children}
      </h5>
    ),
    h6: ({ children }) => (
      <h6
        className={cn(
          'mb-1 mt-2 font-semibold uppercase tracking-wider text-muted first:mt-0 last:mb-0',
          h6,
        )}
      >
        {children}
      </h6>
    ),
    p: ({ children }) => (
      <p className="my-2 leading-relaxed first:mt-0 last:mb-0 [overflow-wrap:anywhere]">
        {children}
      </p>
    ),
    ul: ({ className, children }) => (
      <ul
        className={cn(
          'my-2 space-y-1 first:mt-0 last:mb-0',
          className?.includes('contains-task-list')
            ? 'list-none pl-0'
            : 'list-disc pl-5 marker:text-muted',
          className,
        )}
      >
        {children}
      </ul>
    ),
    ol: ({ children }) => (
      <ol className="my-2 list-decimal space-y-1 pl-5 marker:text-muted first:mt-0 last:mb-0">
        {children}
      </ol>
    ),
    li: ({ className, children }) => (
      <li
        className={cn(
          'leading-relaxed [overflow-wrap:anywhere]',
          className?.includes('task-list-item') && 'list-none',
          className,
        )}
      >
        {children}
      </li>
    ),
    input: MarkdownInput,
    code: MarkdownCode,
    pre: MarkdownPre,
    blockquote: ({ children }) => (
      <blockquote className="my-3 border-l-[3px] border-violet bg-surface/60 py-1 pl-3 text-muted first:mt-0 last:mb-0 [&>*:first-child]:mt-0 [&>*:last-child]:mb-0">
        {children}
      </blockquote>
    ),
    table: ({ children }) => (
      <div className="osdi-scroll-thin my-3 overflow-x-auto rounded-[4px] border border-line-soft first:mt-0 last:mb-0">
        <table className="w-full border-collapse text-left text-xs">{children}</table>
      </div>
    ),
    thead: ({ children }) => <thead className="bg-surface-2">{children}</thead>,
    tbody: ({ children }) => <tbody>{children}</tbody>,
    tr: ({ children }) => <tr className="border-b border-line-soft last:border-b-0">{children}</tr>,
    th: ({ children }) => (
      <th className="border-b border-line-soft px-3 py-2 font-semibold text-ink">{children}</th>
    ),
    td: ({ children }) => (
      <td className="border-b border-line-soft px-3 py-2 align-top text-ink [overflow-wrap:anywhere]">
        {children}
      </td>
    ),
    hr: () => <hr className="my-3 border-t border-line-soft" />,
    a: MarkdownLink,
    img: MarkdownImage,
    strong: ({ children }) => <strong className="font-semibold text-ink">{children}</strong>,
    em: ({ children }) => <em className="italic">{children}</em>,
    del: ({ children }) => <del className="text-muted line-through">{children}</del>,
  };
}

const DEFAULT_COMPONENTS = createComponents(false);
const COMPACT_COMPONENTS = createComponents(true);

export function MarkdownContent({ content, compact = false, className }: MarkdownContentProps) {
  return (
    <div
      className={cn(
        'osdi-markdown leading-relaxed text-ink [overflow-wrap:anywhere]',
        compact ? 'text-xs' : 'text-[13px]',
        className,
      )}
    >
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        urlTransform={sanitizeUrl}
        skipHtml
        components={compact ? COMPACT_COMPONENTS : DEFAULT_COMPONENTS}
      >
        {content}
      </ReactMarkdown>
    </div>
  );
}

export function stripMarkdown(input: string): string {
  if (!input) return '';
  let text = input;

  // Fenced code block markers (keep the code content as plain text).
  text = text.replace(/```[^\n]*\n?/g, ' ');
  text = text.replace(/~~~[^\n]*\n?/g, ' ');

  // Images and links -> alt/label text.
  text = text.replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1');
  text = text.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1');

  // Line-level Markdown prefixes.
  text = text.replace(/^\s{0,3}#{1,6}\s+/gm, '');
  text = text.replace(/^\s{0,3}(?:>\s*)+/gm, '');
  text = text.replace(/^\s*[-*+]\s+\[[ xX]\]\s+/gm, '');
  text = text.replace(/^\s*[-*+]\s+/gm, '');
  text = text.replace(/^\s*\d+[.)]\s+/gm, '');
  text = text.replace(/^\s*(?:[-*_]\s*){3,}$/gm, ' ');

  // Inline code and emphasis markers.
  text = text.replace(/`+([^`]*)`+/g, '$1');
  text = text.replace(/~~([^~]+)~~/g, '$1');
  text = text.replace(/\*\*\*([^*]+)\*\*\*/g, '$1');
  text = text.replace(/\*\*([^*]+)\*\*/g, '$1');
  text = text.replace(/__([^_]+)__/g, '$1');
  text = text.replace(/(^|[^\w*])\*([^*\n]+)\*/g, '$1$2');
  text = text.replace(/(^|[^\w_])_([^_\n]+)_(?=$|[^\w])/g, '$1$2');
  text = text.replace(/\\([\\`*_{}[\]()#+\-.!>~])/g, '$1');

  return text.replace(/\s+/g, ' ').trim();
}
