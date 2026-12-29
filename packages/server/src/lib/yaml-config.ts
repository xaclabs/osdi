import { parseDocument } from 'yaml';

/**
 * Pure TypeScript port of the authoritative OSDI YAML compiler
 * (`cli/internal/config/compile.go`).
 *
 * It parses a `<org>/.osdi` file map (path -> UTF-8 contents), resolves
 * cross-file references and repo_defaults inheritance, and emits the
 * canonical `manifest.ir.json` JSON shape (schema_version 1).
 */

export interface CompiledRepoRuleset {
  name: string;
  target: string;
  enforcement: string;
  include: string[];
  exclude: string[];
  bypass_actors: Array<{
    actor_type: string;
    actor_id?: number;
    bypass_mode: string;
  }>;
  rules: {
    deletion: boolean;
    non_fast_forward: boolean;
    required_linear_history: boolean;
    required_signatures: boolean;
    pull_request?: {
      required_approving_review_count: number;
      dismiss_stale_reviews_on_push: boolean;
      require_code_owner_review: boolean;
      require_last_push_approval: boolean;
      required_review_thread_resolution: boolean;
    };
    required_status_checks?: {
      strict_required_status_checks_policy: boolean;
      checks: string[];
    };
  };
}

export interface CompiledOrgConfig {
  schema_version: 1;
  github_org: string;
  commit_sha: string;
  compiled_at: number;
  organization: {
    display_name: string;
    description: string;
    website: string;
    discussion_repo: string;
    manage_org_members: boolean;
    prune_unmanaged_labels: boolean;
  };
  sources: Array<{
    provider: string;
    name: string;
    space_id: string;
    channel_id: string;
    kind: string;
    group_key: string;
  }>;
  members: Array<{
    key: string;
    name: string;
    github_login: string;
    identities: Record<string, string>;
    org_role: string;
    bio: string;
  }>;
  groups: Array<{
    key: string;
    kind: string;
    description: string;
    leads: string[];
    members: string[];
    github_team?: {
      slug: string;
      privacy: string;
      parent_team: string;
    };
  }>;
  repos: Array<{
    name: string;
    full_name: string;
    description: string;
    homepage: string;
    topics: string[];
    archived: boolean;
    owner_groups: string[];
    settings: {
      has_issues: boolean;
      has_discussions: boolean;
      has_wiki: boolean;
      has_projects: boolean;
      allow_squash_merge: boolean;
      allow_merge_commit: boolean;
      allow_rebase_merge: boolean;
      delete_branch_on_merge: boolean;
    };
    labels: Array<{ name: string; color: string; description: string }>;
    team_permissions: Record<string, string>;
    rulesets?: CompiledRepoRuleset[];
  }>;
}

export interface YamlDiagnostic {
  file: string;
  line: number;
  column: number;
  summary: string;
  detail: string;
}

function formatDiagnostics(diags: YamlDiagnostic[]): string {
  return diags
    .map((d) => {
      if (d.file) {
        return `${d.file}:${d.line}:${d.column}: ${d.summary}${d.detail ? `: ${d.detail}` : ''}`;
      }
      return `${d.summary}${d.detail ? `: ${d.detail}` : ''}`;
    })
    .join('\n');
}

export class YamlConfigError extends Error {
  constructor(readonly diagnostics: YamlDiagnostic[]) {
    super(formatDiagnostics(diagnostics));
    this.name = 'YamlConfigError';
  }
}

const DEFAULT_REPO_SETTINGS = {
  has_issues: true,
  has_discussions: false,
  has_wiki: false,
  has_projects: false,
  allow_squash_merge: true,
  allow_merge_commit: false,
  allow_rebase_merge: true,
  delete_branch_on_merge: true,
};

type SettingsShape = typeof DEFAULT_REPO_SETTINGS;

interface RawOrganization {
  github_org: string;
  display_name: string;
  description: string;
  website: string;
  osdi_endpoint: string;
  discussion_repo: string;
  manage_org_members: boolean;
  prune_unmanaged_labels: boolean;
  repo_defaults?: {
    label_sets: string[];
    has_issues?: boolean;
    has_discussions?: boolean;
    has_wiki?: boolean;
    has_projects?: boolean;
    allow_squash_merge?: boolean;
    allow_merge_commit?: boolean;
    allow_rebase_merge?: boolean;
    delete_branch_on_merge?: boolean;
    rulesets: Array<{ rawName: string; raw: RawRepoRuleset }>;
  };
}

interface RawSource {
  provider: string;
  name: string;
  space_id: string;
  channel_id: string;
  kind: string;
  group: string;
  hasGroup: boolean;
}

interface RawMember {
  name: string;
  github: string;
  orgRole?: string;
  bio: string;
  identities: Record<string, string>;
}

interface RawGroup {
  kind?: string;
  description: string;
  leads: string[];
  members: string[];
  github_team?: {
    slug: string;
    privacy?: string;
    parent_team: string;
  };
}

interface RawLabel {
  color: string;
  description: string;
}

interface RawBypassActor {
  actor_type: string;
  actor_id?: number;
  bypass_mode?: string;
}

interface RawPullRequest {
  required_approving_review_count?: number;
  dismiss_stale_reviews_on_push: boolean;
  require_code_owner_review: boolean;
  require_last_push_approval: boolean;
  required_review_thread_resolution: boolean;
}

interface RawRequiredStatusChecks {
  strict_required_status_checks_policy: boolean;
  checks: string[];
}

interface RawRulesetRules {
  deletion: boolean;
  non_fast_forward: boolean;
  required_linear_history: boolean;
  required_signatures: boolean;
  pull_request?: RawPullRequest;
  required_status_checks?: RawRequiredStatusChecks;
}

interface RawRepoRuleset {
  target?: string;
  enforcement?: string;
  includePresent: boolean;
  include: string[];
  exclude: string[];
  bypass_actors: RawBypassActor[];
  rules: RawRulesetRules;
}

interface RawRepo {
  description: string;
  homepage: string;
  topics: string[];
  archived: boolean;
  owners: string[];
  labelSetsPresent: boolean;
  labelSets: string[];
  labels: Array<{ rawName: string; raw: RawLabel }>;
  team_permissions: Array<{ rawKey: string; value: string }>;
  rulesets: Array<{ rawName: string; raw: RawRepoRuleset }>;
  has_issues?: boolean;
  has_discussions?: boolean;
  has_wiki?: boolean;
  has_projects?: boolean;
  allow_squash_merge?: boolean;
  allow_merge_commit?: boolean;
  allow_rebase_merge?: boolean;
  delete_branch_on_merge?: boolean;
}

interface ParsedFile {
  path: string;
  organization?: RawOrganization;
  sources: RawSource[];
  members: Array<{ rawKey: string; raw: RawMember }>;
  groups: Array<{ rawKey: string; raw: RawGroup }>;
  label_sets: Array<{ rawSetName: string; labels: Array<{ rawName: string; raw: RawLabel }> }>;
  repos: Array<{ rawKey: string; raw: RawRepo }>;
}

interface OrgEntity {
  raw: RawOrganization;
  file: string;
}
interface SourceEntity {
  raw: RawSource;
  file: string;
}
interface MemberEntity {
  key: string;
  raw: RawMember;
  file: string;
}
interface GroupEntity {
  key: string;
  raw: RawGroup;
  file: string;
}
interface LabelSetEntity {
  name: string;
  file: string;
  labels: Array<{ rawName: string; raw: RawLabel }>;
}
interface RepoEntity {
  name: string;
  raw: RawRepo;
  file: string;
}

interface Label {
  name: string;
  color: string;
  description: string;
}

interface SourceOut {
  provider: string;
  name: string;
  space_id: string;
  channel_id: string;
  kind: string;
  group_key: string;
}

type PlainObject = Record<string, unknown>;

function isPlainObject(value: unknown): value is PlainObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function sortedKeys(obj: Record<string, unknown>): string[] {
  return Object.keys(obj).sort();
}

