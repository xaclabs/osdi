import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Build-time loader for the generated CLI spec document.
 *
 * `src/data/cli-spec.json` is produced alongside the CLI reference pages. It
 * may not exist yet while documentation work is in progress, so this module
 * never throws on a missing or malformed file: it falls back to a lightweight
 * spec parsed from the generated MDX pages.
 */

export interface CliArgSpec {
  name: string;
  required: boolean;
  placeholder?: string;
}

export interface CliFlagSpec {
  name: string;
  shorthand?: string;
  type: string;
  default?: string;
  description: string;
  inherited: boolean;
}

export interface CliApiMapping {
  method: 'GET';
  path: string;
  queryArg?: string;
  pathArg?: string;
  fixedParams?: Record<string, string>;
}

export interface CliCommandSpec {
  slug: string;
  name: string;
  path: string;
  use: string;
  category: 'governance' | 'query' | 'ops';
  short: string;
  long?: string;
  safety: 'read-only' | 'local-write' | 'network-write';
  mode: 'live-api' | 'sandbox';
  api?: CliApiMapping;
  args?: CliArgSpec[];
  flags: CliFlagSpec[];
  sampleArgs?: string[];
  sampleFlags?: Record<string, string | boolean>;
  sampleOutput: string;
}

export interface CliSpecDocument {
  version: number;
  commands: CliCommandSpec[];
}

export interface CliSectionDef {
  id: 'governance' | 'query' | 'ops';
  en: string;
  zh: string;
}

export const CLI_SECTION_DEFS: CliSectionDef[] = [
  { id: 'governance', en: 'Governance', zh: '组织治理' },
  { id: 'query', en: 'Query & AI', zh: '检索与 AI' },
  { id: 'ops', en: 'Operations', zh: '运维' },
];

const CATEGORY_BY_SLUG: Record<string, CliCommandSpec['category']> = {
  init: 'governance',
  validate: 'governance',
  plan: 'governance',
  apply: 'governance',
  setup: 'governance',
  search: 'query',
  context: 'query',
  triage: 'query',
  contributors: 'query',
  contributor: 'query',
  org: 'query',
  issues: 'query',
  prs: 'query',
  discussions: 'query',
  discord: 'query',
  events: 'query',
  'llm-guide': 'query',
  tui: 'query',
  backfill: 'ops',
  health: 'ops',
};

const CATEGORY_ORDER: Record<CliCommandSpec['category'], string[]> = {
  governance: ['init', 'validate', 'plan', 'apply', 'setup'],
  query: [
    'search',
    'context',
    'triage',
    'contributors',
    'contributor',
    'org',
    'issues',
    'prs',
    'discussions',
    'discord',
    'events',
    'llm-guide',
    'tui',
  ],
  ops: ['backfill', 'health'],
};

const READ_ONLY_SLUGS = new Set([
  'plan',
  'validate',
  'search',
  'context',
  'triage',
  'contributors',
  'contributor',
  'issues',
  'prs',
  'discussions',
  'discord',
  'events',
  'llm-guide',
  'health',
  'org',
  'tui',
]);

const FALLBACK_API_MAP: Record<string, CliApiMapping> = {
  search: { method: 'GET', path: '/api/v1/threads', queryArg: 'q' },
  context: { method: 'GET', path: '/api/v1/context', queryArg: 'uri' },
  triage: { method: 'GET', path: '/api/v1/triage' },
  events: { method: 'GET', path: '/api/v1/events' },
  contributors: { method: 'GET', path: '/api/v1/contributors' },
  contributor: { method: 'GET', path: '/api/v1/contributors/{login}', pathArg: 'login' },
  org: { method: 'GET', path: '/api/v1/orgs/{org}', pathArg: 'org' },
  health: { method: 'GET', path: '/api/v1/health' },
  issues: { method: 'GET', path: '/api/v1/threads', fixedParams: { kind: 'issue' } },
  prs: { method: 'GET', path: '/api/v1/threads', fixedParams: { kind: 'pr' } },
  discussions: { method: 'GET', path: '/api/v1/threads', fixedParams: { kind: 'discussion' } },
  discord: { method: 'GET', path: '/api/v1/threads', fixedParams: { kind: 'discord_post' } },
};

const FALLBACK_SAMPLE_ARGS: Record<string, string[]> = {
  search: ['scheduler timeout'],
  context: ['gh:acme-core/engine#42'],
  contributor: ['alice-gh'],
  org: ['acme-core'],
};

