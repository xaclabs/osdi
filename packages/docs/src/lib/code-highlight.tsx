import { useMemo } from 'react';

export type CodeLanguage = 'json' | 'bash' | 'ts' | 'xml';

interface Token {
  text: string;
  color?: string;
}

const COLORS = {
  keyword: '#a78bfa',
  string: '#4ade80',
  number: '#fb923c',
  boolean: '#38bdf8',
  punctuation: '#9ca3af',
  function: '#38bdf8',
  property: '#fb923c',
  flag: '#38bdf8',
  tag: '#a78bfa',
  attribute: '#38bdf8',
} as const;

const TS_KEYWORDS = new Set([
  'const',
  'let',
  'var',
  'await',
  'async',
  'return',
  'function',
  'if',
  'else',
  'for',
  'of',
  'in',
  'new',
  'true',
  'false',
  'null',
  'import',
  'from',
  'export',
  'type',
  'interface',
]);

const TS_FUNCTIONS = new Set(['fetch', 'json', 'text', 'log']);

function tokenizeJson(code: string): Token[] {
  const tokens: Token[] = [];
  const pattern =
    /("(?:\\.|[^"\\])*")|(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)|\b(true|false|null)\b|([{}[\],:])/g;
  let lastIndex = 0;

  for (const match of code.matchAll(pattern)) {
    const index = match.index ?? 0;
    if (index > lastIndex) tokens.push({ text: code.slice(lastIndex, index) });
    const [text, stringValue, numberValue, booleanValue, punctuationValue] = match;
    if (stringValue) {
      const rest = code.slice(index + text.length);
      tokens.push({
        text,
        color: /^\s*:/.test(rest) ? COLORS.keyword : COLORS.string,
      });
    } else if (numberValue) {
      tokens.push({ text, color: COLORS.number });
    } else if (booleanValue) {
      tokens.push({ text, color: COLORS.boolean });
    } else if (punctuationValue) {
      tokens.push({ text, color: COLORS.punctuation });
    } else {
      tokens.push({ text });
    }
    lastIndex = index + text.length;
  }

  if (lastIndex < code.length) tokens.push({ text: code.slice(lastIndex) });
  return tokens;
}

