import { useMemo } from 'react';

export type CodeLanguage = 'json' | 'bash' | 'ts' | 'xml' | 'yaml' | 'markdown' | 'http' | 'plain';

export interface Token {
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
  plain: '#f4f0e6',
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
          tokens.push({ text: `<${tagMatch[1]}`, color: COLORS.punctuation });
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

function tokenizeYamlComment(text: string, tokens: Token[]) {
  const urlPattern = /https?:\/\/[^\s]+/g;
  let lastIndex = 0;

  for (const match of text.matchAll(urlPattern)) {
    const index = match.index ?? 0;
    if (index > lastIndex) {
      tokens.push({ text: text.slice(lastIndex, index), color: COLORS.punctuation });
    }
    tokens.push({ text: match[0], color: COLORS.string });
    lastIndex = index + match[0].length;
  }

  if (lastIndex < text.length) {
    tokens.push({ text: text.slice(lastIndex), color: COLORS.punctuation });
  }
}

function tokenizeYamlValue(value: string, tokens: Token[]) {
  let index = 0;

  while (index < value.length) {
    const char = value[index];
    const rest = value.slice(index);

    if (/\s/.test(char)) {
      let end = index + 1;
      while (end < value.length && /\s/.test(value[end])) end += 1;
      tokens.push({ text: value.slice(index, end) });
      index = end;
      continue;
    }
    if (char === '#' && (index === 0 || /\s/.test(value[index - 1]))) {
      tokenizeYamlComment(rest, tokens);
      return;
    }
    if (char === '"' || char === "'") {
      let end = index + 1;
      while (end < value.length && value[end] !== char) {
        if (value[end] === '\\' && char === '"') end += 1;
        end += 1;
      }
      const sliceEnd = Math.min(end + 1, value.length);
      tokens.push({ text: value.slice(index, sliceEnd), color: COLORS.string });
      index = sliceEnd;
      continue;
    }

    const urlMatch = /^https?:\/\/[^\s,}\]]+/.exec(rest);
    if (urlMatch) {
      tokens.push({ text: urlMatch[0], color: COLORS.string });
      index += urlMatch[0].length;
      continue;
    }
    if ('[]{}'.includes(char) || char === ',') {
      tokens.push({ text: char, color: COLORS.punctuation });
      index += 1;
      continue;
    }

    const wordMatch = /^[^\s,#[\]{}'"]+/.exec(rest);
    if (wordMatch) {
      const word = wordMatch[0];
      if (/^(?:true|false|null|~|yes|no)$/i.test(word)) {
        tokens.push({ text: word, color: COLORS.boolean });
      } else if (/^-?\d+(?:\.\d+)?$/.test(word)) {
        tokens.push({ text: word, color: COLORS.number });
      } else {
        tokens.push({ text: word, color: COLORS.plain });
      }
      index += word.length;
      continue;
    }

    tokens.push({ text: char });
    index += 1;
  }
}

function tokenizeYamlLine(line: string, tokens: Token[]) {
  const indentMatch = /^(\s*)/.exec(line);
  const indent = indentMatch ? indentMatch[0] : '';
  if (indent) tokens.push({ text: indent });
  let rest = line.slice(indent.length);
  if (!rest) return;

  if (rest.startsWith('#')) {
    tokenizeYamlComment(rest, tokens);
    return;
  }

  if (rest.startsWith('-') && (rest.length === 1 || /\s/.test(rest[1]))) {
    tokens.push({ text: '-', color: COLORS.punctuation });
    rest = rest.slice(1);
    const spaceMatch = /^(\s*)/.exec(rest);
    const spaces = spaceMatch ? spaceMatch[0] : '';
    if (spaces) tokens.push({ text: spaces });
    rest = rest.slice(spaces.length);
  }
  if (!rest) return;

  const keyMatch = /^([A-Za-z0-9_][\w./-]*)(\s*:)(?=\s|$)/.exec(rest);
  if (keyMatch) {
    tokens.push({ text: keyMatch[1], color: COLORS.keyword });
    const beforeColon = keyMatch[2].slice(0, -1);
    if (beforeColon) tokens.push({ text: beforeColon });
    tokens.push({ text: ':', color: COLORS.punctuation });
    tokenizeYamlValue(rest.slice(keyMatch[0].length), tokens);
    return;
  }

  tokenizeYamlValue(rest, tokens);
}

function tokenizeYaml(code: string): Token[] {
  const tokens: Token[] = [];
  let index = 0;

  while (index < code.length) {
    const newline = code.indexOf('\n', index);
    const end = newline === -1 ? code.length : newline;
    tokenizeYamlLine(code.slice(index, end), tokens);
    if (newline !== -1) tokens.push({ text: '\n' });
    index = newline === -1 ? end : newline + 1;
  }

  return tokens;
}