function shouldIncludeFile(path: string): boolean {
  const normalized = path.replace(/\\/g, '/').replace(/^\.\//, '');
  const parts = normalized.split('/').filter((part) => part.length > 0);
  if (parts.length === 0) return false;
  const dirs = parts.slice(0, -1);
  if (
    dirs.some(
      (dir) =>
        dir.startsWith('.') || dir === 'infra' || dir === 'terraform' || dir === 'node_modules',
    )
  ) {
    return false;
  }
  const base = parts[parts.length - 1];
  if (base.startsWith('.')) return false;
  const lower = base.toLowerCase();
  return lower.endsWith('.yaml') || lower.endsWith('.yml');
}

class ParseDiags {
  readonly items: YamlDiagnostic[] = [];

  add(file: string, summary: string, detail: string, line = 1, column = 1): void {
    this.items.push({ file, line, column, summary, detail });
  }
}

function checkKnownFields(
  diags: ParseDiags,
  file: string,
  context: string,
  obj: PlainObject,
  allowed: readonly string[],
): void {
  const allowedSet = new Set(allowed);
  for (const key of Object.keys(obj)) {
    if (!allowedSet.has(key)) {
      diags.add(file, 'Unknown field', `unknown field ${JSON.stringify(key)} in ${context}`);
    }
  }
}

function readString(
  diags: ParseDiags,
  file: string,
  context: string,
  obj: PlainObject,
  key: string,
): string {
  const value = obj[key];
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string') {
    diags.add(file, 'Invalid value', `${context}.${key} must be a string`);
    return '';
  }
  return value;
}

function readOptionalString(
  diags: ParseDiags,
  file: string,
  context: string,
  obj: PlainObject,
  key: string,
): string | undefined {
  if (!Object.hasOwn(obj, key)) return undefined;
  const value = obj[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string') {
    diags.add(file, 'Invalid value', `${context}.${key} must be a string`);
    return undefined;
  }
  return value;
}

function readOptionalInt(
  diags: ParseDiags,
  file: string,
  context: string,
  obj: PlainObject,
  key: string,
): number | undefined {
  if (!Object.hasOwn(obj, key)) return undefined;
  const value = obj[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'number' || !Number.isInteger(value)) {
    diags.add(file, 'Invalid value', `${context}.${key} must be an integer`);
    return undefined;
  }
  return value;
}

function readBool(
  diags: ParseDiags,
  file: string,
  context: string,
  obj: PlainObject,
  key: string,
): boolean {
  const value = obj[key];
  if (value === undefined || value === null) return false;
  if (typeof value !== 'boolean') {
    diags.add(file, 'Invalid value', `${context}.${key} must be a boolean`);
    return false;
  }
  return value;
}

function readOptionalBool(
  diags: ParseDiags,
  file: string,
  context: string,
  obj: PlainObject,
  key: string,
): boolean | undefined {
  if (!Object.hasOwn(obj, key)) return undefined;
  const value = obj[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'boolean') {
    diags.add(file, 'Invalid value', `${context}.${key} must be a boolean`);
    return undefined;
  }
  return value;
}

function readStringArray(
  diags: ParseDiags,
  file: string,
  context: string,
  obj: PlainObject,
  key: string,
): string[] {
  const value = obj[key];
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) {
    diags.add(file, 'Invalid value', `${context}.${key} must be an array`);
    return [];
  }
  const out: string[] = [];
  for (let i = 0; i < value.length; i++) {
    const item = value[i];
    if (typeof item !== 'string') {
      diags.add(file, 'Invalid value', `${context}.${key}[${i}] must be a string`);
      continue;
    }
    out.push(item);
  }
  return out;
}

function readStringMap(
  diags: ParseDiags,
  file: string,
  context: string,
  obj: PlainObject,
  key: string,
): Record<string, string> {
  const value = obj[key];
  if (value === undefined || value === null) return {};
  if (!isPlainObject(value)) {
    diags.add(file, 'Invalid value', `${context}.${key} must be a mapping of strings`);
    return {};
  }
  const out: Record<string, string> = {};
  for (const mapKey of sortedKeys(value)) {
    const entry = value[mapKey];
    if (typeof entry !== 'string') {
      diags.add(file, 'Invalid value', `${context}.${key}.${mapKey} must be a string`);
      continue;
    }
    out[mapKey] = entry;
  }
  return out;
}

function readMapping(
  diags: ParseDiags,
  file: string,
  context: string,
  value: unknown,
): PlainObject | null {
  if (value === undefined || value === null) return {};
  if (!isPlainObject(value)) {
    diags.add(file, 'Invalid value', `${context} must be a mapping`);
    return null;
  }
  return value;
}

const ORG_FIELDS = [
  'github_org',
  'display_name',
  'description',
  'website',
  'osdi_endpoint',
  'discussion_repo',
  'manage_org_members',
  'prune_unmanaged_labels',
  'repo_defaults',
] as const;

const REPO_DEFAULTS_FIELDS = [
  'label_sets',
  'has_issues',
  'has_discussions',
  'has_wiki',
  'has_projects',
  'allow_squash_merge',
  'allow_merge_commit',
  'allow_rebase_merge',
  'delete_branch_on_merge',
  'rulesets',
] as const;

const SOURCE_FIELDS = ['provider', 'name', 'space_id', 'channel_id', 'kind', 'group'] as const;
const MEMBER_FIELDS = ['name', 'github', 'org_role', 'bio', 'identities'] as const;
const GROUP_FIELDS = ['kind', 'description', 'leads', 'members', 'github_team'] as const;
const GITHUB_TEAM_FIELDS = ['slug', 'privacy', 'parent_team'] as const;
const LABEL_FIELDS = ['color', 'description'] as const;
const REPO_FIELDS = [
  'description',
  'homepage',
  'topics',
  'archived',
  'owners',
  'label_sets',
  'labels',
  'team_permissions',
  'has_issues',
  'has_discussions',
  'has_wiki',
  'has_projects',
  'allow_squash_merge',
  'allow_merge_commit',
  'allow_rebase_merge',
  'delete_branch_on_merge',
  'rulesets',
] as const;
const RULESET_FIELDS = [
  'target',
  'enforcement',
  'include',
  'exclude',
  'bypass_actors',
  'rules',
] as const;
const BYPASS_ACTOR_FIELDS = ['actor_type', 'actor_id', 'bypass_mode'] as const;
const RULESET_RULES_FIELDS = [
  'deletion',
  'non_fast_forward',
  'required_linear_history',
  'required_signatures',
  'pull_request',
  'required_status_checks',
] as const;
const PULL_REQUEST_FIELDS = [
  'required_approving_review_count',
  'dismiss_stale_reviews_on_push',
  'require_code_owner_review',
  'require_last_push_approval',
  'required_review_thread_resolution',
] as const;
const REQUIRED_STATUS_CHECKS_FIELDS = ['strict_required_status_checks_policy', 'checks'] as const;
const TOP_LEVEL_FIELDS = [
  'organization',
  'sources',
  'members',
  'groups',
  'label_sets',
  'repos',
] as const;

function parseRawLabel(diags: ParseDiags, file: string, context: string, value: unknown): RawLabel {
  const obj = readMapping(diags, file, context, value);
  if (!obj) return { color: '', description: '' };
  checkKnownFields(diags, file, context, obj, LABEL_FIELDS);
  return {
    color: readString(diags, file, context, obj, 'color'),
    description: readString(diags, file, context, obj, 'description'),
  };
}

function parseRawOrganization(
  diags: ParseDiags,
  file: string,
  value: unknown,
): RawOrganization | undefined {
  if (value === undefined || value === null) return undefined;
  if (!isPlainObject(value)) {
    diags.add(file, 'Invalid value', 'organization must be a mapping');
    return undefined;
  }
  checkKnownFields(diags, file, 'organization', value, ORG_FIELDS);
  const raw: RawOrganization = {
    github_org: readString(diags, file, 'organization', value, 'github_org'),
    display_name: readString(diags, file, 'organization', value, 'display_name'),
    description: readString(diags, file, 'organization', value, 'description'),
    website: readString(diags, file, 'organization', value, 'website'),
    osdi_endpoint: readString(diags, file, 'organization', value, 'osdi_endpoint'),
    discussion_repo: readString(diags, file, 'organization', value, 'discussion_repo'),
    manage_org_members: readBool(diags, file, 'organization', value, 'manage_org_members'),
    prune_unmanaged_labels: readBool(diags, file, 'organization', value, 'prune_unmanaged_labels'),
  };
  const repoDefaultsValue = value.repo_defaults;
  if (repoDefaultsValue !== undefined && repoDefaultsValue !== null) {
    if (!isPlainObject(repoDefaultsValue)) {
      diags.add(file, 'Invalid value', 'organization.repo_defaults must be a mapping');
    } else {
      const ctx = 'organization.repo_defaults';
      checkKnownFields(diags, file, ctx, repoDefaultsValue, REPO_DEFAULTS_FIELDS);
      raw.repo_defaults = {
        label_sets: readStringArray(diags, file, ctx, repoDefaultsValue, 'label_sets'),
        has_issues: readOptionalBool(diags, file, ctx, repoDefaultsValue, 'has_issues'),
        has_discussions: readOptionalBool(diags, file, ctx, repoDefaultsValue, 'has_discussions'),
        has_wiki: readOptionalBool(diags, file, ctx, repoDefaultsValue, 'has_wiki'),
        has_projects: readOptionalBool(diags, file, ctx, repoDefaultsValue, 'has_projects'),
        allow_squash_merge: readOptionalBool(
          diags,
          file,
          ctx,
          repoDefaultsValue,
          'allow_squash_merge',
        ),
        allow_merge_commit: readOptionalBool(
          diags,
          file,
          ctx,
          repoDefaultsValue,
          'allow_merge_commit',
        ),
        allow_rebase_merge: readOptionalBool(
          diags,
          file,
          ctx,
          repoDefaultsValue,
          'allow_rebase_merge',
        ),
        delete_branch_on_merge: readOptionalBool(
          diags,
          file,
          ctx,
          repoDefaultsValue,
          'delete_branch_on_merge',
        ),
        rulesets: parseRawRulesetsMap(
          diags,
          file,
          'organization.repo_defaults.rulesets',
          repoDefaultsValue.rulesets,
        ),
      };
    }
  }
  return raw;
}

