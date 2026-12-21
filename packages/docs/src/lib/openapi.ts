import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Build-time helpers around spec/openapi.json.
 *
 * The docs site keeps the hand-written MDX pages for long-form reference
 * prose, while this module exposes the machine-readable operation metadata
 * needed for sidebar grouping and the interactive ApiPlayground island.
 */

interface RawSchema {
  $ref?: string;
  type?: string | string[];
  description?: string;
  enum?: unknown[];
  default?: unknown;
  example?: unknown;
  format?: string;
  items?: RawSchema;
  anyOf?: RawSchema[];
  oneOf?: RawSchema[];
}

interface RawParameter {
  name: string;
  in?: string;
  required?: boolean;
  description?: string;
  schema?: RawSchema;
}

interface RawOperation {
  summary?: string;
  description?: string;
  tags?: string[];
  parameters?: RawParameter[];
  responses?: Record<
    string,
    {
      description?: string;
      content?: Record<string, { schema?: RawSchema }>;
    }
  >;
}

interface RawSpec {
  openapi?: string;
  info?: { title?: string; version?: string; description?: string };
  paths?: Record<string, Record<string, RawOperation>>;
  components?: { schemas?: Record<string, RawSchema> };
}

export interface ApiParamSpec {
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

export interface ApiOperationSummary {
  method: string;
  path: string;
  slug: string;
  summary: string;
  description: string;
  section: string;
  params: ApiParamSpec[];
  responseTypes: string[];
  responseStatuses: string[];
}

export interface ApiSection {
  id: string;
  en: string;
  zh: string;
  operations: ApiOperationSummary[];
}

const HTTP_METHODS = ['get', 'post', 'put', 'patch', 'delete', 'options', 'head'] as const;

const specCandidates = [
  path.resolve(process.cwd(), '../../spec/openapi.json'),
  path.resolve(process.cwd(), 'spec/openapi.json'),
  path.resolve(process.cwd(), '../spec/openapi.json'),
  fileURLToPath(new URL('../../../../spec/openapi.json', import.meta.url)),
];
const specPath = specCandidates.find((candidate) => fs.existsSync(candidate)) ?? specCandidates[0];

function loadSpec(): RawSpec {
  try {
    return JSON.parse(fs.readFileSync(specPath, 'utf8')) as RawSpec;
  } catch {
    return { paths: {} };
  }
}

const spec = loadSpec();

export const openApiInfo = {
  title: spec.info?.title ?? 'OSDI API',
  version: spec.info?.version ?? '1.0.0',
  openapi: spec.openapi ?? '3.1.0',
  description: spec.info?.description ?? '',
};

const PARAM_EXAMPLES: Record<string, string> = {
  org: 'acme-core',
  login: 'alice',
  uri: 'gh:acme-core/engine#42',
  q: 'scheduler timeout',
  repo: 'acme-core/engine',
  kind: 'issue',
  source: 'github',
  state: 'open',
  label: 'bug',
  author: 'alice',
  since: '14d',
  limit: '10',
  offset: '0',
  days: '30',
  type: 'governance',
  unanswered: 'true',
  include_bots: 'false',
};

const PARAM_PLACEHOLDERS: Record<string, string> = {
  org: 'acme-core',
  login: 'alice',
  uri: 'gh:acme-core/engine#42',
  q: 'scheduler timeout',
  repo: 'org/repo',
  kind: 'issue',
  source: 'github',
  state: 'open',
  label: 'bug',
  author: 'alice',
  since: '14d',
  limit: '10',
  offset: '0',
  days: '30',
  type: 'governance',
  unanswered: 'true',
  include_bots: 'false',
};

// Curated prefills so the Try-It form works immediately without sending every
// optional parameter by default.
const PARAM_PREFILLS: Record<string, Record<string, string>> = {
  '/api/v1/orgs/{org}': { org: 'acme-core' },
  '/api/v1/threads': { org: 'acme-core', limit: '10' },
  '/api/v1/context': { uri: 'gh:acme-core/engine#42' },
  '/api/v1/triage': { org: 'acme-core', since: '48h' },
  '/api/v1/events': { org: 'acme-core', limit: '20' },
  '/api/v1/stats/pulse': { org: 'acme-core', days: '30' },
  '/api/v1/contributors': { org: 'acme-core', limit: '20' },
  '/api/v1/contributors/{login}': { org: 'acme-core' },
};

const API_SECTION_DEFS: Array<{ id: string; en: string; zh: string; paths: string[] }> = [
  {
    id: 'community',
    en: 'Community & search',
    zh: '社区与检索',
    paths: [
      '/api/v1/meta',
      '/api/v1/orgs/{org}',
      '/api/v1/threads',
      '/api/v1/context',
      '/api/v1/triage',
      '/api/v1/events',
      '/api/v1/stats/pulse',
    ],
  },
  {
    id: 'contributors',
    en: 'Contributors & proofs',
    zh: '贡献者与证明',
    paths: [
      '/api/v1/contributors',
      '/api/v1/contributors/{login}',
      '/c/{login}/proof.json',
      '/c/{login}/card.svg',
      '/.well-known/osdi-pubkey.json',
    ],
  },
  {
    id: 'system',
    en: 'System',
    zh: '系统',
    paths: ['/api/v1/health'],
  },
];

function slugify(urlPath: string): string {
  return urlPath
    .replace(/^\/api\/v1\//, '')
    .replace(/^\/+|\/+$/g, '')
    .replace(/^\.well-known\//, 'well-known-')
    .replace(/\{([^}]+)\}/g, '$1')
    .replace(/[^a-zA-Z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .toLowerCase();
}

function resolveSchema(raw: RawSchema | undefined, seen = new Set<string>()): RawSchema {
  if (!raw) return {};
  if (!raw.$ref) return raw;
  const name = raw.$ref.split('/').pop() ?? '';
  if (!name || seen.has(name)) return { ...raw, $ref: undefined };
  const target = spec.components?.schemas?.[name];
  if (!target) return { ...raw, $ref: undefined };
  const next = new Set(seen);
  next.add(name);
  return resolveSchema(target, next);
}

function schemaType(raw: RawSchema | undefined): string {
  const schema = resolveSchema(raw);
  if (Array.isArray(schema.type)) return schema.type.join(' | ');
  if (schema.type) return schema.type;
  if (schema.enum?.length) return 'enum';
  if (schema.anyOf?.length) return schema.anyOf.map((part) => schemaType(part)).join(' | ');
  if (schema.oneOf?.length) return schema.oneOf.map((part) => schemaType(part)).join(' | ');
  if (schema.items) return `array<${schemaType(schema.items)}>`;
  return 'string';
}

function stringifyValue(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return JSON.stringify(value);
}

function describeParam(rawParam: RawParameter, operationPath: string): ApiParamSpec {
  const schema = resolveSchema(rawParam.schema);
  const inKind: 'path' | 'query' = rawParam.in === 'path' ? 'path' : 'query';
  const type = schemaType(rawParam.schema);
  const enumValues = schema.enum?.map((value) => stringifyValue(value) ?? '').filter(Boolean);
  const defaultValue = stringifyValue(schema.default);
  const exampleValue =
    stringifyValue(schema.example) ??
    stringifyValue(rawParam.schema?.example) ??
    PARAM_EXAMPLES[rawParam.name];
  const placeholder =
    PARAM_PLACEHOLDERS[rawParam.name] ??
    (schema.format === 'date-time' ? '2026-01-01T00:00:00Z' : undefined) ??
    (type === 'integer' || type === 'number' ? '0' : 'string');
  const required = Boolean(rawParam.required) || inKind === 'path';
  const prefillMap = PARAM_PREFILLS[operationPath] ?? {};
  const prefill =
    inKind === 'path'
      ? (prefillMap[rawParam.name] ?? exampleValue ?? '')
      : (prefillMap[rawParam.name] ?? (required ? (exampleValue ?? '') : ''));
  return {
    name: rawParam.name,
    in: inKind,
    required,
    type,
    description: rawParam.description ?? schema.description ?? '',
    enum: enumValues?.length ? enumValues : undefined,
    default: defaultValue,
    example: exampleValue,
    placeholder,
    initialValue: prefill,
  };
}

function sectionForPath(urlPath: string): { id: string; en: string; zh: string } {
  const found = API_SECTION_DEFS.find((section) => section.paths.includes(urlPath));
  if (found) return { id: found.id, en: found.en, zh: found.zh };
  return { id: 'other', en: 'Other endpoints', zh: '其他接口' };
}

function listOperations(): ApiOperationSummary[] {
  const operations: ApiOperationSummary[] = [];
  const seenSlugs = new Map<string, number>();
  for (const [urlPath, pathItem] of Object.entries(spec.paths ?? {})) {
    for (const method of HTTP_METHODS) {
      const operation = pathItem?.[method] as RawOperation | undefined;
      if (!operation) continue;
      let slug = slugify(urlPath);
      if (seenSlugs.has(slug)) slug = `${slug}-${method}`;
      let suffix = 2;
      while (seenSlugs.has(slug)) slug = `${slug}-${suffix++}`;
      seenSlugs.set(slug, 1);

      const params = (operation.parameters ?? []).map((param) => describeParam(param, urlPath));
      const responses = operation.responses ?? {};
      const ok = responses['200'] ?? responses['201'] ?? Object.values(responses)[0];
      const responseTypes = Object.keys(ok?.content ?? {});
      const section = sectionForPath(urlPath);
      operations.push({
        method: method.toUpperCase(),
        path: urlPath,
        slug,
        summary: operation.summary ?? `${method.toUpperCase()} ${urlPath}`,
        description: operation.description ?? '',
        section: section.id,
        params,
        responseTypes,
        responseStatuses: Object.keys(responses),
      });
    }
  }
  return operations;
}

export const apiOperations = listOperations();

export const apiSections: ApiSection[] = (() => {
  const defs = [...API_SECTION_DEFS];
  const sections: ApiSection[] = defs.map((def) => ({
    id: def.id,
    en: def.en,
    zh: def.zh,
    operations: [],
  }));
  const other: ApiSection = { id: 'other', en: 'Other endpoints', zh: '其他接口', operations: [] };
  for (const operation of apiOperations) {
    const section = sections.find((entry) => entry.id === operation.section);
    if (section) section.operations.push(operation);
    else other.operations.push(operation);
  }
  if (other.operations.length > 0) sections.push(other);
  return sections.filter((section) => section.operations.length > 0);
})();

export function getApiOperation(method: string, urlPath: string): ApiOperationSummary | undefined {
  return apiOperations.find(
    (operation) =>
      operation.method.toLowerCase() === method.toLowerCase() && operation.path === urlPath,
  );
}

export function getApiOperationByMethodPath(
  method: string | undefined,
  urlPath: string | undefined,
): ApiOperationSummary | undefined {
  if (!method || !urlPath) return undefined;
  return getApiOperation(method, urlPath);
}

export function apiOperationHref(lang: string, slug: string): string {
  return `/${lang}/reference/api/${slug === 'index' ? '' : slug}`;
}