function tokenizeMarkdownInline(text: string, tokens: Token[]) {
  let index = 0;

  while (index < text.length) {
    const char = text[index];
    const rest = text.slice(index);

    if (char === '`') {
      const close = text.indexOf('`', index + 1);
      if (close !== -1) {
        tokens.push({ text: text.slice(index, close + 1), color: COLORS.string });
        index = close + 1;
        continue;
      }
    }
    if (char === '!' && text[index + 1] === '[') {
      tokens.push({ text: '!', color: COLORS.punctuation });
      index += 1;
      continue;
    }
    if (char === '[') {
      const linkMatch = /^\[([^\]]*)\]\(([^)\s]+)\)/.exec(rest);
      if (linkMatch) {
        tokens.push({ text: '[', color: COLORS.punctuation });
        if (linkMatch[1]) tokens.push({ text: linkMatch[1], color: COLORS.boolean });
        tokens.push({ text: '](', color: COLORS.punctuation });
        tokens.push({ text: linkMatch[2], color: COLORS.string });
        tokens.push({ text: ')', color: COLORS.punctuation });
        index += linkMatch[0].length;
        continue;
      }
    }
    if (char === '<') {
      const tagMatch = /^<[^>]*>/.exec(rest);
      if (tagMatch) {
        tokens.push(...tokenizeXml(tagMatch[0]));
        index += tagMatch[0].length;
        continue;
      }
    }

    const urlMatch = /^https?:\/\/[^\s)]+/.exec(rest);
    if (urlMatch) {
      tokens.push({ text: urlMatch[0], color: COLORS.string });
      index += urlMatch[0].length;
      continue;
    }
    if (/\s/.test(char)) {
      let end = index + 1;
      while (end < text.length && /\s/.test(text[end])) end += 1;
      tokens.push({ text: text.slice(index, end) });
      index = end;
      continue;
    }
    if (char === '|') {
      tokens.push({ text: char, color: COLORS.punctuation });
      index += 1;
      continue;
    }

    const wordMatch = /^[^`[\]<!|\s]+/.exec(rest);
    if (wordMatch) {
      tokens.push({ text: wordMatch[0] });
      index += wordMatch[0].length;
      continue;
    }

    tokens.push({ text: char });
    index += 1;
  }
}

function tokenizeMarkdownLine(line: string, tokens: Token[]) {
  const indentMatch = /^(\s*)/.exec(line);
  const indent = indentMatch ? indentMatch[0] : '';
  if (indent) tokens.push({ text: indent });
  const rest = line.slice(indent.length);
  if (!rest) return;

  if (/^#{1,6}(?:\s|$)/.test(rest)) {
    tokens.push({ text: rest, color: COLORS.keyword });
    return;
  }

  const listMatch = /^([-*+]|\d+\.)(\s+)(.*)$/.exec(rest);
  if (listMatch) {
    tokens.push({ text: listMatch[1], color: COLORS.boolean });
    tokens.push({ text: listMatch[2] });
    const keyPrefix = /^([A-Za-z0-9_][\w.-]*)(:)(\s+)(.*)$/.exec(listMatch[3]);
    if (keyPrefix) {
      tokens.push({ text: keyPrefix[1], color: COLORS.boolean });
      tokens.push({ text: ':', color: COLORS.punctuation });
      tokens.push({ text: keyPrefix[3] });
      tokenizeMarkdownInline(keyPrefix[4], tokens);
    } else {
      tokenizeMarkdownInline(listMatch[3], tokens);
    }
    return;
  }

  tokenizeMarkdownInline(rest, tokens);
}

function tokenizeMarkdown(code: string): Token[] {
  const tokens: Token[] = [];
  let index = 0;

  while (index < code.length) {
    const newline = code.indexOf('\n', index);
    const end = newline === -1 ? code.length : newline;
    tokenizeMarkdownLine(code.slice(index, end), tokens);
    if (newline !== -1) tokens.push({ text: '\n' });
    index = newline === -1 ? end : newline + 1;
  }

  return tokens;
}

function tokenizeHttpTarget(target: string, tokens: Token[]) {
  let index = 0;

  const originMatch = /^https?:\/\/[^/?#\s]+/.exec(target);
  if (originMatch) {
    tokens.push({ text: originMatch[0], color: COLORS.string });
    index += originMatch[0].length;
  }

  const queryIndex = target.indexOf('?', index);
  const hashIndex = target.indexOf('#', index);
  let pathEnd = target.length;
  if (queryIndex !== -1) pathEnd = Math.min(pathEnd, queryIndex);
  if (hashIndex !== -1) pathEnd = Math.min(pathEnd, hashIndex);

  let cursor = index;
  while (cursor < pathEnd) {
    if (target[cursor] === '/') {
      tokens.push({ text: '/', color: COLORS.punctuation });
      cursor += 1;
      continue;
    }
    let end = cursor + 1;
    while (end < pathEnd && target[end] !== '/') end += 1;
    tokens.push({ text: target.slice(cursor, end), color: COLORS.plain });
    cursor = end;
  }
  index = pathEnd;

  if (index < target.length && target[index] === '?') {
    tokens.push({ text: '?', color: COLORS.punctuation });
    index += 1;
    while (index < target.length && target[index] !== '#') {
      if (target[index] === '&') {
        tokens.push({ text: '&', color: COLORS.punctuation });
        index += 1;
        continue;
      }
      const equalsIndex = target.indexOf('=', index);
      const ampIndex = target.indexOf('&', index);
      const hashAt = target.indexOf('#', index);
      let pairEnd = target.length;
      if (ampIndex !== -1) pairEnd = Math.min(pairEnd, ampIndex);
      if (hashAt !== -1) pairEnd = Math.min(pairEnd, hashAt);
      if (equalsIndex !== -1 && equalsIndex < pairEnd) {
        if (equalsIndex > index) {
          tokens.push({ text: target.slice(index, equalsIndex), color: COLORS.boolean });
        }
        tokens.push({ text: '=', color: COLORS.punctuation });
        if (equalsIndex + 1 < pairEnd) {
          tokens.push({ text: target.slice(equalsIndex + 1, pairEnd), color: COLORS.string });
        }
        index = pairEnd;
      } else {
        tokens.push({ text: target.slice(index, pairEnd), color: COLORS.boolean });
        index = pairEnd;
      }
    }
  }

  if (index < target.length && target[index] === '#') {
    tokens.push({ text: '#', color: COLORS.punctuation });
    if (index + 1 < target.length) {
      tokens.push({ text: target.slice(index + 1), color: COLORS.plain });
    }
    index = target.length;
  }
  if (index < target.length) {
    tokens.push({ text: target.slice(index), color: COLORS.plain });
  }
}

function tokenizeHttpLine(line: string, tokens: Token[]) {
  const indentMatch = /^(\s*)/.exec(line);
  const indent = indentMatch ? indentMatch[0] : '';
  if (indent) tokens.push({ text: indent });
  let rest = line.slice(indent.length);
  if (!rest) return;

  const methodMatch = /^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\b/.exec(rest);
  if (methodMatch) {
    tokens.push({ text: methodMatch[0], color: COLORS.keyword });
    rest = rest.slice(methodMatch[0].length);
    const spaceMatch = /^(\s+)/.exec(rest);
    if (spaceMatch) {
      tokens.push({ text: spaceMatch[0] });
      rest = rest.slice(spaceMatch[0].length);
    }
  }
  if (!rest) return;

  const targetMatch = /^(\S+)/.exec(rest);
  if (targetMatch) {
    tokenizeHttpTarget(targetMatch[0], tokens);
    rest = rest.slice(targetMatch[0].length);
  }
  if (rest) tokens.push({ text: rest });
}

function tokenizeHttp(code: string): Token[] {
  const tokens: Token[] = [];
  let index = 0;

  while (index < code.length) {
    const newline = code.indexOf('\n', index);
    const end = newline === -1 ? code.length : newline;
    tokenizeHttpLine(code.slice(index, end), tokens);
    if (newline !== -1) tokens.push({ text: '\n' });
    index = newline === -1 ? end : newline + 1;
  }

  return tokens;
}

function tokenizePlain(code: string): Token[] {
  return code ? [{ text: code }] : [];
}

export function tokenizeCode(code: string, language: CodeLanguage): Token[] {
  switch (language) {
    case 'json':
      return tokenizeJson(code);
    case 'bash':
      return tokenizeBash(code);
    case 'ts':
      return tokenizeTs(code);
    case 'xml':
      return tokenizeXml(code);
    case 'yaml':
      return tokenizeYaml(code);
    case 'markdown':
      return tokenizeMarkdown(code);
    case 'http':
      return tokenizeHttp(code);
    case 'plain':
      return tokenizePlain(code);
    default:
      return tokenizePlain(code);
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
    return tokenizeCode(code, language).map((token) => {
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
