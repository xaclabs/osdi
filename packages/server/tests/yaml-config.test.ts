import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app';
import type { OSDIEnv } from '../src/config';
import { runScheduled } from '../src/cron/scheduler';
import { hmacSha256Hex } from '../src/lib/crypto';
import { extractYamlFilesFromTarGz, fetchDotOsdiYamlFiles } from '../src/lib/tar-gz';
import { compileYamlConfig } from '../src/lib/yaml-config';
import { createTestDb } from './helpers/d1';
import { createTestEnv, TEST_WEBHOOK_SECRET } from './helpers/env';

const cleanups: Array<() => void> = [];
afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()!();
});

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function readExampleYamlFiles(): Record<string, string> {
  const root = fileURLToPath(new URL('../../../examples/dot-osdi', import.meta.url));
  const files: Record<string, string> = {};
  const walk = (dir: string, relative: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name.startsWith('.')) continue;
      const fullPath = path.join(dir, entry.name);
      const relativePath = relative ? `${relative}/${entry.name}` : entry.name;
      if (entry.isDirectory()) walk(fullPath, relativePath);
      else if (/\.ya?ml$/i.test(entry.name)) files[relativePath] = readFileSync(fullPath, 'utf8');
    }
  };
  walk(root, '');
  return files;
}

const SHA1 = '1111111111111111111111111111111111111111';
const SHA2 = '2222222222222222222222222222222222222222';