const FALLBACK_SAMPLE_FLAGS: Record<string, Record<string, string | boolean>> = {
  search: { org: 'acme-core', format: 'md' },
  context: { format: 'md' },
  triage: { org: 'acme-core', since: '48h', format: 'table' },
  events: { org: 'acme-core', limit: '20', format: 'table' },
  contributors: { org: 'acme-core', limit: '20', format: 'table' },
  contributor: { format: 'md' },
  org: { format: 'md' },
  issues: { org: 'acme-core', format: 'table' },
  prs: { org: 'acme-core', format: 'table' },
  discussions: { org: 'acme-core', format: 'table' },
  discord: { org: 'acme-core', format: 'table' },
  health: { format: 'table' },
  plan: { format: 'table' },
  validate: { format: 'table' },
  setup: {},
  init: {},
  apply: {},
  backfill: { org: 'acme-core', since: '2025-01-01' },
  tui: {},
  'llm-guide': { format: 'md' },
};

const FALLBACK_SAMPLE_OUTPUT: Record<string, string> = {
  search: `3 results across GitHub & Discord (0.08s)

1. [issue · open]  engine#42  Scheduler timeout under burst load
   linked → Discord #help, PR #58
2. [discord · solved]  #help  Timeout with 200+ queued jobs?
3. [pr · review]  engine#58  fix: bound scheduler retry window`,
  context: `Issue #42 · open · owner: sig/runtime (alice)
Linked: Discord #help, PR #58

[op]     Under burst load the scheduler retries every job immediately.
[bob-gh] Reproduced with 200 queued jobs.
[alice]  PR #58 adds a bounded retry window.`,
  triage: `Needs attention (last 48h)
  ! #91   Install fails on ARM64         unanswered 14h
  ! #88   How do I map Slack users?      unanswered 26h
  ~ #90   Pulse missing a day            no labels
  ~ PR#58 fix: bound retry window        awaiting review`,
  contributors: `Contributors (org: acme-core)
  alice-gh   47 merged PRs · 63 reviews · 31 answers · owner
  carol      19 merged PRs · 24 reviews · 12 answers · maintainer
  bob-gh      8 merged PRs · 11 reviews ·  6 answers · contributor`,
  contributor: `alice-gh · Alice Chen  (owner · lead of sig-runtime)
47 merged PRs · 63 reviews · 31 helpful answers

Recent PRs:
  #58  fix: bound scheduler retry window
  #51  feat: expose queue depth in pulse

Profile: https://contrib.xaclabs.dev/c/alice-gh`,
  plan: `+ team   sig-runtime  create (parent: engineering)
~ team   engineering  add carol as maintainer
~ repo   engine       grant sig-runtime: maintain
+ label  sig/runtime  create on engine, cli
- member legacy-bot   protected (not removed)

Plan: 2 create, 2 update, 1 protected. Run \`osdi apply\`.`,
  validate: `✓ osdi.yaml
✓ members.yaml
✓ groups.yaml
✓ labels.yaml
✓ sources.yaml
✓ repos/core.yaml

Config is valid (6 files, 0 errors).`,
  health: `OSDI · contrib.xaclabs.dev  [ok]
  sync:    github 2m ago · discord 5m ago
  webhook: healthy (last event 3m ago)
  tasks:   0 failed · 2 succeeded`,
  org: `acme-core · governance snapshot
  members: 12  groups: 4  repos: 3  labels: 9
  leads:   alice (steering, sig-runtime), carol (sig-dx)`,
  apply: `Reviewing plan for acme-core:
  2 create, 2 update, 1 protected

? Apply these changes to GitHub? [y/N] y
✓ Applied 4 changes to GitHub
! 1 protected item left untouched`,
  init: `✓ Created .osdi/
  osdi.yaml, members.yaml, groups.yaml
  labels.yaml, sources.yaml, repos/core.yaml
  mise.toml, .github/workflows/, infra/
Next: review osdi.yaml, then run \`osdi validate\`.`,
  setup: `OSDI local setup
✓ GitHub App: read-only, installed on acme-core
✓ Discord bot: connected (optional)
✓ Credentials saved locally

Push YAML to acme-core/.osdi to sync automatically.`,
};

const cwd = process.cwd();
const contentCandidates = [
  path.resolve(cwd, 'content/docs/cli'),
  path.resolve(cwd, 'packages/docs/content/docs/cli'),
  fileURLToPath(new URL('../../content/docs/cli', import.meta.url)),
];
const contentCliDir =
  contentCandidates.find((candidate) => fs.existsSync(candidate)) ?? contentCandidates[0];