function tokenizeBash(code: string): Token[] {
  const tokens: Token[] = [];
  let index = 0;
  let atCommandStart = true;

  while (index < code.length) {
    const char = code[index];
    const rest = code.slice(index);

    if (char === '\n') {
      tokens.push({ text: char });
      index += 1;
      atCommandStart = true;
      continue;
    }
    if (char === ' ' || char === '\t') {
      tokens.push({ text: char });
      index += 1;
      continue;
    }
    if (atCommandStart && char === '$') {
      tokens.push({ text: char, color: COLORS.punctuation });
      index += 1;
      continue;
    }
    if (atCommandStart && char === '#') {
      const newline = code.indexOf('\n', index);
      const end = newline === -1 ? code.length : newline;
      tokens.push({ text: code.slice(index, end), color: COLORS.punctuation });
      index = end;
      continue;
    }
    if (char === '"' || char === "'") {
      let end = index + 1;
      while (end < code.length && code[end] !== char) {
        if (code[end] === '\\' && char === '"') end += 1;
        end += 1;
      }
      const sliceEnd = Math.min(end + 1, code.length);
      tokens.push({ text: code.slice(index, sliceEnd), color: COLORS.string });
      index = sliceEnd;
      atCommandStart = false;
      continue;
    }
    if (char === '|' || char === ';' || code.startsWith('&&', index)) {
      const operator = code.startsWith('&&', index) ? '&&' : char;
      tokens.push({ text: operator, color: COLORS.punctuation });
      index += operator.length;
      atCommandStart = true;
      continue;
    }

    const urlMatch = /^https?:\/\/[^\s"'`]+/.exec(rest);
    if (urlMatch) {
      tokens.push({ text: urlMatch[0], color: COLORS.string });
      index += urlMatch[0].length;
      atCommandStart = false;
      continue;
    }

    if (char === '-' && (code[index + 1] === '-' || /[A-Za-z]/.test(code[index + 1] ?? ''))) {
      const flagMatch = /^--?[A-Za-z0-9][\w-]*/.exec(rest);
      if (flagMatch) {
        tokens.push({ text: flagMatch[0], color: COLORS.flag });
        index += flagMatch[0].length;
        atCommandStart = false;
        continue;
      }
    }

    const wordMatch = /^[^\s"'`|;&]+/.exec(rest);
    if (wordMatch) {
      const word = wordMatch[0];
      if (atCommandStart) {
        tokens.push({ text: word, color: COLORS.keyword });
        atCommandStart = false;
      } else {
        tokens.push({ text: word });
      }
      index += word.length;
      continue;
    }

    tokens.push({ text: char });
    index += 1;
  }

  return tokens;
}

function tokenizeTs(code: string): Token[] {
  const tokens: Token[] = [];
  let index = 0;

  while (index < code.length) {
    const char = code[index];
    const rest = code.slice(index);

    if (/\s/.test(char)) {
      tokens.push({ text: char });
      index += 1;
      continue;
    }
    if (char === '/' && code[index + 1] === '/') {
      const newline = code.indexOf('\n', index);
      const end = newline === -1 ? code.length : newline;
      tokens.push({ text: code.slice(index, end), color: COLORS.punctuation });
      index = end;
      continue;
    }
    if (char === '"' || char === "'" || char === '`') {
      let end = index + 1;
      while (end < code.length && code[end] !== char) {
        if (code[end] === '\\') end += 1;
        end += 1;
      }
      const sliceEnd = Math.min(end + 1, code.length);
      tokens.push({ text: code.slice(index, sliceEnd), color: COLORS.string });
      index = sliceEnd;
      continue;
    }
    if (/[0-9]/.test(char)) {
      const numberMatch = /^\d+(?:\.\d+)?/.exec(rest);
      if (numberMatch) {
        tokens.push({ text: numberMatch[0], color: COLORS.number });
        index += numberMatch[0].length;
        continue;
      }
    }
    if (/[A-Za-z_$]/.test(char)) {
      const wordMatch = /^[A-Za-z_$][\w$]*/.exec(rest);
      if (wordMatch) {
        const word = wordMatch[0];
        const trailing = code.slice(index + word.length);
        if (TS_KEYWORDS.has(word)) {
          tokens.push({ text: word, color: COLORS.keyword });
        } else if (TS_FUNCTIONS.has(word)) {
          tokens.push({ text: word, color: COLORS.function });
        } else if (/^\s*:/.test(trailing)) {
          tokens.push({ text: word, color: COLORS.property });
        } else {
          tokens.push({ text: word });
        }
        index += word.length;
        continue;
      }
    }

    tokens.push({ text: char, color: COLORS.punctuation });
    index += 1;
  }

  return tokens;
}

function tokenizeXml(code: string): Token[] {
  const tokens: Token[] = [];
  let index = 0;
  let insideTag = false;

  while (index < code.length) {
    const char = code[index];
    const rest = code.slice(index);

    if (code.startsWith('<!--', index)) {
      const commentEnd = code.indexOf('-->', index + 4);
      const end = commentEnd === -1 ? code.length : commentEnd + 3;
      tokens.push({ text: code.slice(index, end), color: COLORS.punctuation });
      index = end;
      continue;
    }

    if (!insideTag) {
      if (char === '<') {
        const tagMatch = /^<(\/?|\?)([A-Za-z][\w:.-]*)?/.exec(rest);
        if (tagMatch) {
          tokens.push({ text: tagMatch[1], color: COLORS.punctuation });
          if (tagMatch[2]) tokens.push({ text: tagMatch[2], color: COLORS.tag });
          index += tagMatch[0].length;
          insideTag = true;
          continue;
        }
      }
      const nextTag = code.indexOf('<', index + 1);
      const end = nextTag === -1 ? code.length : nextTag;
      tokens.push({ text: code.slice(index, end) });
      index = end;
      continue;
    }

    if (code.startsWith('/>', index) || code.startsWith('?>', index) || char === '>') {
      const closing = code.startsWith('/>', index)
        ? '/>'
        : code.startsWith('?>', index)
          ? '?>'
          : '>';
      tokens.push({ text: closing, color: COLORS.punctuation });
      index += closing.length;
      insideTag = false;
      continue;
    }
    if (char === '"' || char === "'") {
      let end = index + 1;
      while (end < code.length && code[end] !== char) {
        if (code[end] === '\\') end += 1;
        end += 1;
      }
      const sliceEnd = Math.min(end + 1, code.length);
      tokens.push({ text: code.slice(index, sliceEnd), color: COLORS.string });
      index = sliceEnd;
      continue;
    }
    if (/\s/.test(char)) {
      tokens.push({ text: char });
      index += 1;
      continue;
    }
    if (char === '=') {
      tokens.push({ text: char, color: COLORS.punctuation });
      index += 1;
      continue;
    }

    const nameMatch = /^[A-Za-z_:][\w:.-]*/.exec(rest);
    if (nameMatch) {
      tokens.push({ text: nameMatch[0], color: COLORS.attribute });
      index += nameMatch[0].length;
      continue;
    }

    tokens.push({ text: char });
    index += 1;
  }

  return tokens;
}

function tokenize(code: string, language: CodeLanguage): Token[] {
  switch (language) {
    case 'json':
      return tokenizeJson(code);
    case 'bash':
      return tokenizeBash(code);
    case 'ts':
      return tokenizeTs(code);
    case 'xml':
      return tokenizeXml(code);
  }
}

interface HighlightedCodeProps {
  code: string;
  language: CodeLanguage;
  className?: string;
}

export function HighlightedCode({ code, language, className }: HighlightedCodeProps) {
  const tokens = useMemo(() => {
    let offset = 0;
    return tokenize(code, language).map((token) => {
      const start = offset;
      offset += token.text.length;
      return { ...token, start };
    });
  }, [code, language]);

  return (
    <code className={className} data-language={language}>
      {tokens.map((token) =>
        token.color ? (
          <span key={token.start} style={{ color: token.color }}>
            {token.text}
          </span>
        ) : (
          token.text
        ),
      )}
    </code>
  );
}

export default HighlightedCode;