describe('compileYamlConfig golden parity', () => {
  it('compiles examples/dot-osdi YAML to the exact canonical IR shape', () => {
    const compiled = compileYamlConfig(readExampleYamlFiles(), {
      expectedOrg: 'ACME-CORE',
      commitSha: 'a1b2c3d4',
      compiledAt: 1797532800000,
    });
    expect(compiled).toEqual({
      schema_version: 1,
      github_org: 'acme-core',
      commit_sha: 'a1b2c3d4',
      compiled_at: 1797532800000,
      organization: {
        display_name: 'Acme Core',
        description: 'Core runtime and infrastructure',
        website: 'https://acme.dev',
        discussion_repo: 'acme-core/.osdi',
        manage_org_members: false,
        prune_unmanaged_labels: false,
      },
      sources: [
        {
          provider: 'discord',
          name: 'help-and-feedback',
          space_id: '123456789012345678',
          channel_id: '234567890123456789',
          kind: 'forum',
          group_key: 'sig-dx',
        },
      ],
      members: [
        {
          key: 'alice',
          name: 'Alice Chen',
          github_login: 'alice-gh',
          identities: { discord: '987654321098765432' },
          org_role: 'owner',
          bio: 'Runtime lead',
        },
        {
          key: 'bob',
          name: 'Bob Martinez',
          github_login: 'bob-gh',
          identities: { discord: '876543210987654321' },
          org_role: 'member',
          bio: 'Scheduler maintainer',
        },
        {
          key: 'carol',
          name: 'Carol Singh',
          github_login: 'carol-gh',
          identities: { discord: '765432109876543210' },
          org_role: 'member',
          bio: 'Runtime engineer',
        },
      ],
      groups: [
        {
          key: 'engineering',
          kind: 'team',
          description: 'Engineering leadership',
          leads: ['alice-gh'],
          members: ['bob-gh', 'carol-gh'],
          github_team: { slug: 'engineering', privacy: 'closed', parent_team: '' },
        },
        {
          key: 'sig-dx',
          kind: 'sig',
          description: 'Developer experience and community support',
          leads: ['carol-gh'],
          members: ['bob-gh'],
        },
        {
          key: 'sig-runtime',
          kind: 'sig',
          description: 'Core runtime and scheduler',
          leads: ['alice-gh'],
          members: ['bob-gh', 'carol-gh'],
          github_team: { slug: 'sig-runtime', privacy: 'closed', parent_team: 'engineering' },
        },
        {
          key: 'steering-committee',
          kind: 'committee',
          description: 'Cross-project technical steering',
          leads: ['alice-gh'],
          members: ['bob-gh', 'carol-gh'],
        },
      ],
      repos: [
        {
          name: 'cli',
          full_name: 'acme-core/cli',
          description: 'OSDI command-line interface',
          homepage: 'https://acme.dev/cli',
          topics: ['cli', 'go'],
          archived: false,
          owner_groups: ['sig-dx'],
          settings: {
            has_issues: true,
            has_discussions: false,
            has_wiki: false,
            has_projects: false,
            allow_squash_merge: true,
            allow_merge_commit: false,
            allow_rebase_merge: true,
            delete_branch_on_merge: true,
          },
          labels: [
            { name: 'bug', color: 'd73a4a', description: "Something isn't working" },
            { name: 'enhancement', color: 'a2eeef', description: 'New feature or request' },
            { name: 'good-first-issue', color: '7057ff', description: 'Good for newcomers' },
          ],
          team_permissions: { engineering: 'push' },
        },
        {
          name: 'engine',
          full_name: 'acme-core/engine',
          description: 'Core execution engine',
          homepage: 'https://acme.dev/engine',
          topics: ['go', 'runtime'],
          archived: false,
          owner_groups: ['sig-runtime'],
          settings: {
            has_issues: true,
            has_discussions: false,
            has_wiki: false,
            has_projects: false,
            allow_squash_merge: true,
            allow_merge_commit: false,
            allow_rebase_merge: true,
            delete_branch_on_merge: true,
          },
          labels: [
            { name: 'bug', color: 'd73a4a', description: "Something isn't working" },
            { name: 'enhancement', color: 'a2eeef', description: 'New feature or request' },
            { name: 'good-first-issue', color: '7057ff', description: 'Good for newcomers' },
            {
              name: 'sig/dx',
              color: '0e8a16',
              description: 'Developer experience and community support',
            },
            {
              name: 'sig/runtime',
              color: '1d76db',
              description: 'Core runtime and scheduler',
            },
            {
              name: 'sig/security',
              color: 'b60205',
              description: 'Security and disclosure',
            },
          ],
          team_permissions: { 'sig-runtime': 'maintain' },
        },
      ],
    });
  });

  it('rejects unknown keys, missing org, expected org mismatch, broken refs, cycles, and duplicate YAML keys', () => {
    const opts = { commitSha: SHA1, compiledAt: 1 };
    expect(() =>
      compileYamlConfig(
        { 'osdi.yaml': 'organization:\n  github_org: acme\n  bogus: true\n' },
        opts,
      ),
    ).toThrow(/Unknown field/);
    expect(() =>
      compileYamlConfig({ 'osdi.yaml': 'organization:\n  display_name: Acme\n' }, opts),
    ).toThrow(/Missing github_org/);
    expect(() =>
      compileYamlConfig(
        { 'osdi.yaml': 'organization:\n  github_org: acme\n' },
        { ...opts, expectedOrg: 'other' },
      ),
    ).toThrow(/Organization mismatch/);
    expect(() =>
      compileYamlConfig(
        {
          'osdi.yaml': 'organization:\n  github_org: acme\n',
          'members.yaml': 'members:\n  alice:\n    github: alice-gh\n',
          'groups.yaml': 'groups:\n  sig:\n    leads: [ghost]\n    members: [alice]\n',
        },
        opts,
      ),
    ).toThrow(/Unknown member reference/);
    expect(() =>
      compileYamlConfig(
        {
          'osdi.yaml': 'organization:\n  github_org: acme\n',
          'groups.yaml':
            'groups:\n  a:\n    github_team:\n      slug: a\n      parent_team: b\n  b:\n    github_team:\n      slug: b\n      parent_team: a\n',
        },
        opts,
      ),
    ).toThrow(/Team parent cycle/);
    expect(() =>
      compileYamlConfig(
        {
          'osdi.yaml': 'organization:\n  github_org: acme\n  github_org: other\n',
        },
        opts,
      ),
    ).toThrow(/Duplicate key/);
    expect(() =>
      compileYamlConfig(
        {
          'osdi.yaml': 'organization:\n  github_org: acme\n',
          'labels.yaml': 'label_sets:\n  base:\n    bug:\n      color: d73a4a\n',
          'repos/core.yaml': 'repos:\n  app:\n    owners: [missing]\n    label_sets: [nope]\n',
        },
        opts,
      ),
    ).toThrow(/Unknown group reference/);
  });

  it('expands label sets with later sets and repo labels overriding earlier ones', () => {
    const compiled = compileYamlConfig(
      {
        'osdi.yaml':
          'organization:\n  github_org: acme\n  repo_defaults:\n    label_sets: [base]\n    has_issues: false\n',
        'labels.yaml':
          'label_sets:\n  base:\n    common:\n      color: "111111"\n      description: base\n    zeta:\n      color: aaaaaa\n  extra:\n    common:\n      color: "222222"\n      description: extra\n    alpha:\n      color: bbbbbb\n',
        'repos/app.yaml':
          'repos:\n  app:\n    label_sets: [base, extra]\n    labels:\n      common:\n        color: "333333"\n        description: repo\n    has_issues: true\n  bare:\n    label_sets: []\n',
      },
      { commitSha: 'sha', compiledAt: 42 },
    );
    const app = compiled.repos.find((repo) => repo.name === 'app')!;
    expect(app.settings.has_issues).toBe(true);
    expect(app.labels).toEqual([
      { name: 'alpha', color: 'bbbbbb', description: '' },
      { name: 'common', color: '333333', description: 'repo' },
      { name: 'zeta', color: 'aaaaaa', description: '' },
    ]);
    const bare = compiled.repos.find((repo) => repo.name === 'bare')!;
    expect(bare.settings.has_issues).toBe(false);
    expect(bare.labels).toEqual([]);
  });
});