function parseRawSource(
  diags: ParseDiags,
  file: string,
  context: string,
  value: unknown,
): RawSource {
  const obj = readMapping(diags, file, context, value);
  if (!obj) {
    return {
      provider: '',
      name: '',
      space_id: '',
      channel_id: '',
      kind: '',
      group: '',
      hasGroup: false,
    };
  }
  checkKnownFields(diags, file, context, obj, SOURCE_FIELDS);
  return {
    provider: readString(diags, file, context, obj, 'provider'),
    name: readString(diags, file, context, obj, 'name'),
    space_id: readString(diags, file, context, obj, 'space_id'),
    channel_id: readString(diags, file, context, obj, 'channel_id'),
    kind: readString(diags, file, context, obj, 'kind'),
    group: readString(diags, file, context, obj, 'group'),
    hasGroup: Object.hasOwn(obj, 'group'),
  };
}

function parseRawMember(
  diags: ParseDiags,
  file: string,
  context: string,
  value: unknown,
): RawMember {
  const obj = readMapping(diags, file, context, value);
  if (!obj) return { name: '', github: '', bio: '', identities: {} };
  checkKnownFields(diags, file, context, obj, MEMBER_FIELDS);
  return {
    name: readString(diags, file, context, obj, 'name'),
    github: readString(diags, file, context, obj, 'github'),
    orgRole: readOptionalString(diags, file, context, obj, 'org_role'),
    bio: readString(diags, file, context, obj, 'bio'),
    identities: readStringMap(diags, file, context, obj, 'identities'),
  };
}

function parseRawGroup(diags: ParseDiags, file: string, context: string, value: unknown): RawGroup {
  const obj = readMapping(diags, file, context, value);
  if (!obj) return { description: '', leads: [], members: [] };
  checkKnownFields(diags, file, context, obj, GROUP_FIELDS);
  const raw: RawGroup = {
    kind: readOptionalString(diags, file, context, obj, 'kind'),
    description: readString(diags, file, context, obj, 'description'),
    leads: readStringArray(diags, file, context, obj, 'leads'),
    members: readStringArray(diags, file, context, obj, 'members'),
  };
  const teamValue = obj.github_team;
  if (teamValue !== undefined && teamValue !== null) {
    if (!isPlainObject(teamValue)) {
      diags.add(file, 'Invalid value', `${context}.github_team must be a mapping`);
    } else {
      const teamCtx = `${context}.github_team`;
      checkKnownFields(diags, file, teamCtx, teamValue, GITHUB_TEAM_FIELDS);
      raw.github_team = {
        slug: readString(diags, file, teamCtx, teamValue, 'slug'),
        privacy: readOptionalString(diags, file, teamCtx, teamValue, 'privacy'),
        parent_team: readString(diags, file, teamCtx, teamValue, 'parent_team'),
      };
    }
  }
  return raw;
}

function parseRawRulesetsMap(
  diags: ParseDiags,
  file: string,
  context: string,
  value: unknown,
): Array<{ rawName: string; raw: RawRepoRuleset }> {
  if (value === undefined || value === null) return [];
  if (!isPlainObject(value)) {
    diags.add(file, 'Invalid value', `${context} must be a mapping`);
    return [];
  }
  const out: Array<{ rawName: string; raw: RawRepoRuleset }> = [];
  for (const rawKey of sortedKeys(value)) {
    out.push({
      rawName: rawKey,
      raw: parseRawRepoRuleset(diags, file, `${context}.${rawKey}`, value[rawKey]),
    });
  }
  return out;
}

function parseRawRepoRuleset(
  diags: ParseDiags,
  file: string,
  context: string,
  value: unknown,
): RawRepoRuleset {
  const obj = readMapping(diags, file, context, value);
  if (!obj) {
    return {
      includePresent: false,
      include: [],
      exclude: [],
      bypass_actors: [],
      rules: {
        deletion: false,
        non_fast_forward: false,
        required_linear_history: false,
        required_signatures: false,
      },
    };
  }
  checkKnownFields(diags, file, context, obj, RULESET_FIELDS);
  const includePresent =
    Object.hasOwn(obj, 'include') && obj.include !== undefined && obj.include !== null;
  const raw: RawRepoRuleset = {
    target: readOptionalString(diags, file, context, obj, 'target'),
    enforcement: readOptionalString(diags, file, context, obj, 'enforcement'),
    includePresent,
    include: includePresent ? readStringArray(diags, file, context, obj, 'include') : [],
    exclude: readStringArray(diags, file, context, obj, 'exclude'),
    bypass_actors: [],
    rules: {
      deletion: false,
      non_fast_forward: false,
      required_linear_history: false,
      required_signatures: false,
    },
  };

  const actorsValue = obj.bypass_actors;
  if (actorsValue !== undefined && actorsValue !== null) {
    if (!Array.isArray(actorsValue)) {
      diags.add(file, 'Invalid value', `${context}.bypass_actors must be an array`);
    } else {
      for (let i = 0; i < actorsValue.length; i++) {
        const entry = actorsValue[i];
        const actorCtx = `${context}.bypass_actors[${i}]`;
        if (!isPlainObject(entry)) {
          diags.add(file, 'Invalid value', `${actorCtx} must be a mapping`);
          continue;
        }
        checkKnownFields(diags, file, actorCtx, entry, BYPASS_ACTOR_FIELDS);
        raw.bypass_actors.push({
          actor_type: readString(diags, file, actorCtx, entry, 'actor_type'),
          actor_id: readOptionalInt(diags, file, actorCtx, entry, 'actor_id'),
          bypass_mode: readOptionalString(diags, file, actorCtx, entry, 'bypass_mode'),
        });
      }
    }
  }

  const rulesValue = obj.rules;
  if (rulesValue !== undefined && rulesValue !== null) {
    if (!isPlainObject(rulesValue)) {
      diags.add(file, 'Invalid value', `${context}.rules must be a mapping`);
    } else {
      const rulesCtx = `${context}.rules`;
      checkKnownFields(diags, file, rulesCtx, rulesValue, RULESET_RULES_FIELDS);
      raw.rules.deletion = readBool(diags, file, rulesCtx, rulesValue, 'deletion');
      raw.rules.non_fast_forward = readBool(diags, file, rulesCtx, rulesValue, 'non_fast_forward');
      raw.rules.required_linear_history = readBool(
        diags,
        file,
        rulesCtx,
        rulesValue,
        'required_linear_history',
      );
      raw.rules.required_signatures = readBool(
        diags,
        file,
        rulesCtx,
        rulesValue,
        'required_signatures',
      );
      const prValue = rulesValue.pull_request;
      if (prValue !== undefined && prValue !== null) {
        if (!isPlainObject(prValue)) {
          diags.add(file, 'Invalid value', `${rulesCtx}.pull_request must be a mapping`);
        } else {
          const prCtx = `${rulesCtx}.pull_request`;
          checkKnownFields(diags, file, prCtx, prValue, PULL_REQUEST_FIELDS);
          raw.rules.pull_request = {
            required_approving_review_count: readOptionalInt(
              diags,
              file,
              prCtx,
              prValue,
              'required_approving_review_count',
            ),
            dismiss_stale_reviews_on_push: readBool(
              diags,
              file,
              prCtx,
              prValue,
              'dismiss_stale_reviews_on_push',
            ),
            require_code_owner_review: readBool(
              diags,
              file,
              prCtx,
              prValue,
              'require_code_owner_review',
            ),
            require_last_push_approval: readBool(
              diags,
              file,
              prCtx,
              prValue,
              'require_last_push_approval',
            ),
            required_review_thread_resolution: readBool(
              diags,
              file,
              prCtx,
              prValue,
              'required_review_thread_resolution',
            ),
          };
        }
      }
      const scValue = rulesValue.required_status_checks;
      if (scValue !== undefined && scValue !== null) {
        if (!isPlainObject(scValue)) {
          diags.add(file, 'Invalid value', `${rulesCtx}.required_status_checks must be a mapping`);
        } else {
          const scCtx = `${rulesCtx}.required_status_checks`;
          checkKnownFields(diags, file, scCtx, scValue, REQUIRED_STATUS_CHECKS_FIELDS);
          raw.rules.required_status_checks = {
            strict_required_status_checks_policy: readBool(
              diags,
              file,
              scCtx,
              scValue,
              'strict_required_status_checks_policy',
            ),
            checks: readStringArray(diags, file, scCtx, scValue, 'checks'),
          };
        }
      }
    }
  }
  return raw;
}