const specCandidates = [
  path.resolve(cwd, 'src/data/cli-spec.json'),
  path.resolve(cwd, 'packages/docs/src/data/cli-spec.json'),
  fileURLToPath(new URL('../data/cli-spec.json', import.meta.url)),
];
const specFilePath =
  specCandidates.find((candidate) => fs.existsSync(candidate)) ?? specCandidates[0];

function unescapeMdxText(value: string): string {
  return value
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&#123;/g, '{')
    .replace(/&#125;/g, '}')
    .replace(/\\\|/g, '|')
    .replace(/\s+/g, ' ')
    .trim();
}

function stripCodeCell(value: string): string {
  const trimmed = value.trim();
  if (trimmed.startsWith('`') && trimmed.endsWith('`')) {
    return trimmed.slice(1, -1).replace(/\\`/g, '`');
  }
  return trimmed;
}

function parseFrontmatter(text: string): { title: string; description: string; body: string } {
  const match = text.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
  if (!match) return { title: '', description: '', body: text };
  const front = match[1];
  const body = text.slice(match[0].length);
  const readField = (name: string): string => {
    const line = front.match(new RegExp(`^${name}:\\s*(.+)$`, 'm'))?.[1]?.trim() ?? '';
    if (!line) return '';
    try {
      if (line.startsWith('"') && line.endsWith('"')) return JSON.parse(line) as string;
    } catch {
      /* fall through */
    }
    return line.replace(/^['"]|['"]$/g, '');
  };
  return { title: readField('title'), description: readField('description'), body };
}

function parseUsage(body: string, slug: string): { use: string; args: CliArgSpec[] } {
  const block = body.match(/## Usage\s*\n+```(?:bash|sh)?\n([\s\S]*?)\n```/);
  const line = block?.[1]?.split('\n')[0]?.trim() ?? `osdi ${slug} [flags]`;
  const tokens = line
    .split(/\s+/)
    .slice(2)
    .filter((token) => token && token !== '[flags]');
  const args: CliArgSpec[] = [];
  for (const token of tokens) {
    if (!token.startsWith('<') && !token.startsWith('[')) continue;
    const required = token.startsWith('<');
    const name = token.replace(/^[<[]|[>\]]$/g, '').replace(/\.\.\.$/, '');
    if (!name || args.some((arg) => arg.name === name)) continue;
    args.push({ name, required, placeholder: token });
  }
  return { use: line, args };
}

function parseFlags(body: string): CliFlagSpec[] {
  const sectionMatch = body.match(/## Flags\s*\n([\s\S]*?)(?=\n## |$)/);
  if (!sectionMatch) return [];
  const flags: CliFlagSpec[] = [];
  for (const line of sectionMatch[1].split('\n')) {
    if (!line.trim().startsWith('|')) continue;
    const cells = line
      .trim()
      .replace(/^\|\s*/, '')
      .replace(/\s*\|\s*$/, '')
      .split(/\|/);
    if (cells.length < 4) continue;
    const rawName = cells[0].trim();
    if (!rawName.startsWith('`--')) continue;
    const name = rawName.replace(/`/g, '').replace(/^--/, '').trim();
    if (!name) continue;
    const shorthand = stripCodeCell(cells[1]).replace(/^-+/, '') || undefined;
    const def = stripCodeCell(cells[2]);
    const description = unescapeMdxText(cells.slice(3).join('|'));
    const isBool = def === 'true' || def === 'false';
    flags.push({
      name,
      shorthand,
      type: isBool ? 'bool' : 'string',
      default: def === '""' || def === "''" ? '' : def,
      description,
      inherited: false,
    });
  }
  return flags;
}

function buildFallbackCommands(): CliCommandSpec[] {
  let files: string[] = [];
  try {
    files = fs
      .readdirSync(contentCliDir)
      .filter((name) => name.endsWith('.mdx') && name !== 'index.mdx')
      .sort();
  } catch {
    files = [];
  }
  const commands: CliCommandSpec[] = [];
  for (const file of files) {
    const slug = file.replace(/\.mdx$/, '');
    const fullPath = path.join(contentCliDir, file);
    let text = '';
    try {
      text = fs.readFileSync(fullPath, 'utf8');
    } catch {
      continue;
    }
    const { title, description, body } = parseFrontmatter(text);
    const { use, args } = parseUsage(body, slug);
    const flags = parseFlags(body);
    const category = CATEGORY_BY_SLUG[slug] ?? 'ops';
    const api = FALLBACK_API_MAP[slug];
    const safety: CliCommandSpec['safety'] = READ_ONLY_SLUGS.has(slug)
      ? 'read-only'
      : slug === 'init'
        ? 'local-write'
        : 'network-write';
    commands.push({
      slug,
      name: slug,
      path: `osdi ${slug}`,
      use,
      category,
      short: description || title,
      safety,
      mode: api ? 'live-api' : 'sandbox',
      api,
      args,
      flags,
      sampleArgs:
        FALLBACK_SAMPLE_ARGS[slug] ??
        args.map((arg) => arg.placeholder?.replace(/^[<[]|[>\]]$/g, '') ?? arg.name),
      sampleFlags: FALLBACK_SAMPLE_FLAGS[slug] ?? {},
      sampleOutput:
        FALLBACK_SAMPLE_OUTPUT[slug] ??
        (description
          ? `${description}\n\n(Generate src/data/cli-spec.json for a full sample output.)`
          : `osdi ${slug}\n\n(Generate src/data/cli-spec.json for a full sample output.)`),
    });
  }
  return commands;
}

function normalizeFlag(raw: unknown): CliFlagSpec | null {
  if (!raw || typeof raw !== 'object') return null;
  const value = raw as Record<string, unknown>;
  const name = String(value.name ?? '')
    .replace(/^-+/, '')
    .trim();
  if (!name) return null;
  return {
    name,
    shorthand: value.shorthand ? String(value.shorthand).replace(/^-+/, '') : undefined,
    type: String(value.type ?? 'string'),
    default:
      value.default === undefined || value.default === null ? undefined : String(value.default),
    description: String(value.description ?? ''),
    inherited: Boolean(value.inherited),
  };
}

function normalizeApiMapping(raw: unknown): CliApiMapping | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const value = raw as Record<string, unknown>;
  if (typeof value.path !== 'string' || !value.path.startsWith('/')) return undefined;
  const fixedParams =
    value.fixedParams && typeof value.fixedParams === 'object'
      ? Object.fromEntries(
          Object.entries(value.fixedParams as Record<string, unknown>).map(([key, val]) => [
            key,
            String(val),
          ]),
        )
      : undefined;
  return {
    method: 'GET',
    path: value.path,
    queryArg: typeof value.queryArg === 'string' ? value.queryArg : undefined,
    pathArg: typeof value.pathArg === 'string' ? value.pathArg : undefined,
    fixedParams,
  };
}

function normalizeCommand(raw: unknown): CliCommandSpec | null {
  if (!raw || typeof raw !== 'object') return null;
  const value = raw as Record<string, unknown>;
  const slug = String(value.slug ?? '').trim();
  if (!slug) return null;
  const category =
    value.category === 'governance' || value.category === 'query' || value.category === 'ops'
      ? value.category
      : (CATEGORY_BY_SLUG[slug] ?? 'ops');
  const safety =
    value.safety === 'read-only' ||
    value.safety === 'local-write' ||
    value.safety === 'network-write'
      ? value.safety
      : READ_ONLY_SLUGS.has(slug)
        ? 'read-only'
        : 'network-write';
  const api = normalizeApiMapping(value.api);
  const args: CliArgSpec[] = [];
  if (Array.isArray(value.args)) {
    for (const entry of value.args) {
      if (!entry || typeof entry !== 'object') continue;
      const arg = entry as Record<string, unknown>;
      const name = String(arg.name ?? '').trim();
      if (!name) continue;
      const spec: CliArgSpec = { name, required: Boolean(arg.required) };
      if (arg.placeholder !== undefined) spec.placeholder = String(arg.placeholder);
      args.push(spec);
    }
  }
  const flags = Array.isArray(value.flags)
    ? value.flags.map(normalizeFlag).filter((entry): entry is CliFlagSpec => entry !== null)
    : [];
  const sampleFlags =
    value.sampleFlags && typeof value.sampleFlags === 'object'
      ? Object.fromEntries(
          Object.entries(value.sampleFlags as Record<string, unknown>)
            .filter(([, val]) => typeof val === 'string' || typeof val === 'boolean')
            .map(([key, val]) => [key, val as string | boolean]),
        )
      : {};
  const name = String(value.name ?? slug);
  const rawPath = String(value.path ?? '');
  const commandPath = rawPath || (/^osdi\b/.test(name) ? name : `osdi ${name}`);
  return {
    slug,
    name,
    path: commandPath,
    use: String(value.use ?? `osdi ${slug} [flags]`),
    category,
    short: String(value.short ?? ''),
    long: value.long === undefined ? undefined : String(value.long),
    safety,
    mode: value.mode === 'live-api' && api ? 'live-api' : 'sandbox',
    api: value.mode === 'live-api' ? api : undefined,
    args,
    flags,
    sampleArgs: Array.isArray(value.sampleArgs)
      ? value.sampleArgs.map((entry) => String(entry))
      : [],
    sampleFlags,
    sampleOutput:
      typeof value.sampleOutput === 'string' && value.sampleOutput.trim()
        ? value.sampleOutput
        : (FALLBACK_SAMPLE_OUTPUT[slug] ?? `osdi ${slug}\n(no sample output available)`),
  };
}

function loadCliSpec(): { document: CliSpecDocument; source: 'generated' | 'fallback' } {
  if (fs.existsSync(specFilePath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(specFilePath, 'utf8')) as Record<string, unknown>;
      const rawCommands = Array.isArray(parsed.commands) ? parsed.commands : [];
      const commands = rawCommands
        .map(normalizeCommand)
        .filter((entry): entry is CliCommandSpec => entry !== null);
      if (commands.length > 0) {
        return {
          document: { version: Number(parsed.version ?? 1), commands },
          source: 'generated',
        };
      }
    } catch {
      /* fall through to the MDX-derived fallback */
    }
  }
  return {
    document: { version: 1, commands: buildFallbackCommands() },
    source: 'fallback',
  };
}

const loaded = loadCliSpec();

export const hasGeneratedCliSpec = loaded.source === 'generated';

export const cliSpec: CliSpecDocument = loaded.document;

export function getCliCommands(): CliCommandSpec[] {
  return cliSpec.commands;
}

export function getCliCommand(slug: string): CliCommandSpec | undefined {
  return cliSpec.commands.find((command) => command.slug === slug);
}

export function getFallbackCliCommand(
  slug: string,
  title?: string,
  description?: string,
): CliCommandSpec {
  const existing = getCliCommand(slug);
  if (existing) return existing;
  const category = CATEGORY_BY_SLUG[slug] ?? 'ops';
  const api = FALLBACK_API_MAP[slug];
  const safety: CliCommandSpec['safety'] = READ_ONLY_SLUGS.has(slug)
    ? 'read-only'
    : slug === 'init'
      ? 'local-write'
      : 'network-write';
  const fallbackTitle = (title ?? slug).replace(/^osdi\s+/, '');
  return {
    slug,
    name: fallbackTitle,
    path: `osdi ${fallbackTitle}`,
    use: `osdi ${fallbackTitle} [flags]`,
    category,
    short: description ?? title ?? '',
    safety,
    mode: api ? 'live-api' : 'sandbox',
    api,
    args: [],
    flags: [],
    sampleArgs: FALLBACK_SAMPLE_ARGS[slug] ?? [],
    sampleFlags: FALLBACK_SAMPLE_FLAGS[slug] ?? {},
    sampleOutput:
      FALLBACK_SAMPLE_OUTPUT[slug] ??
      `${description ?? title ?? `osdi ${fallbackTitle}`}\n\n(Generate src/data/cli-spec.json for a full sample output.)`,
  };
}

export function getCliSections(): Array<CliSectionDef & { commands: CliCommandSpec[] }> {
  return CLI_SECTION_DEFS.map((section) => {
    const order = CATEGORY_ORDER[section.id];
    const commands = cliSpec.commands
      .filter((command) => command.category === section.id)
      .sort((a, b) => {
        const indexA = order.indexOf(a.slug);
        const indexB = order.indexOf(b.slug);
        if (indexA !== -1 || indexB !== -1) {
          if (indexA === -1) return 1;
          if (indexB === -1) return -1;
          return indexA - indexB;
        }
        return a.slug.localeCompare(b.slug);
      });
    return { ...section, commands };
  }).filter((section) => section.commands.length > 0);
}

/** Human-readable command prefix, tolerant of both `name` and `path` shapes. */
export function commandBinary(command: Pick<CliCommandSpec, 'slug' | 'name' | 'path'>): string {
  const candidate = (command.path || command.name || command.slug).trim();
  if (/^osdi(\s|$)/.test(candidate)) return candidate;
  return `osdi ${candidate}`;
}