describe('compileYamlConfig rulesets parity', () => {
  const opts = { commitSha: 'sha', compiledAt: 42 };

  it('inherits, overrides, normalizes and sorts repository rulesets deterministically', () => {
    const compiled = compileYamlConfig(
      {
        'osdi.yaml': `organization:
  github_org: acme
  repo_defaults:
    rulesets:
      main:
        target: branch
        enforcement: active
        include: ["refs/heads/main", "~DEFAULT_BRANCH", "refs/heads/main"]
        exclude: ["refs/heads/tmp"]
        bypass_actors:
          - actor_type: Team
            actor_id: 42
            bypass_mode: pull_request
          - actor_type: RepositoryRole
            actor_id: 5
        rules:
          deletion: true
          non_fast_forward: true
          required_linear_history: true
          required_signatures: true
          pull_request:
            required_approving_review_count: 2
            dismiss_stale_reviews_on_push: true
            require_code_owner_review: true
            require_last_push_approval: true
            required_review_thread_resolution: true
          required_status_checks:
            strict_required_status_checks_policy: true
            checks: [test, build, test]
      release-tags:
        target: tag
        enforcement: evaluate
        include: ["v*"]
        rules:
          deletion: true
`,
        'repos/app.yaml': `repos:
  app:
    description: app
    rulesets:
      main:
        enforcement: disabled
      tag-guard:
        target: tag
        include: ["v*"]
        rules:
          deletion: true
`,
        'repos/plain.yaml': 'repos:\n  plain: {}\n',
      },
      opts,
    );
    const app = compiled.repos.find((repo) => repo.name === 'app')!;
    expect(app.rulesets?.map((rs) => rs.name)).toEqual(['main', 'release-tags', 'tag-guard']);
    expect(app.rulesets?.[0]).toEqual({
      name: 'main',
      target: 'branch',
      enforcement: 'disabled',
      include: ['~DEFAULT_BRANCH'],
      exclude: [],
      bypass_actors: [],
      rules: {
        deletion: false,
        non_fast_forward: false,
        required_linear_history: false,
        required_signatures: false,
      },
    });
    const inherited = app.rulesets?.[1];
    expect(inherited).toEqual({
      name: 'release-tags',
      target: 'tag',
      enforcement: 'evaluate',
      include: ['v*'],
      exclude: [],
      bypass_actors: [],
      rules: {
        deletion: true,
        non_fast_forward: false,
        required_linear_history: false,
        required_signatures: false,
      },
    });
    expect(app.rulesets?.[2]).toEqual({
      name: 'tag-guard',
      target: 'tag',
      enforcement: 'active',
      include: ['v*'],
      exclude: [],
      bypass_actors: [],
      rules: {
        deletion: true,
        non_fast_forward: false,
        required_linear_history: false,
        required_signatures: false,
      },
    });

    // Org-default rulesets are fully canonically normalized when inherited.
    const inheritedCompiled = compileYamlConfig(
      {
        'osdi.yaml': `organization:
  github_org: acme
  repo_defaults:
    rulesets:
      main:
        include: [b, a, b]
        exclude: [y, x]
        bypass_actors:
          - actor_type: Team
            actor_id: 9
          - actor_type: Integration
            actor_id: 3
            bypass_mode: pull_request
        rules:
          required_status_checks:
            checks: [z, a, m, a]
`,
        'repos/app.yaml': 'repos:\n  app: {}\n',
        'repos/tag.yaml':
          'repos:\n  tag:\n    rulesets:\n      tags:\n        target: tag\n        rules:\n          deletion: true\n',
      },
      opts,
    );
    const main = inheritedCompiled.repos.find((repo) => repo.name === 'app')!.rulesets?.[0];
    expect(main).toEqual({
      name: 'main',
      target: 'branch',
      enforcement: 'active',
      include: ['a', 'b'],
      exclude: ['x', 'y'],
      bypass_actors: [
        { actor_type: 'Integration', actor_id: 3, bypass_mode: 'pull_request' },
        { actor_type: 'Team', actor_id: 9, bypass_mode: 'always' },
      ],
      rules: {
        deletion: false,
        non_fast_forward: false,
        required_linear_history: false,
        required_signatures: false,
        required_status_checks: {
          strict_required_status_checks_policy: false,
          checks: ['a', 'm', 'z'],
        },
      },
    });
    const tagRuleset = inheritedCompiled.repos
      .find((repo) => repo.name === 'tag')!
      .rulesets?.find((rs) => rs.name === 'tags');
    expect(tagRuleset?.include).toEqual([]);
    // Omitting rulesets entirely must omit the key from compiled repos.
    const plainCompiled = compileYamlConfig(
      {
        'osdi.yaml': 'organization:\n  github_org: acme\n',
        'repos/plain.yaml': 'repos:\n  plain: {}\n',
      },
      opts,
    );
    const plain = plainCompiled.repos[0];
    expect(Object.hasOwn(plain, 'rulesets')).toBe(false);
    expect(JSON.stringify(plain)).not.toContain('rulesets');
  });

  it('rejects invalid ruleset fields, enums and value ranges', () => {
    const wrap = (rulesetYaml: string) =>
      `organization:\n  github_org: acme\nrepos:\n  app:\n    rulesets:\n      main:\n${rulesetYaml}`;
    expect(() => compileYamlConfig({ 'osdi.yaml': wrap('        bogus: true\n') }, opts)).toThrow(
      /Unknown field/,
    );
    expect(() => compileYamlConfig({ 'osdi.yaml': wrap('        target: repo\n') }, opts)).toThrow(
      /Invalid ruleset target/,
    );
    expect(() =>
      compileYamlConfig({ 'osdi.yaml': wrap('        enforcement: nope\n') }, opts),
    ).toThrow(/Invalid ruleset enforcement/);
    expect(() => compileYamlConfig({ 'osdi.yaml': wrap('        include: [""]\n') }, opts)).toThrow(
      /Invalid ruleset include/,
    );
    expect(() => compileYamlConfig({ 'osdi.yaml': wrap('        exclude: [""]\n') }, opts)).toThrow(
      /Invalid ruleset exclude/,
    );
    expect(() =>
      compileYamlConfig(
        { 'osdi.yaml': wrap('        bypass_actors:\n          - actor_type: Bogus\n') },
        opts,
      ),
    ).toThrow(/Invalid ruleset actor_type/);
    expect(() =>
      compileYamlConfig(
        {
          'osdi.yaml': wrap(
            '        bypass_actors:\n          - actor_type: Team\n            nope: 1\n',
          ),
        },
        opts,
      ),
    ).toThrow(/Unknown field/);
    expect(() =>
      compileYamlConfig(
        {
          'osdi.yaml': wrap(
            '        bypass_actors:\n          - actor_type: Team\n            bypass_mode: sometimes\n',
          ),
        },
        opts,
      ),
    ).toThrow(/Invalid ruleset bypass_mode/);
    expect(() =>
      compileYamlConfig(
        {
          'osdi.yaml': wrap(
            '        rules:\n          pull_request:\n            required_approving_review_count: 11\n',
          ),
        },
        opts,
      ),
    ).toThrow(/Invalid required_approving_review_count/);
    expect(() =>
      compileYamlConfig(
        {
          'osdi.yaml': wrap(
            '        rules:\n          required_status_checks:\n            checks: [""]\n',
          ),
        },
        opts,
      ),
    ).toThrow(/Invalid required status check/);
    expect(() =>
      compileYamlConfig(
        { 'osdi.yaml': wrap('        rules:\n          unknown_rule: true\n') },
        opts,
      ),
    ).toThrow(/Unknown field/);
    expect(() =>
      compileYamlConfig(
        {
          'osdi.yaml':
            'organization:\n  github_org: acme\n  repo_defaults:\n    rulesets:\n      "": {}\n',
        },
        opts,
      ),
    ).toThrow(/Invalid ruleset name/);
  });
});

