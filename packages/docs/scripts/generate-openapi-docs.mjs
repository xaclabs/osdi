#!/usr/bin/env node
/**
 * Deterministically generate MDX pages for the OSDI OpenAPI 3.1 specification.
 *
 * Reads ../../spec/openapi.json and writes content/docs/api/*.mdx + meta.json.
 * Every value written to MDX is escaped so descriptions containing <, >, { or }
 * can never be parsed as JSX.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../../..');
const specPath = path.resolve(repoRoot, 'spec/openapi.json');
const outDir = path.resolve(__dirname, '../content/docs/api');

const spec = JSON.parse(fs.readFileSync(specPath, 'utf8'));
const schemas = spec.components?.schemas ?? {};

const HTTP_METHODS = ['get', 'post', 'put', 'patch', 'delete', 'options', 'head'];

function mdxText(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/\{/g, '&#123;')
    .replace(/\}/g, '&#125;')
    .replace(/\r?\n/g, ' ')
    .trim();
}

function tableCell(value) {
  return mdxText(value).replace(/\|/g, '\\|');
}

function inlineCode(value) {
  return `\`${String(value ?? '')
    .replace(/`/g, "'")
    .replace(/\r?\n/g, ' ')}\``;
}

function frontmatterString(value) {
  return JSON.stringify(String(value ?? '').replace(/\r?\n/g, ' '));
}

function slugify(urlPath) {
  return urlPath
    .replace(/^\/api\/v1\//, '')
    .replace(/^\/+|\/+$/g, '')
    .replace(/^\.well-known\//, 'well-known-')
    .replace(/\{([^}]+)\}/g, '$1')
    .replace(/[^a-zA-Z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .toLowerCase();
}

function resolveRef(ref, seen = new Set()) {
  if (!ref?.startsWith('#/components/schemas/')) return undefined;
  const name = ref.slice('#/components/schemas/'.length);
  if (seen.has(name)) return undefined;
  const schema = schemas[name];
  if (!schema) return undefined;
  const next = new Set(seen);
  next.add(name);
  return { name, schema: resolveSchema(schema, next) };
}

function resolveSchema(schema, seen = new Set()) {
  if (!schema || typeof schema !== 'object') return schema ?? {};
  if (schema.$ref) {
    const resolved = resolveRef(schema.$ref, seen);
    if (!resolved) return { ...schema, type: 'object', description: schema.description };
    const merged = { ...resolved.schema, ...schema };
    delete merged.$ref;
    merged.__name = resolved.name;
    return merged;
  }
  if (schema.allOf) {
    const merged = { type: 'object', properties: {}, required: [] };
    for (const part of schema.allOf) {
      const resolved = resolveSchema(part, seen);
      Object.assign(merged.properties, resolved.properties ?? {});
      merged.required.push(...(resolved.required ?? []));
      if (resolved.description && !merged.description) merged.description = resolved.description;
      if (resolved.type) merged.type = resolved.type;
    }
    if (schema.description) merged.description = schema.description;
    return merged;
  }
  if (schema.oneOf && schema.oneOf.length === 1) return resolveSchema(schema.oneOf[0], seen);
  return schema;
}

function describeType(rawSchema, seen = new Set()) {
  if (!rawSchema) return 'any';
  if (rawSchema.$ref) {
    const name = rawSchema.$ref.split('/').pop();
    return inlineCode(name);
  }
  if (rawSchema.type === 'array' || rawSchema.items) {
    return `array of ${describeType(rawSchema.items ?? {}, seen)}`;
  }
  if (Array.isArray(rawSchema.type)) {
    return rawSchema.type.map((t) => (t === 'null' ? 'null' : t)).join(' | ');
  }
  if (rawSchema.enum) {
    return rawSchema.enum.map((v) => inlineCode(JSON.stringify(v))).join(' | ');
  }
  if (rawSchema.type) return rawSchema.type;
  if (rawSchema.properties) return 'object';
  if (rawSchema.anyOf) {
    return rawSchema.anyOf.map((s) => describeType(s, seen)).join(' | ');
  }
  return 'any';
}

function renderExample(rawSchema, depth = 0, seen = new Set()) {
  const schema = resolveSchema(rawSchema, seen);
  if (!schema || typeof schema !== 'object' || depth > 5) return null;
  if (schema.example !== undefined) return schema.example;
  if (schema.enum?.length) return schema.enum[0];
  if (schema.default !== undefined) return schema.default;
  const type = Array.isArray(schema.type) ? schema.type.find((t) => t !== 'null') : schema.type;
  if (schema.properties) {
    const obj = {};
    for (const [key, propRaw] of Object.entries(schema.properties)) {
      if (propRaw == null) continue;
      const prop = resolveSchema(propRaw, seen);
      obj[key] = renderExample(prop, depth + 1, seen) ?? null;
    }
    return obj;
  }
  if (type === 'array' || schema.items) {
    return [renderExample(schema.items ?? {}, depth + 1, seen) ?? null];
  }
  if (type === 'string') {
    if (schema.format === 'date-time') return '2026-01-01T00:00:00Z';
    return 'string';
  }
  if (type === 'integer' || type === 'number') return 0;
  if (type === 'boolean') return true;
  if (type === 'null') return null;
  return {};
}

const PARAM_DESCRIPTIONS = {
  org: 'GitHub organization login.',
  login: 'GitHub login or contributor handle.',
  uri: 'Cross-platform thread URI, for example `gh:acme-core/engine#42` or `discord:1098/2201/887766`.',
  q: 'Full-text search query.',
  repo: 'Repository full name or short name within the organization.',
  kind: 'Filter by thread kind (issue, pr, discussion, or forum).',
  source: 'Filter by source platform (for example `github` or `discord`).',
  state: 'Filter by thread state (for example `open` or `closed`).',
  label: 'Filter by issue or pull request label.',
  author: 'Filter by author handle or GitHub login.',
  since: 'Relative time window such as `14d` or `48h`, or an ISO date.',
  limit: 'Maximum number of items to return.',
  offset: 'Number of items to skip for pagination.',
  days: 'Number of days to include in the pulse rollup.',
  type: 'Filter audit events by event type.',
  unanswered: 'When `true`, return only unanswered community posts.',
  include_bots: 'When `true`, include bot-authored contributions.',
};

function humanizeField(key) {
  const words = String(key ?? '')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[_-]+/g, ' ')
    .trim()
    .toLowerCase();
  if (!words) return '';
  const label = words
    .replace(/\bgithub\b/g, 'GitHub')
    .replace(/\buri\b/g, 'URI')
    .replace(/\burl\b/g, 'URL')
    .replace(/\bid\b/g, 'ID')
    .replace(/\bsha\b/g, 'SHA');
  return `${label.charAt(0).toUpperCase()}${label.slice(1)}.`;
}

function renderFieldRows(rawSchema, options = {}) {
  const { maxRows = 80, maxDepth = 4 } = options;
  const rows = [];
  let truncated = false;

  function visit(schemaInput, prefix, depth, requiredHere, seen, inheritedDescription) {
    if (rows.length >= maxRows) {
      truncated = true;
      return;
    }
    const schema = resolveSchema(schemaInput, seen);
    if (!schema) return;
    const properties = schema.properties;
    if (!properties) {
      if (schema.items) {
        const item = resolveSchema(schema.items, new Set(seen).add(schema.__name ?? 'items'));
        if (item?.properties) {
          visit(item, `${prefix}[]`, depth + 1, new Set(item.required ?? []), seen, undefined);
        }
      }
      return;
    }
    const required = new Set(schema.required ?? []);
    for (const [key, propInput] of Object.entries(properties)) {
      if (rows.length >= maxRows) {
        truncated = true;
        return;
      }
      const propRaw = propInput ?? {};
      const refName = propRaw.$ref?.split('/').pop();
      const prop = resolveSchema(propRaw, seen);
      const fieldPath = prefix ? `${prefix}.${key}` : key;
      const typeDescription = propRaw.$ref
        ? `${inlineCode(refName)} (object)`
        : describeType(propRaw, seen);
      const description =
        prop.description ??
        inheritedDescription ??
        (refName ? `Reference to ${inlineCode(refName)}.` : humanizeField(key));
      rows.push({
        field: fieldPath,
        type: typeDescription,
        required: required.has(key) || requiredHere?.has(key),
        description,
      });
      if (depth < maxDepth) {
        if (refName) {
          if (seen.has(refName)) continue;
          const nextSeen = new Set(seen);
          nextSeen.add(refName);
          if (prop.properties) {
            visit(prop, fieldPath, depth + 1, new Set(prop.required ?? []), nextSeen, undefined);
          }
        } else if (prop?.properties) {
          visit(prop, fieldPath, depth + 1, new Set(prop.required ?? []), seen, undefined);
        } else if (prop?.items) {
          const itemRef = prop.items.$ref?.split('/').pop();
          if (itemRef && seen.has(itemRef)) continue;
          const itemSeen = new Set(seen);
          const items = resolveSchema(prop.items, itemSeen);
          if (itemRef) itemSeen.add(itemRef);
          if (items?.properties) {
            visit(
              items,
              `${fieldPath}[]`,
              depth + 1,
              new Set(items.required ?? []),
              itemSeen,
              undefined,
            );
          }
        }
      }
    }
  }

  if (rawSchema?.properties) {
    visit(rawSchema, '', 0, new Set(), new Set(), rawSchema.description);
  } else if (rawSchema?.items) {
    const items = resolveSchema(rawSchema.items);
    if (items?.properties) {
      visit(items, '[]', 1, new Set(), new Set(), undefined);
    } else {
      rows.push({
        field: '[]',
        type: describeType(rawSchema.items),
        required: false,
        description: items?.description ?? 'Array item.',
      });
    }
  } else if (rawSchema) {
    rows.push({
      field: '(root)',
      type: describeType(rawSchema),
      required: false,
      description: rawSchema.description ?? 'Response value.',
    });
  }

  return { rows, truncated };
}

function renderSchemaTable(rawSchema) {
  const { rows, truncated } = renderFieldRows(rawSchema);
  if (!rows.length) return '_No structured fields._\n';
  const lines = ['| Field | Type | Required | Description |', '| --- | --- | --- | --- |'];
  for (const row of rows) {
    lines.push(
      `| ${inlineCode(row.field)} | ${tableCell(row.type)} | ${row.required ? 'yes' : 'no'} | ${tableCell(row.description)} |`,
    );
  }
  if (truncated) lines.push('', '_Additional nested fields omitted for brevity._');
  return `${lines.join('\n')}\n`;
}

const PARAM_EXAMPLES = {
  org: 'acme-core',
  login: 'alice',
  uri: 'gh:acme-core/engine#42',
  q: 'scheduler',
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

function renderCurl(method, urlPath, operation) {
  const pathParams = new Set([...urlPath.matchAll(/\{([^}]+)\}/g)].map((m) => m[1]));
  let resolvedPath = urlPath;
  for (const name of pathParams) {
    resolvedPath = resolvedPath.replaceAll(
      `{${name}}`,
      encodeURIComponent(PARAM_EXAMPLES[name] ?? name),
    );
  }
  const queryParts = [];
  const queryParams = (operation.parameters ?? []).filter((p) => p.in === 'query');
  for (const param of queryParams) {
    const isRequired = Boolean(param.required);
    const isIllustrative = ['org', 'limit', 'days', 'since', 'q', 'uri', 'unanswered'].includes(
      param.name,
    );
    if (!isRequired && !isIllustrative) continue;
    const value =
      PARAM_EXAMPLES[param.name] ??
      (param.schema?.default != null ? String(param.schema.default) : 'example');
    queryParts.push(`${encodeURIComponent(param.name)}=${encodeURIComponent(value)}`);
  }
  const base = 'https://contrib.xaclabs.dev';
  const query = queryParts.length ? `?${queryParts.join('&')}` : '';
  return `curl -sS -X ${method.toUpperCase()} "${base}${resolvedPath}${query}"`;
}

function endpointSlugs() {
  const list = [];
  const seen = new Map();
  for (const [urlPath, pathItem] of Object.entries(spec.paths ?? {})) {
    for (const method of HTTP_METHODS) {
      const operation = pathItem?.[method];
      if (!operation) continue;
      let slug = slugify(urlPath);
      // Avoid collisions like `/api/v1/contributors` vs `/api/v1/contributors/{login}`.
      if (seen.has(slug)) slug = `${slug}-${method}`;
      let n = 2;
      while (seen.has(slug)) slug = `${slug}-${n++}`;
      seen.set(slug, true);
      list.push({ urlPath, method: method.toUpperCase(), operation, slug });
    }
  }
  return list;
}

function generateEndpointPage(endpoint) {
  const { urlPath, method, operation, slug } = endpoint;
  const summary = operation.summary ?? `${method} ${urlPath}`;
  const description = operation.description ?? '';
  const lines = [];

  const openapiMeta = {
    method,
    path: urlPath,
    slug,
  };
  lines.push('---');
  lines.push(`title: ${frontmatterString(`${method} ${urlPath}`)}`);
  lines.push(`description: ${frontmatterString(summary)}`);
  lines.push('_openapi:');
  for (const [key, value] of Object.entries(openapiMeta)) {
    lines.push(`  ${key}: ${frontmatterString(value)}`);
  }
  lines.push('---');
  lines.push('');
  if (description.trim() && description.trim() !== summary.trim()) {
    lines.push(mdxText(description));
    lines.push('');
  }

  lines.push('## Parameters');
  lines.push('');
  const params = operation.parameters ?? [];
  if (!params.length) {
    lines.push('This endpoint takes no parameters.');
    lines.push('');
  } else {
    lines.push('| Name | In | Type | Required | Description |');
    lines.push('| --- | --- | --- | --- | --- |');
    for (const param of params) {
      const schema = param.schema ?? {};
      let type = describeType(schema);
      if (schema.default !== undefined)
        type += ` (default: ${inlineCode(JSON.stringify(schema.default))})`;
      if (schema.enum) type = schema.enum.map((v) => inlineCode(JSON.stringify(v))).join(' \\| ');
      const desc =
        param.description ??
        schema.description ??
        PARAM_DESCRIPTIONS[param.name] ??
        humanizeField(`${param.name} parameter`);
      lines.push(
        `| ${inlineCode(param.name)} | ${tableCell(param.in ?? '')} | ${type} | ${param.required ? 'yes' : 'no'} | ${tableCell(desc)} |`,
      );
    }
    lines.push('');
  }

  lines.push('## Responses');
  lines.push('');
  for (const [status, response] of Object.entries(operation.responses ?? {})) {
    const responseDescription = response.description ?? `HTTP ${status}`;
    lines.push(`### ${inlineCode(status)} — ${mdxText(responseDescription)}`);
    lines.push('');
    const jsonSchema = response.content?.['application/json']?.schema;
    if (!jsonSchema) {
      lines.push('_No response body._');
      lines.push('');
      continue;
    }
    const refName = jsonSchema.$ref?.split('/').pop();
    if (refName) {
      lines.push(`Schema: ${inlineCode(refName)}`);
      lines.push('');
    } else {
      lines.push(`Schema type: ${describeType(jsonSchema)}`);
      lines.push('');
    }
    const resolved = resolveSchema(jsonSchema);
    if (status === '200') {
      const example = renderExample(jsonSchema);
      if (example !== null && example !== undefined) {
        lines.push('Example response:');
        lines.push('');
        lines.push('```json');
        lines.push(JSON.stringify(example, null, 2));
        lines.push('```');
        lines.push('');
      }
    }
    lines.push('Response fields:');
    lines.push('');
    lines.push(renderSchemaTable(resolved).trimEnd());
    lines.push('');
  }

  lines.push('## Example request');
  lines.push('');
  lines.push('```bash');
  lines.push(renderCurl(method, urlPath, operation));
  lines.push('```');
  lines.push('');

  return { slug, content: `${lines.join('\n').trimEnd()}\n` };
}

function generateIndexPage(endpoints) {
  const lines = [];
  const info = spec.info ?? {};
  lines.push('---');
  lines.push(`title: ${frontmatterString('OpenAPI Specification')}`);
  lines.push(
    `description: ${frontmatterString(info.description ?? 'OSDI public read-only API reference.')}`,
  );
  lines.push('---');
  lines.push('');
  lines.push(`- **API title:** ${mdxText(info.title ?? 'OSDI API')}`);
  lines.push(`- **OpenAPI version:** ${inlineCode(spec.openapi ?? '3.1.0')}`);
  lines.push(`- **API version:** ${inlineCode(info.version ?? '1.0.0')}`);
  lines.push(
    '- **Base URL:** `https://contrib.xaclabs.dev` (or your self-hosted instance, e.g. `http://localhost:8787`)',
  );
  lines.push(
    '- **Auth:** Public read-only `GET` endpoints require no authentication. Internal ingestion and bootstrap endpoints require `Authorization: Bearer <OSDI_ADMIN_TOKEN>` and are intentionally excluded from this public reference.',
  );
  lines.push(
    '- **Config schema:** Download [osdi-config.schema.json](/schemas/osdi-config.schema.json) for editor autocomplete and validation.',
  );
  lines.push('');
  lines.push('## Endpoints');
  lines.push('');
  lines.push('| Method | Path | Summary |');
  lines.push('| --- | --- | --- |');
  for (const endpoint of endpoints) {
    lines.push(
      `| ${inlineCode(endpoint.method)} | ${inlineCode(endpoint.urlPath)} | [${tableCell(endpoint.operation.summary ?? 'Endpoint')}](./${endpoint.slug}) |`,
    );
  }
  lines.push('');
  lines.push('## Conventions');
  lines.push('');
  lines.push('- All timestamps are Unix epoch seconds.');
  lines.push('- Errors use the `ErrorResponse` envelope: `{ "ok": false, "error": "..." }`.');
  lines.push(
    '- Thread URIs use the cross-platform scheme `gh:<org>/<repo>#<number>` or `discord:<guild>/<channel>/<thread>`.',
  );
  lines.push(
    '- Verifiable contributor proofs are signed with the instance Ed25519 key published at `/.well-known/osdi-pubkey.json`.',
  );
  lines.push('');
  return `${lines.join('\n').trimEnd()}\n`;
}

const endpoints = endpointSlugs();
fs.rmSync(outDir, { recursive: true, force: true });
fs.mkdirSync(outDir, { recursive: true });

const indexContent = generateIndexPage(endpoints);
fs.writeFileSync(path.join(outDir, 'index.mdx'), indexContent);

const pageSlugs = [];
for (const endpoint of endpoints) {
  const { slug, content } = generateEndpointPage(endpoint);
  fs.writeFileSync(path.join(outDir, `${slug}.mdx`), content);
  pageSlugs.push(slug);
}

const meta = {
  title: 'OpenAPI Specification',
  pages: ['index', ...pageSlugs],
};
fs.writeFileSync(path.join(outDir, 'meta.json'), `${JSON.stringify(meta, null, 2)}\n`);

console.log(
  `Generated OpenAPI reference for ${endpoints.length} endpoints into ${path.relative(repoRoot, outDir)} (${pageSlugs.length + 1} pages + meta.json).`,
);