function parseRawRepo(diags: ParseDiags, file: string, context: string, value: unknown): RawRepo {
  const obj = readMapping(diags, file, context, value);
  if (!obj) {
    return {
      description: '',
      homepage: '',
      topics: [],
      archived: false,
      owners: [],
      labelSetsPresent: false,
      labelSets: [],
      labels: [],
      team_permissions: [],
      rulesets: [],
    };
  }
  checkKnownFields(diags, file, context, obj, REPO_FIELDS);
  const labelSetsPresent =
    Object.hasOwn(obj, 'label_sets') && obj.label_sets !== undefined && obj.label_sets !== null;
  const raw: RawRepo = {
    description: readString(diags, file, context, obj, 'description'),
    homepage: readString(diags, file, context, obj, 'homepage'),
    topics: readStringArray(diags, file, context, obj, 'topics'),
    archived: readBool(diags, file, context, obj, 'archived'),
    owners: readStringArray(diags, file, context, obj, 'owners'),
    labelSetsPresent,
    labelSets: labelSetsPresent ? readStringArray(diags, file, context, obj, 'label_sets') : [],
    labels: [],
    team_permissions: [],
    rulesets: parseRawRulesetsMap(diags, file, `${context}.rulesets`, obj.rulesets),
    has_issues: readOptionalBool(diags, file, context, obj, 'has_issues'),
    has_discussions: readOptionalBool(diags, file, context, obj, 'has_discussions'),
    has_wiki: readOptionalBool(diags, file, context, obj, 'has_wiki'),
    has_projects: readOptionalBool(diags, file, context, obj, 'has_projects'),
    allow_squash_merge: readOptionalBool(diags, file, context, obj, 'allow_squash_merge'),
    allow_merge_commit: readOptionalBool(diags, file, context, obj, 'allow_merge_commit'),
    allow_rebase_merge: readOptionalBool(diags, file, context, obj, 'allow_rebase_merge'),
    delete_branch_on_merge: readOptionalBool(diags, file, context, obj, 'delete_branch_on_merge'),
  };

  const labelsValue = obj.labels;
  if (labelsValue !== undefined && labelsValue !== null) {
    if (!isPlainObject(labelsValue)) {
      diags.add(file, 'Invalid value', `${context}.labels must be a mapping`);
    } else {
      for (const rawName of sortedKeys(labelsValue)) {
        raw.labels.push({
          rawName,
          raw: parseRawLabel(diags, file, `${context}.labels.${rawName}`, labelsValue[rawName]),
        });
      }
    }
  }

  const permissionsValue = obj.team_permissions;
  if (permissionsValue !== undefined && permissionsValue !== null) {
    if (!isPlainObject(permissionsValue)) {
      diags.add(file, 'Invalid value', `${context}.team_permissions must be a mapping`);
    } else {
      for (const rawKey of sortedKeys(permissionsValue)) {
        const perm = permissionsValue[rawKey];
        if (typeof perm !== 'string') {
          diags.add(
            file,
            'Invalid value',
            `${context}.team_permissions.${rawKey} must be a string`,
          );
          continue;
        }
        raw.team_permissions.push({ rawKey, value: perm });
      }
    }
  }
  return raw;
}

function parseFile(path: string, content: string, diags: ParseDiags): ParsedFile | null {
  const doc = parseDocument(content, { uniqueKeys: true, strict: true, version: '1.2' });
  if (doc.errors.length > 0) {
    for (const error of doc.errors) {
      const message = String(error.message ?? error).trim();
      let summary = 'Invalid YAML';
      if (/unique|duplicate|already defined/i.test(message)) summary = 'Duplicate key';
      else if (/did not find expected|found character that cannot start/i.test(message)) {
        summary = 'Invalid YAML syntax';
      }
      diags.add(path, summary, message);
    }
    return null;
  }
  let value: unknown;
  try {
    value = doc.toJS();
  } catch (error) {
    diags.add(path, 'Invalid YAML', (error as Error).message);
    return null;
  }
  if (value === undefined || value === null) {
    return { path, sources: [], members: [], groups: [], label_sets: [], repos: [] };
  }
  if (!isPlainObject(value)) {
    diags.add(path, 'Invalid YAML', 'top-level YAML document must be a mapping');
    return null;
  }
  checkKnownFields(diags, path, 'top-level document', value, TOP_LEVEL_FIELDS);

  const parsed: ParsedFile = {
    path,
    sources: [],
    members: [],
    groups: [],
    label_sets: [],
    repos: [],
  };

  if (Object.hasOwn(value, 'organization')) {
    parsed.organization = parseRawOrganization(diags, path, value.organization);
  }

  const sourcesValue = value.sources;
  if (sourcesValue !== undefined && sourcesValue !== null) {
    if (!Array.isArray(sourcesValue)) {
      diags.add(path, 'Invalid value', 'sources must be an array');
    } else {
      for (let i = 0; i < sourcesValue.length; i++) {
        parsed.sources.push(parseRawSource(diags, path, `sources[${i}]`, sourcesValue[i]));
      }
    }
  }

  if (value.members !== undefined && value.members !== null) {
    if (!isPlainObject(value.members)) {
      diags.add(path, 'Invalid value', 'members must be a mapping');
    } else {
      for (const rawKey of sortedKeys(value.members)) {
        parsed.members.push({
          rawKey,
          raw: parseRawMember(diags, path, `members.${rawKey}`, value.members[rawKey]),
        });
      }
    }
  }

  if (value.groups !== undefined && value.groups !== null) {
    if (!isPlainObject(value.groups)) {
      diags.add(path, 'Invalid value', 'groups must be a mapping');
    } else {
      for (const rawKey of sortedKeys(value.groups)) {
        parsed.groups.push({
          rawKey,
          raw: parseRawGroup(diags, path, `groups.${rawKey}`, value.groups[rawKey]),
        });
      }
    }
  }

  if (value.label_sets !== undefined && value.label_sets !== null) {
    if (!isPlainObject(value.label_sets)) {
      diags.add(path, 'Invalid value', 'label_sets must be a mapping');
    } else {
      for (const rawSetName of sortedKeys(value.label_sets)) {
        const setValue = value.label_sets[rawSetName];
        const setCtx = `label_sets.${rawSetName}`;
        if (setValue === undefined || setValue === null) {
          parsed.label_sets.push({ rawSetName, labels: [] });
          continue;
        }
        if (!isPlainObject(setValue)) {
          diags.add(path, 'Invalid value', `${setCtx} must be a mapping`);
          parsed.label_sets.push({ rawSetName, labels: [] });
          continue;
        }
        const labels: Array<{ rawName: string; raw: RawLabel }> = [];
        for (const rawLabelName of sortedKeys(setValue)) {
          labels.push({
            rawName: rawLabelName,
            raw: parseRawLabel(diags, path, `${setCtx}.${rawLabelName}`, setValue[rawLabelName]),
          });
        }
        parsed.label_sets.push({ rawSetName, labels });
      }
    }
  }

  if (value.repos !== undefined && value.repos !== null) {
    if (!isPlainObject(value.repos)) {
      diags.add(path, 'Invalid value', 'repos must be a mapping');
    } else {
      for (const rawKey of sortedKeys(value.repos)) {
        parsed.repos.push({
          rawKey,
          raw: parseRawRepo(diags, path, `repos.${rawKey}`, value.repos[rawKey]),
        });
      }
    }
  }

  return parsed;
}

function isHexColor6(value: string): boolean {
  return /^[0-9a-f]{6}$/.test(value);
}