function writeTarString(header: Uint8Array, offset: number, length: number, value: string): void {
  const bytes = encoder.encode(value);
  header.set(bytes.subarray(0, length), offset);
}

function writeTarOctal(header: Uint8Array, offset: number, length: number, value: number): void {
  const text = value.toString(8).padStart(length - 1, '0');
  writeTarString(header, offset, length, `${text}\0`);
}

function tarHeader(name: string, size: number, type = '0'): Uint8Array {
  const header = new Uint8Array(512);
  writeTarString(header, 0, 100, name);
  writeTarOctal(header, 100, 8, 0o644);
  writeTarOctal(header, 108, 8, 0);
  writeTarOctal(header, 116, 8, 0);
  writeTarOctal(header, 124, 12, size);
  writeTarOctal(header, 136, 12, 0);
  header.fill(0x20, 148, 156);
  header[156] = type.charCodeAt(0);
  writeTarString(header, 257, 6, 'ustar\0');
  writeTarString(header, 263, 2, '00');
  let checksum = 0;
  for (const byte of header) checksum += byte;
  const checksumText = checksum.toString(8).padStart(6, '0');
  writeTarString(header, 148, 8, `${checksumText}\0 `);
  return header;
}

async function buildTarGzEntries(
  entries: Array<{ name: string; content?: string; type?: string }>,
): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  for (const entry of entries) {
    const data = encoder.encode(entry.content ?? '');
    chunks.push(tarHeader(entry.name, data.length, entry.type ?? '0'));
    if (data.length > 0) {
      chunks.push(data);
      const pad = (512 - (data.length % 512)) % 512;
      if (pad > 0) chunks.push(new Uint8Array(pad));
    }
  }
  chunks.push(new Uint8Array(1024));
  const total = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
  const tar = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    tar.set(chunk, offset);
    offset += chunk.length;
  }
  const source = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(tar);
      controller.close();
    },
  });
  const compressed = source.pipeThrough(
    new CompressionStream('gzip') as unknown as ReadableWritablePair<Uint8Array, Uint8Array>,
  );
  return new Uint8Array(await new Response(compressed).arrayBuffer());
}

