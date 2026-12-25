import { type KeyboardEvent, useEffect, useMemo, useState } from 'react';
import { getContent, type Lang } from '../i18n/content';

export interface ApiPlaygroundParam {
  name: string;
  in: 'path' | 'query';
  required: boolean;
  type: string;
  description: string;
  enum?: string[];
  default?: string;
  example?: string;
  placeholder?: string;
  initialValue?: string;
}

interface Props {
  lang: Lang;
  method: string;
  path: string;
  params: ApiPlaygroundParam[];
  responseTypes?: string[];
}

interface Result {
  status: number;
  statusText: string;
  ok: boolean;
  durationMs: number;
  contentType: string;
  body: string;
}

type CodeTab = 'curl' | 'fetch' | 'cli';
type ApiTab = 'params' | 'examples' | 'response';

const OPEN_BASE = 'https://osdi.xaclabs.dev';
const LOCAL_BASE = 'http://localhost:8787';
const TAB_ORDER: ApiTab[] = ['params', 'examples', 'response'];

function normalizeBase(value: string): string {
  return value.trim().replace(/\/+$/, '');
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

function paramInputType(type: string): string {
  const normalized = type.toLowerCase();
  if (normalized.includes('int') || normalized.includes('number')) return 'numeric';
  return 'text';
}

export default function ApiPlayground({ lang, method, path, params, responseTypes = [] }: Props) {
  const t = getContent(lang).reference.apiPlayground;
  const pathParams = useMemo(() => params.filter((param) => param.in === 'path'), [params]);
  const queryParams = useMemo(() => params.filter((param) => param.in === 'query'), [params]);

  const [baseUrl, setBaseUrl] = useState(OPEN_BASE);
  const [baseFromQuery, setBaseFromQuery] = useState(false);
  const [pathValues, setPathValues] = useState<Record<string, string>>(() => {
    const initial: Record<string, string> = {};
    for (const param of pathParams) initial[param.name] = param.initialValue ?? '';
    return initial;
  });
  const [queryValues, setQueryValues] = useState<Record<string, string>>(() => {
    const initial: Record<string, string> = {};
    for (const param of queryParams) initial[param.name] = param.initialValue ?? '';
    return initial;
  });
  const [activeTab, setActiveTab] = useState<ApiTab>('params');
  const [codeTab, setCodeTab] = useState<CodeTab>('curl');
  const [copied, setCopied] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<Result | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [svgView, setSvgView] = useState<'preview' | 'raw'>('preview');

  useEffect(() => {
    try {
      const incoming = new URLSearchParams(window.location.search).get('base');
      if (!incoming) return;
      const cleaned = normalizeBase(incoming);
      if (!/^https?:\/\//i.test(cleaned)) return;
      setBaseUrl(cleaned);
      setBaseFromQuery(true);
    } catch {
      /* ignore malformed URLs */
    }
  }, []);

  const activeBase = normalizeBase(baseUrl) || OPEN_BASE;

  const resolvedPath = useMemo(
    () =>
      path.replace(/\{([^}]+)\}/g, (_match, name: string) => {
        const value = pathValues[name]?.trim();
        return value ? encodeURIComponent(value) : `{${name}}`;
      }),
    [path, pathValues],
  );

  const queryString = useMemo(() => {
    const parts: string[] = [];
    for (const param of queryParams) {
      const value = queryValues[param.name]?.trim();
      if (!value) continue;
      parts.push(`${encodeURIComponent(param.name)}=${encodeURIComponent(value)}`);
    }
    return parts.join('&');
  }, [queryParams, queryValues]);

  const requestUrl = `${activeBase}${resolvedPath}${queryString ? `?${queryString}` : ''}`;
  const expectsSvg =
    responseTypes.some((type) => type.toLowerCase().includes('svg')) ||
    path.toLowerCase().endsWith('.svg');

  const cliExample = useMemo(() => {
    const endpointFlag = activeBase !== OPEN_BASE ? ` --endpoint ${quoteCli(activeBase)}` : '';
    const query = (name: string) => queryValues[name]?.trim() ?? '';
    const withOrg = query('org') ? ` --org ${quoteCli(query('org'))}` : '';
    const flags = (names: string[], mapping: Record<string, string> = {}) => {
      const chunks: string[] = [];
      for (const name of names) {
        const value = query(name);
        if (!value) continue;
        const flag = mapping[name] ?? name;
        chunks.push(`--${flag} ${quoteCli(value)}`);
      }
      return chunks.length ? ` ${chunks.join(' ')}` : '';
    };

    if (path === '/api/v1/threads') {
      const base = `osdi search ${quoteCli(query('q') || '<query>')}${withOrg}${flags([
        'repo',
        'kind',
        'source',
        'state',
        'label',
        'author',
        'since',
        'limit',
        'offset',
      ])} --format md`;
      return `${base}${endpointFlag}`;
    }
    if (path === '/api/v1/context') {
      return `osdi context ${quoteCli(query('uri') || '<uri>')} --format md${endpointFlag}`;
    }
    if (path === '/api/v1/triage') {
      return `osdi triage${withOrg}${flags(['repo', 'since', 'limit', 'unanswered'])} --format md${endpointFlag}`;
    }
    if (path === '/api/v1/events') {
      return `osdi events${withOrg}${flags(['type', 'since', 'limit', 'offset'])} --format md${endpointFlag}`;
    }
    if (path === '/api/v1/contributors') {
      return `osdi contributors${withOrg}${flags(['q', 'limit', 'offset'], { q: 'search' })} --format md${endpointFlag}`;
    }
    if (path === '/api/v1/contributors/{login}' || path === '/c/{login}/proof.json') {
      const login = pathValues.login?.trim() || '<login>';
      return `osdi contributor ${quoteCli(login)}${withOrg} --format md${endpointFlag}`;
    }
    if (path === '/api/v1/orgs/{org}') {
      const org = pathValues.org?.trim() || '<org>';
      return `osdi org ${quoteCli(org)} info --format md${endpointFlag}`;
    }
    if (
      path === '/api/v1/health' ||
      path === '/api/v1/meta' ||
      path === '/.well-known/osdi-pubkey.json'
    ) {
      return `osdi health --format md${endpointFlag || ` --endpoint ${quoteCli(activeBase)}`}`;
    }
    return `osdi contributor ${quoteCli(pathValues.login?.trim() || '<login>')} --format md${endpointFlag}`;
  }, [activeBase, path, pathValues, queryValues]);

  const snippets: Record<CodeTab, string> = useMemo(() => {
    const escapedUrl = requestUrl.replace(/"/g, '\\"');
    const curl = `curl -sS -X ${method} "${escapedUrl}"`;
    const fetchBody = expectsSvg
      ? `const res = await fetch("${escapedUrl}", { method: "${method}" });\nconst svg = await res.text();\nconsole.log(svg);`
      : `const res = await fetch("${escapedUrl}", { method: "${method}" });\nconst data = await res.json();\nconsole.log(data);`;
    return {
      curl,
      fetch: fetchBody,
      cli: cliExample,
    };
  }, [cliExample, expectsSvg, method, requestUrl]);

  async function copyText(text: string, key: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(key);
      window.setTimeout(() => setCopied((current) => (current === key ? null : current)), 1600);
    } catch {
      /* clipboard unavailable */
    }
  }

  async function sendRequest() {
    setActiveTab('response');
    setLoading(true);
    setError(null);
    const started = performance.now();
    try {
      const response = await fetch(requestUrl, { method, cache: 'no-store' });
      const contentType = response.headers.get('content-type') ?? '';
      const raw = await response.text();
      let formatted = raw;
      if (contentType.includes('json') || looksLikeJson(raw)) {
        try {
          formatted = JSON.stringify(JSON.parse(raw), null, 2);
        } catch {
          formatted = raw;
        }
      }
      if (formatted.length > 60000) formatted = `${formatted.slice(0, 60000)}\n…`;
      setResult({
        status: response.status,
        statusText: response.statusText,
        ok: response.ok,
        durationMs: Math.round(performance.now() - started),
        contentType,
        body: formatted,
      });
      setSvgView('preview');
    } catch {
      setResult(null);
      setError(t.error);
    } finally {
      setLoading(false);
    }
  }

  function handleTabKeyDown(event: KeyboardEvent<HTMLButtonElement>, current: ApiTab) {
    const index = TAB_ORDER.indexOf(current);
    let nextIndex = index;
    if (event.key === 'ArrowRight') nextIndex = (index + 1) % TAB_ORDER.length;
    else if (event.key === 'ArrowLeft')
      nextIndex = (index - 1 + TAB_ORDER.length) % TAB_ORDER.length;
    else if (event.key === 'Home') nextIndex = 0;
    else if (event.key === 'End') nextIndex = TAB_ORDER.length - 1;
    else return;
    event.preventDefault();
    const next = TAB_ORDER[nextIndex];
    setActiveTab(next);
    document.getElementById(`api-tab-${next}`)?.focus();
  }

  function renderParamField(param: ApiPlaygroundParam, zone: 'path' | 'query') {
    const values = zone === 'path' ? pathValues : queryValues;
    const setValues = zone === 'path' ? setPathValues : setQueryValues;
    const value = values[param.name] ?? '';
    const id = `api-${zone}-${param.name}`;
    const inputType = paramInputType(param.type);
    return (
      <label
        key={`${zone}-${param.name}`}
        htmlFor={id}
        className="block min-w-0 rounded-[4px] border-2 border-line bg-[var(--surface-muted)] p-3"
      >
        <span className="flex flex-wrap items-center gap-1.5">
          <span className="break-all font-mono text-[0.74rem] font-bold text-ink">
            {param.name}
          </span>
          <span className="rounded-[3px] border border-line bg-surface px-1.5 py-0.5 font-mono text-[0.6rem] font-semibold text-ink-muted">
            {param.type}
          </span>
          {param.required ? (
            <span className="font-mono text-[0.6rem] font-bold uppercase tracking-[0.08em] text-[var(--coral)]">
              {t.required}
            </span>
          ) : (
            <span className="font-mono text-[0.6rem] uppercase tracking-[0.08em] text-ink-muted">
              {t.optional}
            </span>
          )}
        </span>
        {param.description && (
          <span className="mt-1 block text-xs leading-snug text-ink-muted">
            {param.description}
          </span>
        )}
        {param.enum?.length ? (
          <select
            id={id}
            className="neo-input mt-2"
            value={value}
            onChange={(event) =>
              setValues((prev) => ({ ...prev, [param.name]: event.target.value }))
            }
          >
            {!param.required && <option value="">{t.optional}</option>}
            {param.enum.map((option) => (
              <option key={option} value={option}>
                {option}
              </option>
            ))}
          </select>
        ) : (
          <input
            id={id}
            type="text"
            inputMode={inputType === 'numeric' ? 'decimal' : undefined}
            className="neo-input mt-2"
            value={value}
            placeholder={param.placeholder ?? param.example ?? ''}
            onChange={(event) =>
              setValues((prev) => ({ ...prev, [param.name]: event.target.value }))
            }
            spellCheck={false}
            autoComplete="off"
          />
        )}
        {(param.default !== undefined || param.example) && (
          <span className="mt-1.5 block font-mono text-[0.62rem] text-ink-muted">
            {param.default !== undefined
              ? `${t.defaultLabel}: ${param.default}`
              : param.example
                ? `e.g. ${param.example}`
                : ''}
          </span>
        )}
      </label>
    );
  }

  const isSvgResult =
    result !== null &&
    (result.contentType.toLowerCase().includes('svg') || /^\s*<svg[\s>]/i.test(result.body));

  const tabs: Array<{ id: ApiTab; label: string }> = [
    { id: 'params', label: t.tabParams },
    { id: 'examples', label: t.tabExamples },
    { id: 'response', label: t.tabResponse },
  ];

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
        <span className="neo-chip max-w-full whitespace-normal break-all bg-[var(--violet)] !text-[#0d0d0d]">
          {method} {path}
        </span>
      </div>

      <div className="space-y-4 p-4 sm:p-5">
        <div className="min-w-0 rounded-[4px] border-2 border-line bg-[var(--surface-muted)] p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label htmlFor="api-playground-base" className="neo-label">
              {t.baseLabel}
            </label>
            <div className="flex flex-wrap gap-1.5">
              <button
                type="button"
                onClick={() => {
                  setBaseUrl(OPEN_BASE);
                  setBaseFromQuery(false);
                }}
                className={`rounded-[3px] border-2 border-line px-2 py-0.5 font-mono text-[0.62rem] font-semibold transition-colors ${
                  activeBase === OPEN_BASE
                    ? 'bg-ink text-paper'
                    : 'bg-surface hover:bg-[var(--surface-muted)]'
                }`}
                aria-pressed={activeBase === OPEN_BASE}
              >
                {t.presetOpen}
              </button>
              <button
                type="button"
                onClick={() => {
                  setBaseUrl(LOCAL_BASE);
                  setBaseFromQuery(false);
                }}
                className={`rounded-[3px] border-2 border-line px-2 py-0.5 font-mono text-[0.62rem] font-semibold transition-colors ${
                  activeBase === LOCAL_BASE
                    ? 'bg-ink text-paper'
                    : 'bg-surface hover:bg-[var(--surface-muted)]'
                }`}
                aria-pressed={activeBase === LOCAL_BASE}
              >
                {t.presetLocal}
              </button>
            </div>
          </div>
          <div className="mt-2 flex min-w-0 flex-wrap items-center gap-2">
            <input
              id="api-playground-base"
              type="url"
              className="neo-input min-w-0 flex-1 basis-[220px]"
              value={baseUrl}
              onChange={(event) => {
                setBaseUrl(event.target.value);
                setBaseFromQuery(false);
              }}
              placeholder={t.customLabel}
              spellCheck={false}
              autoComplete="off"
            />
            <button
              type="button"
              onClick={sendRequest}
              disabled={loading}
              className="neo-btn neo-btn-primary shrink-0"
            >
              {loading ? t.sending : t.send}
            </button>
          </div>
          {baseFromQuery && (
            <p className="mt-2 inline-flex items-center gap-1.5 rounded-[3px] border-2 border-line bg-[var(--green)] px-2 py-0.5 font-mono text-[0.62rem] font-bold text-[#0d0d0d]">
              ✓ {t.baseFromQuery}
            </p>
          )}
          <div className="mt-3 flex min-w-0 flex-wrap items-center gap-2">
            <span className="neo-label shrink-0">{t.requestUrl}</span>
            <code className="min-w-0 flex-1 basis-[220px] overflow-x-auto whitespace-pre rounded-[3px] border-2 border-line bg-surface px-2.5 py-1.5 font-mono text-[0.68rem] text-ink">
              {method} {requestUrl}
            </code>
          </div>
        </div>

        <div>
          <div
            role="tablist"
            aria-label={t.title}
            className="flex flex-wrap gap-1.5 border-b-2 border-line pb-2"
          >
            {tabs.map((tab) => {
              const active = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  id={`api-tab-${tab.id}`}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  aria-controls={`api-panel-${tab.id}`}
                  tabIndex={active ? 0 : -1}
                  onClick={() => setActiveTab(tab.id)}
                  onKeyDown={(event) => handleTabKeyDown(event, tab.id)}
                  className={`inline-flex items-center gap-1.5 rounded-[3px] border-2 border-line px-3 py-1.5 font-mono text-xs font-bold transition-colors ${
                    active
                      ? 'bg-ink text-paper'
                      : 'bg-surface text-ink hover:bg-[var(--surface-muted)]'
                  }`}
                >
                  <span>{tab.label}</span>
                  {tab.id === 'params' && params.length > 0 && (
                    <span
                      className={`rounded-[3px] border border-line px-1.5 py-[1px] font-mono text-[0.58rem] font-bold leading-none ${
                        active ? 'bg-surface text-ink' : 'bg-[var(--surface-muted)] text-ink-muted'
                      }`}
                    >
                      {params.length}
                    </span>
                  )}
                  {tab.id === 'response' && result && (
                    <span
                      className={`rounded-[3px] border border-line px-1.5 py-[1px] font-mono text-[0.58rem] font-bold leading-none text-[#0d0d0d] ${
                        result.ok ? 'bg-[var(--green)]' : 'bg-[var(--coral)]'
                      }`}
                    >
                      {result.status}
                    </span>
                  )}
                  {tab.id === 'response' && error && !result && (
                    <span className="h-2 w-2 rounded-full bg-[var(--coral)]" aria-hidden="true" />
                  )}
                </button>
              );
            })}
          </div>

          <div
            id="api-panel-params"
            role="tabpanel"
            aria-labelledby="api-tab-params"
            hidden={activeTab !== 'params'}
            className="min-w-0 pt-4"
          >
            {params.length > 0 ? (
              <div className="space-y-5">
                {pathParams.length > 0 && (
                  <div>
                    <p className="neo-label">{t.pathParamsLabel}</p>
                    <div className="mt-2 grid gap-4 md:grid-cols-2">
                      {pathParams.map((param) => renderParamField(param, 'path'))}
                    </div>
                  </div>
                )}
                {queryParams.length > 0 && (
                  <div>
                    <p className="neo-label">{t.queryParamsLabel}</p>
                    <div className="mt-2 grid gap-4 md:grid-cols-2">
                      {queryParams.map((param) => renderParamField(param, 'query'))}
                    </div>
                  </div>
                )}
              </div>
            ) : (
              <p className="rounded-[4px] border-2 border-dashed border-line bg-[var(--surface-muted)] px-3.5 py-4 text-xs text-ink-muted">
                {t.noParams}
              </p>
            )}
          </div>

          <div
            id="api-panel-examples"
            role="tabpanel"
            aria-labelledby="api-tab-examples"
            hidden={activeTab !== 'examples'}
            className="min-w-0 pt-4"
          >
            <div className="min-w-0 overflow-hidden rounded-[4px] border-2 border-line">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b-2 border-line bg-[var(--surface-muted)] px-3 py-2">
                <fieldset
                  className="flex min-w-0 flex-wrap items-center gap-1.5"
                  aria-label={t.examplesLabel}
                >
                  {(
                    [
                      ['curl', t.tabCurl],
                      ['fetch', t.tabFetch],
                      ['cli', t.tabCli],
                    ] as Array<[CodeTab, string]>
                  ).map(([id, label]) => (
                    <button
                      key={id}
                      type="button"
                      onClick={() => setCodeTab(id)}
                      className={`rounded-[3px] border-2 border-line px-2 py-0.5 font-mono text-[0.64rem] font-bold transition-colors ${
                        codeTab === id
                          ? 'bg-ink text-paper'
                          : 'bg-surface text-ink hover:bg-[var(--surface-muted)]'
                      }`}
                      aria-pressed={codeTab === id}
                    >
                      {label}
                    </button>
                  ))}
                </fieldset>
                <button
                  type="button"
                  onClick={() => copyText(snippets[codeTab], 'snippet')}
                  className="rounded-[3px] border-2 border-line bg-surface px-2 py-0.5 font-mono text-[0.64rem] font-bold hover:bg-[var(--surface-muted)]"
                >
                  {copied === 'snippet' ? `✓ ${t.copied}` : t.copy}
                </button>
              </div>
              <pre className="max-h-[360px] overflow-auto bg-[var(--code-bg)] px-3.5 py-3 font-mono text-[0.72rem] leading-[1.65] text-[var(--code-ink)]">
                {snippets[codeTab]}
              </pre>
            </div>
          </div>

          <div
            id="api-panel-response"
            role="tabpanel"
            aria-labelledby="api-tab-response"
            hidden={activeTab !== 'response'}
            className="min-w-0 pt-4"
          >
            <div className="min-w-0 overflow-hidden rounded-[4px] border-2 border-line">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b-2 border-line bg-[var(--surface-muted)] px-3 py-2">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="neo-label">{t.response}</span>
                  {result && (
                    <>
                      <span
                        className={`rounded-[3px] border-2 border-line px-1.5 py-0.5 font-mono text-[0.64rem] font-bold text-[#0d0d0d] ${
                          result.ok ? 'bg-[var(--green)]' : 'bg-[var(--coral)]'
                        }`}
                      >
                        {result.status} {result.statusText}
                      </span>
                      <span className="font-mono text-[0.64rem] text-ink-muted">
                        {result.durationMs} ms
                      </span>
                    </>
                  )}
                  {isSvgResult && (
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => setSvgView('preview')}
                        className={`rounded-[3px] border-2 border-line px-2 py-0.5 font-mono text-[0.62rem] font-bold ${
                          svgView === 'preview' ? 'bg-ink text-paper' : 'bg-surface'
                        }`}
                        aria-pressed={svgView === 'preview'}
                      >
                        {t.preview}
                      </button>
                      <button
                        type="button"
                        onClick={() => setSvgView('raw')}
                        className={`rounded-[3px] border-2 border-line px-2 py-0.5 font-mono text-[0.62rem] font-bold ${
                          svgView === 'raw' ? 'bg-ink text-paper' : 'bg-surface'
                        }`}
                        aria-pressed={svgView === 'raw'}
                      >
                        {t.raw}
                      </button>
                    </div>
                  )}
                </div>
                {result && (
                  <button
                    type="button"
                    onClick={() => copyText(result.body, 'response')}
                    className="rounded-[3px] border-2 border-line bg-surface px-2 py-0.5 font-mono text-[0.64rem] font-bold hover:bg-[var(--surface-muted)]"
                  >
                    {copied === 'response' ? `✓ ${t.copied}` : t.copy}
                  </button>
                )}
              </div>
              <div
                className="min-h-[140px]"
                style={{ background: 'var(--code-bg)', color: 'var(--code-ink)' }}
              >
                {error ? (
                  <p className="px-3.5 py-4 font-mono text-[0.72rem] leading-relaxed text-[var(--coral)]">
                    {error}
                  </p>
                ) : result ? (
                  isSvgResult && svgView === 'preview' ? (
                    <div className="flex items-center justify-center p-4">
                      <img
                        src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(result.body)}`}
                        alt="SVG response preview"
                        className="max-h-[360px] max-w-full rounded-[4px] bg-white"
                      />
                    </div>
                  ) : (
                    <pre className="max-h-[420px] overflow-auto whitespace-pre-wrap break-words px-3.5 py-3 font-mono text-[0.72rem] leading-[1.6]">
                      {result.body}
                    </pre>
                  )
                ) : (
                  <p className="px-3.5 py-4 font-mono text-[0.72rem] leading-relaxed text-[#9ca3af]">
                    {t.empty}
                  </p>
                )}
              </div>
            </div>
          </div>
        </div>

        <p className="font-mono text-[0.66rem] leading-relaxed text-ink-muted">{t.note}</p>
      </div>
    </section>
  );
}