function isValidGitHubLogin(value: string): boolean {
  if (value.length < 1 || value.length > 39) return false;
  if (value.startsWith('-') || value.endsWith('-')) return false;
  if (value.includes('--')) return false;
  return /^[a-z0-9-]+$/.test(value);
}

function applyRawSettings(
  base: SettingsShape,
  overrides: {
    has_issues?: boolean;
    has_discussions?: boolean;
    has_wiki?: boolean;
    has_projects?: boolean;
    allow_squash_merge?: boolean;
    allow_merge_commit?: boolean;
    allow_rebase_merge?: boolean;
    delete_branch_on_merge?: boolean;
  },
): SettingsShape {
  return {
    has_issues: overrides.has_issues ?? base.has_issues,
    has_discussions: overrides.has_discussions ?? base.has_discussions,
    has_wiki: overrides.has_wiki ?? base.has_wiki,
    has_projects: overrides.has_projects ?? base.has_projects,
    allow_squash_merge: overrides.allow_squash_merge ?? base.allow_squash_merge,
    allow_merge_commit: overrides.allow_merge_commit ?? base.allow_merge_commit,
    allow_rebase_merge: overrides.allow_rebase_merge ?? base.allow_rebase_merge,
    delete_branch_on_merge: overrides.delete_branch_on_merge ?? base.delete_branch_on_merge,
  };
}

const CANONICAL_ACTOR_TYPES: Record<string, string> = {
  repositoryrole: 'RepositoryRole',
  team: 'Team',
  integration: 'Integration',
  organizationadmin: 'OrganizationAdmin',
};

function canonicalActorType(value: string): string {
  const trimmed = value.trim();
  return CANONICAL_ACTOR_TYPES[trimmed.toLowerCase()] ?? trimmed;
}

function isValidActorType(value: string): boolean {
  return Object.hasOwn(CANONICAL_ACTOR_TYPES, value.trim().toLowerCase());
}