async function buildOrgTarGz(
  files: Record<string, string>,
  sha: string,
  org = 'acme-core',
): Promise<Uint8Array> {
  const root = `${org}-.osdi-${sha}`;
  return buildTarGzEntries(
    Object.entries(files).map(([name, content]) => ({ name: `${root}/${name}`, content })),
  );
}

describe('extractYamlFilesFromTarGz', () => {
  it('round-trips YAML files through a real gzip tar and ignores hidden/non-YAML entries', async () => {
    const root = `acme-core-.osdi-${SHA1}`;
    const gz = await buildTarGzEntries([
      { name: `${root}/osdi.yaml`, content: 'organization:\n  github_org: acme-core\n' },
      { name: `${root}/repos/core.yaml`, content: 'repos:\n  engine: {}\n' },
      { name: `${root}/.github/workflows/ci.yml`, content: 'on: push\n' },
      { name: `${root}/.hidden.yaml`, content: 'organization: nope\n' },
      { name: `${root}/README.md`, content: '# hi\n' },
      { name: `${root}/`, type: '5' },
    ]);
    const files = await extractYamlFilesFromTarGz(gz);
    expect(files).toEqual({
      'osdi.yaml': 'organization:\n  github_org: acme-core\n',
      'repos/core.yaml': 'repos:\n  engine: {}\n',
    });
    expect(decoder.decode(gz).length).toBeGreaterThan(0);
  });

  it('rejects path traversal, absolute paths, and symlink/hardlink entries', async () => {
    const root = `acme-core-.osdi-${SHA1}`;
    const traversal = await buildTarGzEntries([
      { name: `${root}/../evil.yaml`, content: 'organization: {}\n' },
    ]);
    await expect(extractYamlFilesFromTarGz(traversal)).rejects.toThrow(/traversal/i);

    const absolute = await buildTarGzEntries([{ name: '/etc/passwd.yaml', content: 'x' }]);
    await expect(extractYamlFilesFromTarGz(absolute)).rejects.toThrow(/relative/i);

    const symlink = await buildTarGzEntries([
      { name: `${root}/link.yaml`, content: '', type: '2' },
    ]);
    await expect(extractYamlFilesFromTarGz(symlink)).rejects.toThrow(/link/i);

    const hardlink = await buildTarGzEntries([
      { name: `${root}/link.yaml`, content: '', type: '1' },
    ]);
    await expect(extractYamlFilesFromTarGz(hardlink)).rejects.toThrow(/link/i);
  });

  it('supports PAX extended path records and sends auth/UA headers when fetching codeload', async () => {
    const root = `acme-core-.osdi-${SHA1}`;
    const paxBody = `path=${root}/repos/pax.yaml\n`;
    let paxLength = paxBody.length + 2;
    while (`${paxLength} ${paxBody}`.length !== paxLength) {
      paxLength = `${paxLength} ${paxBody}`.length;
    }
    const pax = `${paxLength} ${paxBody}`;
    const gz = await buildTarGzEntries([
      { name: 'PaxHeader', content: pax, type: 'x' },
      { name: `${root}/truncated.yaml`, content: 'repos:\n  pax: {}\n' },
    ]);
    const files = await extractYamlFilesFromTarGz(gz);
    expect(files).toEqual({ 'repos/pax.yaml': 'repos:\n  pax: {}\n' });

    let seenUrl = '';
    let seenAuth: string | null = null;
    let seenUa: string | null = null;
    const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
      seenUrl = String(input);
      const headers = new Headers(init?.headers);
      seenAuth = headers.get('authorization');
      seenUa = headers.get('user-agent');
      return new Response(gz as unknown as BodyInit, { status: 200 });
    }) as unknown as typeof fetch;
    const fetched = await fetchDotOsdiYamlFiles('acme-core', SHA1, { fetchImpl, token: 'tok-123' });
    expect(fetched).toEqual({ 'repos/pax.yaml': 'repos:\n  pax: {}\n' });
    expect(seenUrl).toBe(`https://codeload.github.com/acme-core/.osdi/tar.gz/${SHA1}`);
    expect(seenAuth).toBe('Bearer tok-123');
    expect(seenUa).toBe('osdi-worker');
  });
});

async function postGithubWebhook(
  app: ReturnType<typeof createApp>,
  env: OSDIEnv,
  event: string,
  payload: unknown,
) {
  const body = JSON.stringify(payload);
  const signature = `sha256=${await hmacSha256Hex(TEST_WEBHOOK_SECRET, body)}`;
  return app.request(
    '/webhooks/github',
    {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-github-event': event,
        'x-github-delivery': crypto.randomUUID(),
        'x-hub-signature-256': signature,
      },
      body,
    },
    env,
  );
}

function pushPayload(sha: string, overrides: Record<string, any> = {}) {
  return {
    ref: 'refs/heads/main',
    after: sha,
    deleted: false,
    repository: {
      name: '.osdi',
      full_name: 'Acme-Core/.osdi',
      default_branch: 'main',
      private: false,
      owner: { login: 'Acme-Core' },
    },
    organization: { login: 'Acme-Core' },
    sender: { login: 'Alice', type: 'User' },
    ...overrides,
  };
}

describe('push webhook org config sync', () => {
  it('syncs <org>/.osdi YAML on default-branch push and ignores other pushes', async () => {
    const { d1, close } = createTestDb();
    cleanups.push(close);
    const validTar = await buildOrgTarGz(readExampleYamlFiles(), SHA1);
    let fetchCount = 0;
    const fetchImpl = (async (input: RequestInfo | URL) => {
      const url = String(input);
      fetchCount++;
      if (url === `https://codeload.github.com/acme-core/.osdi/tar.gz/${SHA1}`) {
        return new Response(validTar as unknown as BodyInit, { status: 200 });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    }) as unknown as typeof fetch;
    const env = createTestEnv(d1, { OSDI_FETCH: fetchImpl });
    const app = createApp();

    const nonOsdi = await postGithubWebhook(
      app,
      env,
      'push',
      pushPayload(SHA1, {
        repository: {
          name: 'engine',
          full_name: 'Acme-Core/Engine',
          default_branch: 'main',
          private: false,
        },
      }),
    );
    expect(nonOsdi.status).toBe(200);
    expect(await nonOsdi.json()).toEqual({ ok: true, ignored: true, reason: 'non_osdi_push' });
    expect(fetchCount).toBe(0);

    const featureBranch = await postGithubWebhook(
      app,
      env,
      'push',
      pushPayload(SHA1, { ref: 'refs/heads/feature' }),
    );
    expect(featureBranch.status).toBe(200);
    expect(((await featureBranch.json()) as { ignored: boolean }).ignored).toBe(true);
    expect(fetchCount).toBe(0);

    const invalidSha = await postGithubWebhook(app, env, 'push', pushPayload('0'.repeat(40)));
    expect(invalidSha.status).toBe(200);
    expect(((await invalidSha.json()) as { ignored: boolean }).ignored).toBe(true);
    expect(fetchCount).toBe(0);

    const res = await postGithubWebhook(app, env, 'push', pushPayload(SHA1));
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, any>;
    expect(body).toMatchObject({
      ok: true,
      event: 'push',
      org: 'acme-core',
      commit_sha: SHA1,
      synced: true,
      error: null,
    });
    expect(fetchCount).toBe(1);

    const configRow = await d1
      .prepare('SELECT * FROM org_configs WHERE github_org = ?')
      .bind('acme-core')
      .first<Record<string, any>>();
    expect(configRow?.commit_sha).toBe(SHA1);
    expect(JSON.parse(configRow!.ir_json).github_org).toBe('acme-core');

    const task = await d1
      .prepare(
        "SELECT status, cursor, error_count, last_error FROM sync_tasks WHERE task_key = 'github:config:acme-core'",
      )
      .first<Record<string, any>>();
    expect(task).toMatchObject({
      status: 'idle',
      cursor: SHA1,
      error_count: 0,
      last_error: null,
    });

    const events = await d1
      .prepare(
        "SELECT event_type, summary, payload_json FROM events WHERE event_type = 'config.synced' AND github_org = 'acme-core'",
      )
      .all<{ event_type: string; summary: string; payload_json: string }>();
    expect(events.results).toHaveLength(1);
    expect(events.results[0].summary).toBe('Configuration synced for acme-core at 1111111');
    expect(JSON.parse(events.results[0].payload_json).commit_sha).toBe(SHA1);
  });

  it('preserves the previous healthy config and records last_error when YAML validation fails', async () => {
    const { d1, close } = createTestDb();
    cleanups.push(close);
    const goodTar = await buildOrgTarGz(readExampleYamlFiles(), SHA1);
    const badTar = await buildOrgTarGz(
      { 'osdi.yaml': 'organization:\n  github_org: acme-core\n  unknown_key: true\n' },
      SHA2,
    );
    const fetchImpl = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith(`/tar.gz/${SHA1}`))
        return new Response(goodTar as unknown as BodyInit, { status: 200 });
      if (url.endsWith(`/tar.gz/${SHA2}`))
        return new Response(badTar as unknown as BodyInit, { status: 200 });
      throw new Error(`Unexpected fetch: ${url}`);
    }) as unknown as typeof fetch;
    const env = createTestEnv(d1, { OSDI_FETCH: fetchImpl });
    const app = createApp();

    const first = await postGithubWebhook(app, env, 'push', pushPayload(SHA1));
    expect(((await first.json()) as { synced: boolean }).synced).toBe(true);
    const healthyRow = await d1
      .prepare('SELECT commit_sha, ir_json FROM org_configs WHERE github_org = ?')
      .bind('acme-core')
      .first<{ commit_sha: string; ir_json: string }>();

    const second = await postGithubWebhook(app, env, 'push', pushPayload(SHA2));
    expect(second.status).toBe(200);
    const body = (await second.json()) as { ok: boolean; synced: boolean; error: string };
    expect(body.ok).toBe(true);
    expect(body.synced).toBe(false);
    expect(body.error).toMatch(/Unknown field|osdi\.yaml/);

    const stillHealthy = await d1
      .prepare('SELECT commit_sha, ir_json FROM org_configs WHERE github_org = ?')
      .bind('acme-core')
      .first<{ commit_sha: string; ir_json: string }>();
    expect(stillHealthy).toEqual(healthyRow);

    const task = await d1
      .prepare(
        "SELECT status, cursor, error_count, last_error FROM sync_tasks WHERE task_key = 'github:config:acme-core'",
      )
      .first<{
        status: string;
        cursor: string | null;
        error_count: number;
        last_error: string | null;
      }>();
    expect(task?.status).toBe('error');
    expect(task?.cursor).toBe(SHA1);
    expect(task?.error_count).toBe(1);
    expect(task?.last_error).toMatch(/Unknown field/);

    const orgRes = await app.request('/api/v1/orgs/acme-core', { method: 'GET' }, env);
    expect(orgRes.status).toBe(200);
    expect(((await orgRes.json()) as { commit_sha: string }).commit_sha).toBe(SHA1);
  });

  it('immediately syncs <org>/.osdi on installation.created and does not fail webhook if fetch errors', async () => {
    const { d1, close } = createTestDb();
    cleanups.push(close);
    const tar = await buildOrgTarGz(readExampleYamlFiles(), SHA1);
    const fetchImpl = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === 'https://api.github.com/repos/acme-core/.osdi/commits/HEAD') {
        return new Response(JSON.stringify({ sha: SHA1 }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (url === `https://codeload.github.com/acme-core/.osdi/tar.gz/${SHA1}`) {
        return new Response(tar as unknown as BodyInit, { status: 200 });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    }) as unknown as typeof fetch;
    const env = createTestEnv(d1, { OSDI_FETCH: fetchImpl });
    const app = createApp();

    const res = await postGithubWebhook(app, env, 'installation', {
      action: 'created',
      installation: {
        id: 4242,
        account: { id: 101, login: 'acme-core', type: 'Organization' },
        created_at: '2026-09-01T00:00:00Z',
      },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { ok: boolean; config_synced?: boolean };
    expect(body.ok).toBe(true);
    expect(body.config_synced).toBe(true);

    const cfg = await d1
      .prepare('SELECT commit_sha FROM org_configs WHERE github_org = ?')
      .bind('acme-core')
      .first<{ commit_sha: string }>();
    expect(cfg?.commit_sha).toBe(SHA1);

    // If .osdi does not exist yet (404), installation webhook still returns 200 and records installation.
    const failingFetch = (async () =>
      new Response('Not Found', { status: 404 })) as unknown as typeof fetch;
    const env2 = createTestEnv(d1, { OSDI_FETCH: failingFetch });
    const res2 = await postGithubWebhook(app, env2, 'installation', {
      action: 'unsuspend',
      installation: {
        id: 4242,
        account: { id: 101, login: 'acme-core', type: 'Organization' },
        created_at: '2026-09-01T00:00:00Z',
      },
    });
    expect(res2.status).toBe(200);
    const body2 = (await res2.json()) as { ok: boolean; config_synced?: boolean };
    expect(body2.ok).toBe(true);
    expect(body2.config_synced).toBe(false);
  });
});

describe('fallback cron github:config:<org>', () => {
  it('performs initial sync on 200 and uses ETag 304 fast path without fetching the tarball', async () => {
    const { d1, close } = createTestDb();
    cleanups.push(close);
    const now = Date.parse('2026-09-01T00:00:00.000Z');
    const tar = await buildOrgTarGz(readExampleYamlFiles(), SHA1);
    const env = createTestEnv(d1, { config: { orgs: ['acme-core'] } });
    let commitCalls = 0;
    let tarCalls = 0;
    const ifNoneMatchValues: Array<string | null> = [];
    const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const headers = new Headers(init?.headers);
      if (url === 'https://api.github.com/repos/acme-core/.osdi/commits/main') {
        commitCalls++;
        const ifNoneMatch = headers.get('if-none-match');
        ifNoneMatchValues.push(ifNoneMatch);
        if (ifNoneMatch === '"commit-etag-1"') {
          return new Response(null, { status: 304, headers: { etag: '"commit-etag-1"' } });
        }
        return new Response(JSON.stringify({ sha: SHA1 }), {
          status: 200,
          headers: { 'content-type': 'application/json', etag: '"commit-etag-1"' },
        });
      }
      if (url === `https://codeload.github.com/acme-core/.osdi/tar.gz/${SHA1}`) {
        tarCalls++;
        return new Response(tar as unknown as BodyInit, { status: 200 });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    }) as unknown as typeof fetch;

    const first = await runScheduled(env, { now, fetchImpl });
    expect(first.errors).toEqual({});
    expect(commitCalls).toBe(1);
    expect(tarCalls).toBe(1);
    expect(ifNoneMatchValues[0]).toBeNull();

    const configRow = await d1
      .prepare('SELECT commit_sha FROM org_configs WHERE github_org = ?')
      .bind('acme-core')
      .first<{ commit_sha: string }>();
    expect(configRow?.commit_sha).toBe(SHA1);
    const task = await d1
      .prepare(
        "SELECT status, cursor, etag, error_count, last_error, next_run_at FROM sync_tasks WHERE task_key = 'github:config:acme-core'",
      )
      .first<Record<string, any>>();
    expect(task).toMatchObject({
      status: 'idle',
      cursor: SHA1,
      etag: '"commit-etag-1"',
      error_count: 0,
      last_error: null,
      next_run_at: now + 15 * 60_000,
    });

    const now2 = now + 16 * 60_000;
    const second = await runScheduled(env, { now: now2, fetchImpl });
    expect(second.errors).toEqual({});
    expect(commitCalls).toBe(2);
    expect(ifNoneMatchValues[1]).toBe('"commit-etag-1"');
    expect(tarCalls).toBe(1);
    const taskAfter = await d1
      .prepare(
        "SELECT status, etag, next_run_at FROM sync_tasks WHERE task_key = 'github:config:acme-core'",
      )
      .first<Record<string, any>>();
    expect(taskAfter).toMatchObject({
      status: 'idle',
      etag: '"commit-etag-1"',
      next_run_at: now2 + 15 * 60_000,
    });
  });

  it('skips tarball fetch when commit sha matches the existing org_configs row', async () => {
    const { d1, close } = createTestDb();
    cleanups.push(close);
    const now = Date.parse('2026-09-02T00:00:00.000Z');
    await d1
      .prepare(
        `INSERT INTO org_configs (github_org, commit_sha, ir_json, members_json, pushed_at)
         VALUES ('acme-core', ?, '{}', '[]', ?)`,
      )
      .bind(SHA1, now - 1000)
      .run();
    const env = createTestEnv(d1, { config: { orgs: ['acme-core'] } });
    let tarCalls = 0;
    const fetchImpl = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === 'https://api.github.com/repos/acme-core/.osdi/commits/main') {
        return new Response(JSON.stringify({ sha: SHA1 }), {
          status: 200,
          headers: { 'content-type': 'application/json', etag: '"same-sha-etag"' },
        });
      }
      tarCalls++;
      throw new Error(`Unexpected fetch: ${url}`);
    }) as unknown as typeof fetch;
    const summary = await runScheduled(env, { now, fetchImpl });
    expect(summary.errors).toEqual({});
    expect(tarCalls).toBe(0);
  });
});