function canonicalStringList(input: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const value of input) {
    const trimmed = value.trim();
    if (trimmed === '' || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  out.sort();
  return out;
}

function rulesetIncludeDefault(target: string): string[] {
  return target.trim().toLowerCase() === 'tag' ? [] : ['~DEFAULT_BRANCH'];
}

function decodeRepoRuleset(
  add: (file: string, summary: string, detail: string) => void,
  file: string,
  name: string,
  raw: RawRepoRuleset,
): CompiledRepoRuleset {
  let target = 'branch';
  if (raw.target !== undefined) {
    target = raw.target.trim().toLowerCase();
    if (target !== 'branch' && target !== 'tag') {
      add(
        file,
        'Invalid ruleset target',
        `ruleset ${JSON.stringify(name)} target ${JSON.stringify(target)} must be branch or tag`,
      );
    }
  }
  let enforcement = 'active';
  if (raw.enforcement !== undefined) {
    enforcement = raw.enforcement.trim().toLowerCase();
    if (enforcement !== 'active' && enforcement !== 'evaluate' && enforcement !== 'disabled') {
      add(
        file,
        'Invalid ruleset enforcement',
        `ruleset ${JSON.stringify(name)} enforcement ${JSON.stringify(enforcement)} must be active, evaluate, or disabled`,
      );
    }
  }

  let include: string[];
  if (!raw.includePresent) {
    include = rulesetIncludeDefault(target);
  } else {
    const values: string[] = [];
    for (const value of raw.include) {
      const trimmed = value.trim();
      if (trimmed === '') {
        add(
          file,
          'Invalid ruleset include',
          `ruleset ${JSON.stringify(name)} include entries must be non-empty strings`,
        );
        continue;
      }
      values.push(trimmed);
    }
    include = canonicalStringList(values);
  }

  const excludeValues: string[] = [];
  for (const value of raw.exclude) {
    const trimmed = value.trim();
    if (trimmed === '') {
      add(
        file,
        'Invalid ruleset exclude',
        `ruleset ${JSON.stringify(name)} exclude entries must be non-empty strings`,
      );
      continue;
    }
    excludeValues.push(trimmed);
  }

  const actors: CompiledRepoRuleset['bypass_actors'] = [];
  for (const rawActor of raw.bypass_actors) {
    const actorType = rawActor.actor_type.trim();
    if (actorType === '') {
      add(
        file,
        'Missing ruleset actor_type',
        `ruleset ${JSON.stringify(name)} bypass actor must declare actor_type`,
      );
      continue;
    }
    if (!isValidActorType(actorType)) {
      add(
        file,
        'Invalid ruleset actor_type',
        `ruleset ${JSON.stringify(name)} actor_type ${JSON.stringify(actorType)} must be RepositoryRole, Team, Integration, or OrganizationAdmin`,
      );
      continue;
    }
    let bypassMode = 'always';
    if (rawActor.bypass_mode !== undefined) {
      bypassMode = rawActor.bypass_mode.trim().toLowerCase();
      if (bypassMode !== 'always' && bypassMode !== 'pull_request') {
        add(
          file,
          'Invalid ruleset bypass_mode',
          `ruleset ${JSON.stringify(name)} bypass_mode ${JSON.stringify(bypassMode)} must be always or pull_request`,
        );
        continue;
      }
    }
    const actor: CompiledRepoRuleset['bypass_actors'][number] = {
      actor_type: canonicalActorType(actorType),
      ...(rawActor.actor_id !== undefined && rawActor.actor_id !== 0
        ? { actor_id: rawActor.actor_id }
        : {}),
      bypass_mode: bypassMode,
    };
    actors.push(actor);
  }
  actors.sort((a, b) => {
    if (a.actor_type !== b.actor_type) return a.actor_type < b.actor_type ? -1 : 1;
    const aid = a.actor_id ?? 0;
    const bid = b.actor_id ?? 0;
    if (aid !== bid) return aid - bid;
    if (a.bypass_mode !== b.bypass_mode) return a.bypass_mode < b.bypass_mode ? -1 : 1;
    return 0;
  });

  const rules: CompiledRepoRuleset['rules'] = {
    deletion: raw.rules.deletion,
    non_fast_forward: raw.rules.non_fast_forward,
    required_linear_history: raw.rules.required_linear_history,
    required_signatures: raw.rules.required_signatures,
  };
  if (raw.rules.pull_request) {
    const pr = raw.rules.pull_request;
    const count = pr.required_approving_review_count ?? 0;
    if (count < 0 || count > 10) {
      add(
        file,
        'Invalid required_approving_review_count',
        `ruleset ${JSON.stringify(name)} required_approving_review_count ${count} must be between 0 and 10`,
      );
    }
    rules.pull_request = {
      required_approving_review_count: count,
      dismiss_stale_reviews_on_push: pr.dismiss_stale_reviews_on_push,
      require_code_owner_review: pr.require_code_owner_review,
      require_last_push_approval: pr.require_last_push_approval,
      required_review_thread_resolution: pr.required_review_thread_resolution,
    };
  }
  if (raw.rules.required_status_checks) {
    const sc = raw.rules.required_status_checks;
    const checks: string[] = [];
    for (const value of sc.checks) {
      const trimmed = value.trim();
      if (trimmed === '') {
        add(
          file,
          'Invalid required status check',
          `ruleset ${JSON.stringify(name)} checks entries must be non-empty strings`,
        );
        continue;
      }
      checks.push(trimmed);
    }
    rules.required_status_checks = {
      strict_required_status_checks_policy: sc.strict_required_status_checks_policy,
      checks: canonicalStringList(checks),
    };
  }

  return {
    name: name.trim(),
    target,
    enforcement,
    include: canonicalStringList(include),
    exclude: canonicalStringList(excludeValues),
    bypass_actors: actors,
    rules,
  };
}

function decodeRulesetsMap(
  add: (file: string, summary: string, detail: string) => void,
  file: string,
  context: string,
  rawRulesets: Array<{ rawName: string; raw: RawRepoRuleset }>,
): Map<string, CompiledRepoRuleset> {
  const out = new Map<string, CompiledRepoRuleset>();
  const seenLower = new Map<string, string>();
  for (const { rawName, raw } of rawRulesets) {
    const name = rawName.trim();
    if (name === '') {
      add(file, 'Invalid ruleset name', `${context} contains an empty ruleset name`);
      continue;
    }
    const lower = name.toLowerCase();
    const prev = seenLower.get(lower);
    if (prev !== undefined) {
      add(
        file,
        'Duplicate ruleset',
        `${context} ruleset ${JSON.stringify(name)} duplicates ${JSON.stringify(prev)}`,
      );
      continue;
    }
    seenLower.set(lower, name);
    out.set(name, decodeRepoRuleset(add, file, name, raw));
  }
  return out;
}

export interface CompileYamlConfigOptions {
  expectedOrg?: string;
  commitSha: string;
  compiledAt?: number;
}

export function compileYamlConfig(
  files: Record<string, string>,
  opts: CompileYamlConfigOptions,
): CompiledOrgConfig {
  const entries = Object.keys(files)
    .map((path) => ({ rawPath: path, path: path.replace(/\\/g, '/').replace(/^\.\//, '') }))
    .filter((entry) => shouldIncludeFile(entry.path))
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));

  if (entries.length === 0) {
    throw new YamlConfigError([
      {
        file: '',
        line: 1,
        column: 1,
        summary: 'No YAML files found',
        detail: 'directory does not contain any *.yaml or *.yml files',
      },
    ]);
  }

  const parseDiags = new ParseDiags();
  const parsedFiles: ParsedFile[] = [];
  for (const entry of entries) {
    const content = files[entry.rawPath];
    if (typeof content !== 'string') {
      parseDiags.add(entry.path, 'Failed to read YAML file', 'file contents missing');
      continue;
    }
    const parsed = parseFile(entry.path, content, parseDiags);
    if (parsed) parsedFiles.push(parsed);
  }
  if (parseDiags.items.length > 0) {
    throw new YamlConfigError(sortAndDedupe(parseDiags.items));
  }

  // ---- Build entities across all files ----
  const semanticDiags: YamlDiagnostic[] = [];
  const add = (file: string, summary: string, detail: string) => {
    semanticDiags.push({ file, line: 1, column: 1, summary, detail });
  };

  let org: OrgEntity | null = null;
  const sources: SourceEntity[] = [];
  const members: MemberEntity[] = [];
  const groups: GroupEntity[] = [];
  const labelSets: LabelSetEntity[] = [];
  const repos: RepoEntity[] = [];

  const memberKeys = new Set<string>();
  const groupKeys = new Set<string>();
  const labelSetNames = new Set<string>();
  const repoNames = new Map<string, string>();

  for (const pf of parsedFiles) {
    if (pf.organization) {
      if (org) {
        add(
          pf.path,
          'Duplicate organization',
          'only one organization declaration is allowed per .osdi directory',
        );
      } else {
        org = { raw: pf.organization, file: pf.path };
      }
    }

    for (const source of pf.sources) {
      sources.push({ raw: source, file: pf.path });
    }

    for (const { rawKey, raw } of pf.members) {
      const key = rawKey.trim();
      if (key === '') {
        add(pf.path, 'Invalid member key', 'member key must not be empty');
        continue;
      }
      if (memberKeys.has(key)) {
        add(pf.path, 'Duplicate member', `member ${JSON.stringify(key)} is already declared`);
        continue;
      }
      memberKeys.add(key);
      members.push({ key, raw, file: pf.path });
    }

    for (const { rawKey, raw } of pf.groups) {
      const key = rawKey.trim();
      if (key === '') {
        add(pf.path, 'Invalid group key', 'group key must not be empty');
        continue;
      }
      if (groupKeys.has(key)) {
        add(pf.path, 'Duplicate group', `group ${JSON.stringify(key)} is already declared`);
        continue;
      }
      groupKeys.add(key);
      groups.push({ key, raw, file: pf.path });
    }

    for (const { rawSetName, labels } of pf.label_sets) {
      const setName = rawSetName.trim();
      if (setName === '') {
        add(pf.path, 'Invalid label_set key', 'label_set name must not be empty');
        continue;
      }
      if (labelSetNames.has(setName)) {
        add(
          pf.path,
          'Duplicate label_set',
          `label_set ${JSON.stringify(setName)} is already declared`,
        );
        continue;
      }
      labelSetNames.add(setName);
      labelSets.push({ name: setName, file: pf.path, labels });
    }

    for (const { rawKey, raw } of pf.repos) {
      const name = rawKey.trim();
      if (name === '') {
        add(pf.path, 'Invalid repo name', 'repo name must not be empty');
        continue;
      }
      if (name.includes('/')) {
        add(pf.path, 'Invalid repo name', `repo name ${JSON.stringify(name)} must not contain '/'`);
        continue;
      }
      const lower = name.toLowerCase();
      if (repoNames.has(lower)) {
        add(
          pf.path,
          'Duplicate repo',
          `repo ${JSON.stringify(name)} is already declared (first as ${JSON.stringify(repoNames.get(lower))})`,
        );
        continue;
      }
      repoNames.set(lower, name);
      repos.push({ name, raw, file: pf.path });
    }
  }

  // ---- Decode label sets ----
  const decodeLabel = (file: string, name: string, raw: RawLabel): Label => {
    const rawColor = raw.color.trim();
    const color = (rawColor.startsWith('#') ? rawColor.slice(1) : rawColor).toLowerCase();
    if (color === '') {
      add(
        file,
        'Missing label color',
        `label ${JSON.stringify(name)} must declare a non-empty color`,
      );
    } else if (!isHexColor6(color)) {
      add(
        file,
        'Invalid label color',
        `label ${JSON.stringify(name)} color ${JSON.stringify(color)} must be 6 hexadecimal digits (e.g. d73a4a)`,
      );
    }
    return { name, color, description: raw.description };
  };

  const decodeLabelEntities = (
    file: string,
    entities: Array<{ rawName: string; raw: RawLabel }>,
    context: string,
  ): Label[] => {
    const seenLower = new Map<string, string>();
    const labels: Label[] = [];
    for (const entity of entities) {
      const name = entity.rawName.trim();
      if (name === '') {
        add(file, 'Invalid label name', `label name in ${context} must not be empty`);
        continue;
      }
      const lower = name.toLowerCase();
      if (seenLower.has(lower)) {
        add(
          file,
          'Duplicate label',
          `label ${JSON.stringify(name)} is declared more than once in ${context} (duplicates ${JSON.stringify(seenLower.get(lower))})`,
        );
        continue;
      }
      seenLower.set(lower, name);
      labels.push(decodeLabel(file, name, entity.raw));
    }
    labels.sort((a, b) => {
      const al = a.name.toLowerCase();
      const bl = b.name.toLowerCase();
      if (al !== bl) return al < bl ? -1 : 1;
      return a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
    });
    return labels;
  };

  const labelSetLabels = new Map<string, Label[]>();
  for (const ls of labelSets) {
    labelSetLabels.set(
      ls.name,
      decodeLabelEntities(ls.file, ls.labels, `label_set ${JSON.stringify(ls.name)}`),
    );
  }

  // ---- Organization ----
  let orgName = '';
  let displayName = '';
  let description = '';
  let website = '';
  let discussionRepo = '';
  let manageOrgMembers = false;
  let pruneUnmanagedLabels = false;
  const defaultsLabelSets: string[] = [];
  let defaultsSettings: SettingsShape = { ...DEFAULT_REPO_SETTINGS };
  let defaultsRulesets = new Map<string, CompiledRepoRuleset>();

  if (!org) {
    add(
      '',
      'Missing organization',
      'exactly one organization mapping with github_org is required in the .osdi directory',
    );
  } else {
    const rawOrg = org.raw;
    orgName = rawOrg.github_org.trim().toLowerCase();
    if (orgName === '') {
      add(org.file, 'Missing github_org', 'organization must declare a non-empty github_org');
    } else if (!isValidGitHubLogin(orgName)) {
      add(
        org.file,
        'Invalid github_org',
        `github_org ${JSON.stringify(orgName)} is not a valid GitHub organization login`,
      );
    }
    displayName = rawOrg.display_name !== '' ? rawOrg.display_name : orgName;
    description = rawOrg.description;
    website = rawOrg.website;
    discussionRepo = `${orgName}/.osdi`;
    if (rawOrg.discussion_repo !== '') {
      let value = rawOrg.discussion_repo.trim();
      if (value === '') value = '.osdi';
      if (value.includes('/')) {
        discussionRepo = value.replace(/^\/+|\/+$/g, '').toLowerCase();
      } else {
        discussionRepo = `${orgName}/${value.replace(/^\/+|\/+$/g, '').toLowerCase()}`;
      }
    }
    manageOrgMembers = rawOrg.manage_org_members;
    pruneUnmanagedLabels = rawOrg.prune_unmanaged_labels;

    if (rawOrg.repo_defaults) {
      const rd = rawOrg.repo_defaults;
      for (const ref of rd.label_sets) {
        const refName = ref.trim();
        if (refName === '') {
          add(
            org.file,
            'Invalid label_set reference',
            'label_sets entries must be non-empty label set names',
          );
          continue;
        }
        if (!labelSetNames.has(refName)) {
          add(
            org.file,
            'Unknown label_set reference',
            `label_set ${JSON.stringify(refName)} is not declared`,
          );
          continue;
        }
        defaultsLabelSets.push(refName);
      }
      defaultsSettings = applyRawSettings(defaultsSettings, rd);
      defaultsRulesets = decodeRulesetsMap(
        add,
        org.file,
        'organization.repo_defaults.rulesets',
        rd.rulesets,
      );
    }
  }

  const expectedOrg = opts.expectedOrg?.trim().toLowerCase();
  if (expectedOrg && orgName !== expectedOrg) {
    add(
      org?.file ?? '',
      'Organization mismatch',
      `github_org ${JSON.stringify(orgName)} does not match expected org ${JSON.stringify(expectedOrg)}`,
    );
  }

  // ---- Members ----
  const membersByKey = new Map<string, CompiledOrgConfig['members'][number]>();
  const memberLoginByKey = new Map<string, string>();
  const loginToMemberKey = new Map<string, string>();
  for (const me of members) {
    const member: CompiledOrgConfig['members'][number] = {
      key: me.key,
      name: me.raw.name,
      github_login: '',
      identities: {},
      org_role: 'member',
      bio: me.raw.bio,
    };
    const login = me.raw.github.trim().toLowerCase();
    if (login === '') {
      add(
        me.file,
        'Missing github handle',
        `member ${JSON.stringify(me.key)} must declare a non-empty github field`,
      );
    } else if (!isValidGitHubLogin(login)) {
      add(
        me.file,
        'Invalid github login',
        `member ${JSON.stringify(me.key)} github ${JSON.stringify(login)} is not a valid GitHub login`,
      );
    }
    member.github_login = login;
    if (me.raw.orgRole !== undefined) {
      const role = me.raw.orgRole.trim().toLowerCase();
      if (role !== 'owner' && role !== 'member' && role !== 'emeritus') {
        add(
          me.file,
          'Invalid org_role',
          `member ${JSON.stringify(me.key)} org_role ${JSON.stringify(role)} must be one of owner, member, emeritus`,
        );
      } else {
        member.org_role = role;
      }
    }
    const identities: Record<string, string> = {};
    for (const key of Object.keys(me.raw.identities).sort()) {
      identities[key] = me.raw.identities[key];
    }
    member.identities = identities;
    if (login !== '') {
      const existing = loginToMemberKey.get(login);
      if (existing !== undefined && existing !== me.key) {
        add(
          me.file,
          'Duplicate github login',
          `members ${JSON.stringify(existing)} and ${JSON.stringify(me.key)} both map to github login ${JSON.stringify(login)}`,
        );
      } else {
        loginToMemberKey.set(login, me.key);
      }
    }
    membersByKey.set(me.key, member);
    memberLoginByKey.set(me.key, login);
  }

  // ---- Groups & GitHub teams ----
  const compiledGroups = new Map<string, CompiledOrgConfig['groups'][number]>();
  const teamSlugOwners = new Map<string, string>();
  const teams: Array<{ slug: string; parent: string; group: string; file: string }> = [];

  for (const ge of groups) {
    const group: CompiledOrgConfig['groups'][number] = {
      key: ge.key,
      kind: 'team',
      description: ge.raw.description,
      leads: [],
      members: [],
    };
    if (ge.raw.kind !== undefined) {
      const kind = ge.raw.kind.trim().toLowerCase();
      if (kind !== 'committee' && kind !== 'sig' && kind !== 'wg' && kind !== 'team') {
        add(
          ge.file,
          'Invalid group kind',
          `group ${JSON.stringify(ge.key)} kind ${JSON.stringify(kind)} must be one of committee, sig, wg, team`,
        );
      } else {
        group.kind = kind;
      }
    }
    if (ge.raw.github_team) {
      const rt = ge.raw.github_team;
      let slug = rt.slug.trim().toLowerCase();
      if (slug === '') slug = ge.key.toLowerCase();
      let privacy = 'closed';
      if (rt.privacy !== undefined) {
        privacy = rt.privacy.trim().toLowerCase();
        if (privacy !== 'closed' && privacy !== 'secret') {
          add(
            ge.file,
            'Invalid team privacy',
            `group ${JSON.stringify(ge.key)} github_team privacy ${JSON.stringify(privacy)} must be closed or secret`,
          );
        }
      }
      const parent = rt.parent_team.trim().toLowerCase();
      const prev = teamSlugOwners.get(slug);
      if (prev !== undefined && prev !== ge.key) {
        add(
          ge.file,
          'Duplicate github_team slug',
          `groups ${JSON.stringify(prev)} and ${JSON.stringify(ge.key)} both map to github_team slug ${JSON.stringify(slug)}`,
        );
      } else {
        teamSlugOwners.set(slug, ge.key);
      }
      group.github_team = { slug, privacy, parent_team: parent };
      teams.push({ slug, parent, group: ge.key, file: ge.file });
    }

    const resolveRefs = (field: string, refs: string[]): string[] => {
      const out: string[] = [];
      const seen = new Set<string>();
      for (const ref of refs) {
        const key = ref.trim();
        if (key === '') {
          add(ge.file, 'Invalid member reference', `${field} contains an empty member key`);
          continue;
        }
        if (!membersByKey.has(key)) {
          add(
            ge.file,
            'Unknown member reference',
            `${field} references member ${JSON.stringify(key)} which is not declared`,
          );
          continue;
        }
        const login = memberLoginByKey.get(key) ?? '';
        if (login === '') continue;
        if (seen.has(login)) continue;
        seen.add(login);
        out.push(login);
      }
      out.sort();
      return out;
    };
    group.leads = resolveRefs('leads', ge.raw.leads);
    group.members = resolveRefs('members', ge.raw.members);
    compiledGroups.set(ge.key, group);
  }

  // Validate parent_team references and detect cycles.
  const parentBySlug = new Map<string, string>();
  for (const team of teams) parentBySlug.set(team.slug, team.parent);
  const sortedTeams = [...teams].sort((a, b) => {
    if (a.slug !== b.slug) return a.slug < b.slug ? -1 : 1;
    return a.group < b.group ? -1 : a.group > b.group ? 1 : 0;
  });
  for (const team of sortedTeams) {
    if (team.parent === '') continue;
    if (!teamSlugOwners.has(team.parent)) {
      add(
        team.file,
        'Unknown parent_team',
        `github_team ${JSON.stringify(team.slug)} parent_team ${JSON.stringify(team.parent)} is not a declared github_team slug`,
      );
    }
  }
  for (const team of sortedTeams) {
    const parent = team.parent;
    if (parent === '') continue;
    if (parent === team.slug) {
      add(
        team.file,
        'Invalid parent_team',
        `github_team ${JSON.stringify(team.slug)} cannot be its own parent`,
      );
      continue;
    }
    const visited = new Set<string>([team.slug]);
    let current = parent;
    while (current !== '') {
      if (visited.has(current)) {
        add(
          team.file,
          'Team parent cycle',
          `github_team ${JSON.stringify(team.slug)} parent_team chain forms a cycle`,
        );
        break;
      }
      visited.add(current);
      const next = parentBySlug.get(current);
      if (next === undefined) break;
      current = next;
    }
  }

  // ---- Sources ----
  const decodedSources: SourceOut[] = [];
  const sourceKeys = new Set<string>();
  const sourceTriples = new Map<string, string>();
  for (const se of sources) {
    const raw = se.raw;
    const provider = raw.provider.trim().toLowerCase();
    const name = raw.name.trim();
    if (provider === '') {
      add(se.file, 'Missing source provider', 'source must declare a non-empty provider');
    } else if (/[ \t\r\n]/.test(provider)) {
      add(
        se.file,
        'Invalid source provider',
        `source provider ${JSON.stringify(raw.provider)} must be a lowercase identifier`,
      );
    }
    if (name === '') {
      add(se.file, 'Missing source name', 'source must declare a non-empty name');
    }
    const source: SourceOut = {
      provider,
      name,
      space_id: '',
      channel_id: '',
      kind: '',
      group_key: '',
    };

    const dupKey = `${provider}/${name}`;
    if (sourceKeys.has(dupKey)) {
      add(
        se.file,
        'Duplicate source',
        `source ${provider} ${JSON.stringify(name)} is already declared`,
      );
    }
    sourceKeys.add(dupKey);

    if (raw.space_id.trim() === '') {
      add(
        se.file,
        'Missing source space_id',
        `source ${provider} ${JSON.stringify(name)} must declare a non-empty space_id`,
      );
    }
    if (raw.channel_id.trim() === '') {
      add(
        se.file,
        'Missing source channel_id',
        `source ${provider} ${JSON.stringify(name)} must declare a non-empty channel_id`,
      );
    }
    source.space_id = raw.space_id.trim();
    source.channel_id = raw.channel_id.trim();

    const kind = raw.kind.trim().toLowerCase();
    if (kind === '') {
      add(
        se.file,
        'Missing source kind',
        `source ${provider} ${JSON.stringify(name)} must declare kind (forum|channel)`,
      );
    } else if (kind !== 'forum' && kind !== 'channel') {
      add(
        se.file,
        'Invalid source kind',
        `source ${provider} ${JSON.stringify(name)} kind ${JSON.stringify(kind)} must be forum or channel`,
      );
    }
    source.kind = kind;

    const groupVal = raw.group.trim();
    if (groupVal !== '') {
      if (!groupKeys.has(groupVal)) {
        add(
          se.file,
          'Unknown group reference',
          `source ${provider} ${JSON.stringify(name)} group ${JSON.stringify(groupVal)} is not declared`,
        );
      } else {
        source.group_key = groupVal;
      }
    } else if (raw.hasGroup) {
      add(se.file, 'Invalid group reference', 'source group must reference a declared group key');
    }

    const triple = `${source.provider}\u0000${source.space_id}\u0000${source.channel_id}`;
    const prev = sourceTriples.get(triple);
    if (prev !== undefined && prev !== name) {
      add(
        se.file,
        'Duplicate source channel',
        `sources ${JSON.stringify(prev)} and ${JSON.stringify(name)} both target provider=${source.provider} space_id=${source.space_id} channel_id=${source.channel_id}`,
      );
    } else {
      sourceTriples.set(triple, name);
    }
    decodedSources.push(source);
  }

  // ---- Repos ----
  const validPermissions = new Set(['pull', 'triage', 'push', 'maintain', 'admin']);
  const decodedRepos: CompiledOrgConfig['repos'] = [];
  for (const re of repos) {
    const raw = re.raw;
    const settings = applyRawSettings(defaultsSettings, raw);
    const repo: CompiledOrgConfig['repos'][number] = {
      name: re.name,
      full_name: `${orgName}/${re.name}`.toLowerCase(),
      description: raw.description,
      homepage: raw.homepage,
      topics: [...raw.topics].sort(),
      archived: raw.archived,
      owner_groups: [],
      settings,
      labels: [],
      team_permissions: {},
    };

    const seenOwners = new Set<string>();
    for (const ref of raw.owners) {
      const key = ref.trim();
      if (key === '') {
        add(re.file, 'Invalid group reference', 'owners contains an empty group key');
        continue;
      }
      if (!groupKeys.has(key)) {
        add(re.file, 'Unknown group reference', `group ${JSON.stringify(key)} is not declared`);
        continue;
      }
      if (seenOwners.has(key)) continue;
      seenOwners.add(key);
      repo.owner_groups.push(key);
    }
    repo.owner_groups.sort();

    let labelSetRefs = [...defaultsLabelSets];
    if (raw.labelSetsPresent) {
      labelSetRefs = [];
      for (const ref of raw.labelSets) {
        const name = ref.trim();
        if (name === '') {
          add(
            re.file,
            'Invalid label_set reference',
            'label_sets entries must be non-empty label set names',
          );
          continue;
        }
        if (!labelSetNames.has(name)) {
          add(
            re.file,
            'Unknown label_set reference',
            `label_set ${JSON.stringify(name)} is not declared`,
          );
          continue;
        }
        labelSetRefs.push(name);
      }
    }

    const labelByName = new Map<string, Label>();
    for (const setName of labelSetRefs) {
      for (const lbl of labelSetLabels.get(setName) ?? []) {
        labelByName.set(lbl.name.toLowerCase(), lbl);
      }
    }
    const repoLabels = decodeLabelEntities(re.file, raw.labels, 'repo labels');
    for (const lbl of repoLabels) {
      labelByName.set(lbl.name.toLowerCase(), lbl);
    }
    const sortedLabelKeys = Array.from(labelByName.keys()).sort();
    for (const key of sortedLabelKeys) {
      const label = labelByName.get(key);
      if (label) repo.labels.push(label);
    }

    const seenPermSlugs = new Map<string, string>();
    const permissionsBySlug = new Map<string, string>();
    for (const { rawKey, value } of raw.team_permissions) {
      const slug = rawKey.trim().toLowerCase();
      const perm = value.trim().toLowerCase();
      if (slug === '') {
        add(re.file, 'Invalid team slug', 'team_permissions keys must be non-empty team slugs');
        continue;
      }
      const dup = seenPermSlugs.get(slug);
      if (dup !== undefined) {
        add(
          re.file,
          'Duplicate team_permissions key',
          `team_permissions key ${JSON.stringify(rawKey)} duplicates ${JSON.stringify(dup)}`,
        );
        continue;
      }
      seenPermSlugs.set(slug, rawKey);
      let valid = true;
      if (!validPermissions.has(perm)) {
        add(
          re.file,
          'Invalid team permission',
          `team permission ${JSON.stringify(perm)} for ${JSON.stringify(slug)} must be one of pull, triage, push, maintain, admin`,
        );
        valid = false;
      }
      if (!teamSlugOwners.has(slug)) {
        add(
          re.file,
          'Unknown github_team reference',
          `team_permissions references team slug ${JSON.stringify(slug)} which is not declared`,
        );
        valid = false;
      }
      if (valid) permissionsBySlug.set(slug, perm);
    }
    const teamPermissions: Record<string, string> = {};
    for (const slug of Array.from(permissionsBySlug.keys()).sort()) {
      const permission = permissionsBySlug.get(slug);
      if (permission !== undefined) teamPermissions[slug] = permission;
    }
    repo.team_permissions = teamPermissions;

    const rulesetMap = new Map<string, CompiledRepoRuleset>(defaultsRulesets);
    const repoSpecificRulesets = decodeRulesetsMap(
      add,
      re.file,
      `repo ${JSON.stringify(re.name)} rulesets`,
      raw.rulesets,
    );
    for (const [name, ruleset] of repoSpecificRulesets) {
      rulesetMap.set(name, ruleset);
    }
    if (rulesetMap.size > 0) {
      repo.rulesets = Array.from(rulesetMap.entries())
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([, ruleset]) => ruleset);
    }
    decodedRepos.push(repo);
  }

  if (semanticDiags.length > 0) {
    throw new YamlConfigError(sortAndDedupe(semanticDiags));
  }

  // ---- Assemble deterministic canonical IR ----
  const commitSha = opts.commitSha.trim() || 'local-uncommitted';
  const compiledAt = opts.compiledAt ?? Date.now();

  const membersList = Array.from(membersByKey.entries())
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([, member]) => member);

  const groupsList = Array.from(compiledGroups.entries())
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([, group]) => group);

  decodedSources.sort((a, b) => {
    if (a.provider !== b.provider) return a.provider < b.provider ? -1 : 1;
    if (a.name !== b.name) return a.name < b.name ? -1 : 1;
    return 0;
  });
  decodedRepos.sort((a, b) => {
    const al = a.name.toLowerCase();
    const bl = b.name.toLowerCase();
    if (al !== bl) return al < bl ? -1 : 1;
    return a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
  });

  return {
    schema_version: 1,
    github_org: orgName,
    commit_sha: commitSha,
    compiled_at: compiledAt,
    organization: {
      display_name: displayName,
      description,
      website,
      discussion_repo: discussionRepo,
      manage_org_members: manageOrgMembers,
      prune_unmanaged_labels: pruneUnmanagedLabels,
    },
    sources: decodedSources,
    members: membersList,
    groups: groupsList,
    repos: decodedRepos,
  };
}

function sortAndDedupe(diags: YamlDiagnostic[]): YamlDiagnostic[] {
  const sorted = [...diags].sort((a, b) => {
    if (a.file !== b.file) return a.file < b.file ? -1 : 1;
    if (a.line !== b.line) return a.line - b.line;
    if (a.column !== b.column) return a.column - b.column;
    if (a.summary !== b.summary) return a.summary < b.summary ? -1 : 1;
    if (a.detail !== b.detail) return a.detail < b.detail ? -1 : 1;
    return 0;
  });
  const deduped: YamlDiagnostic[] = [];
  for (const d of sorted) {
    const prev = deduped[deduped.length - 1];
    if (
      prev &&
      prev.file === d.file &&
      prev.line === d.line &&
      prev.column === d.column &&
      prev.summary === d.summary &&
      prev.detail === d.detail
    ) {
      continue;
    }
    deduped.push(d);
  }
  return deduped;
}
