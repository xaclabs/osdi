import { readdirSync, readFileSync } from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from '../src/app';
import type { OSDIEnv } from '../src/config';
import { applyOrgConfig } from '../src/lib/org-sync';
import { compileYamlConfig } from '../src/lib/yaml-config';
import { createTestDb } from '../tests/helpers/d1';

const PORT = Number(process.env.PORT ?? 8787);
const SEED = process.argv.includes('--seed');

const { d1 } = createTestDb();
const env: OSDIEnv = {
  DB: d1,
  OSDI_CONFIG:
    process.env.OSDI_CONFIG ??
    JSON.stringify({
      site_name: 'Acme Open Source',
      public_url: `http://localhost:${PORT}`,
      orgs: ['acme-core', 'acme-plugins'],
      events: { mode: 'governance', retention_days: 90 },
    }),
  ED25519_PRIVATE_KEY:
    process.env.ED25519_PRIVATE_KEY ??
    JSON.stringify({
      kty: 'OKP',
      crv: 'Ed25519',
      x: '11qYAYKxCrfVS_7TyWQHOg7hcvPapiMlrwIaaPcHURo',
      d: 'nWGxne_9WmC6hEr0kuwsxERJxWl7MmkZcDusAxyuf2A',
    }),
  OSDI_ADMIN_TOKEN: process.env.OSDI_ADMIN_TOKEN ?? 'osdi-local-admin-token',
  GITHUB_WEBHOOK_SECRET: process.env.GITHUB_WEBHOOK_SECRET ?? 'osdi-local-webhook-secret',
};

const app = createApp();

function readExampleYamlFiles(): Record<string, string> {
  const root = fileURLToPath(new URL('../../../examples/dot-osdi', import.meta.url));
  const files: Record<string, string> = {};
  const walk = (dir: string, relative: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name.startsWith('.')) continue;
      const fullPath = path.join(dir, entry.name);
      const relativePath = relative ? `${relative}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        walk(fullPath, relativePath);
      } else if (/\.ya?ml$/i.test(entry.name)) {
        files[relativePath] = readFileSync(fullPath, 'utf8');
      }
    }
  };
  walk(root, '');
  return files;
}

async function seedDemoData(baseUrl: string): Promise<void> {
  const headers = {
    Authorization: `Bearer ${env.OSDI_ADMIN_TOKEN}`,
    'Content-Type': 'application/json',
  };
  const now = Date.now();
  const day = (daysAgo: number) => now - daysAgo * 86_400_000;

  // 1. Seed acme-core org governance config directly from examples/dot-osdi YAML.
  const config = compileYamlConfig(readExampleYamlFiles(), {
    expectedOrg: 'acme-core',
    commitSha: 'demo72653cbb593b63c67ed2c9f6e0f3339ae8e0',
    compiledAt: now,
  });
  await applyOrgConfig(env, config, { now, actor: 'dev-local' });

  // 2. Seed realistic cross-platform threads, PRs, reviews, discussions & Discord posts
  await fetch(`${baseUrl}/api/internal/ingest/batch`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      mode: 'ingest',
      org: 'acme-core',
      recompute: false,
      threads: [
        {
          uri: 'discord:999888777',
          kind: 'discord_post',
          github_org: 'acme-core',
          channel_id: '234567890123456789',
          title: 'Help: authentication timeout when loading large config',
          body: 'After upgrading to v0.9, startup hits authentication timeout with 超时日志 under load.',
          state: 'open',
          author_handle: 'community-dev',
          labels: ['help'],
          url: 'https://discord.com/channels/123456789012345678/999888777',
          created_at: day(3),
          updated_at: day(3),
        },
        {
          uri: 'gh:acme-core/engine#42',
          kind: 'issue',
          github_org: 'acme-core',
          repo_full_name: 'acme-core/engine',
          number: 42,
          title: 'PR crash & authentication timeout under concurrent config reload',
          body: 'Reported in https://discord.com/channels/123456789012345678/999888777 — reproducible timeout & 超时日志 when reloading HCL configs.',
          state: 'open',
          author_handle: 'carol-gh',
          author_github_login: 'carol-gh',
          labels: [],
          url: 'https://github.com/acme-core/engine/issues/42',
          created_at: day(2),
          updated_at: day(1),
          comments: [
            {
              id: 'gh-ic:4201',
              kind: 'comment',
              author_handle: 'alice-gh',
              author_github_login: 'alice-gh',
              body: 'Confirmed root cause in scheduler lock contention. Opening a fix PR shortly.',
              url: 'https://github.com/acme-core/engine/issues/42#issuecomment-4201',
              created_at: day(2) + 1800_000,
              updated_at: day(2) + 1800_000,
            },
          ],
        },
        {
          uri: 'gh:acme-core/engine#43',
          kind: 'pr',
          github_org: 'acme-core',
          repo_full_name: 'acme-core/engine',
          number: 43,
          title: 'fix(scheduler): eliminate lock contention causing auth timeout',
          body: 'Fixes #42 and resolves https://discord.com/channels/123456789012345678/999888777.\n\nReplaces blocking mutex during config reload with atomic snapshot swap.',
          state: 'merged',
          author_handle: 'alice-gh',
          author_github_login: 'alice-gh',
          labels: ['bug', 'sig/runtime'],
          url: 'https://github.com/acme-core/engine/pull/43',
          created_at: day(2) + 3600_000,
          updated_at: day(1),
          closed_at: day(1),
          pr_details: {
            author_login: 'alice-gh',
            is_draft: false,
            merged: true,
            merged_at: day(1),
            merged_by: 'bob-gh',
            additions: 184,
            deletions: 42,
            changed_files: 6,
            head_ref: 'fix/auth-timeout',
            base_ref: 'main',
          },
          comments: [
            {
              id: 'gh-rev:4301',
              kind: 'pr_review',
              author_handle: 'bob-gh',
              author_github_login: 'bob-gh',
              body: 'Clean atomic swap and solid race tests. LGTM!',
              review_state: 'APPROVED',
              url: 'https://github.com/acme-core/engine/pull/43#pullrequestreview-4301',
              created_at: day(2) + 7200_000,
              updated_at: day(2) + 7200_000,
            },
          ],
        },
        {
          uri: 'gh:acme-core/cli#19',
          kind: 'pr',
          github_org: 'acme-core',
          repo_full_name: 'acme-core/cli',
          number: 19,
          title: 'feat(cli): add compact markdown budget truncation',
          body: 'Adds deterministic --max-chars guard for AI agent loop workflows.',
          state: 'open',
          author_handle: 'bob-gh',
          author_github_login: 'bob-gh',
          labels: ['enhancement'],
          url: 'https://github.com/acme-core/cli/pull/19',
          created_at: day(1),
          updated_at: day(1),
          pr_details: {
            author_login: 'bob-gh',
            is_draft: false,
            merged: false,
            additions: 96,
            deletions: 12,
            changed_files: 3,
            head_ref: 'feat/max-chars',
            base_ref: 'main',
          },
        },
        {
          uri: 'disc:acme-core/.osdi#7',
          kind: 'discussion',
          github_org: 'acme-core',
          repo_full_name: 'acme-core/.osdi',
          channel_id: 'rfc',
          number: 7,
          title: 'RFC: Federated SIG governance with HCL v2',
          body: 'Proposal to manage all org SIG teams, labels, and Discord forums declaratively via `<org>/.osdi`.',
          state: 'open',
          author_handle: 'carol-gh',
          author_github_login: 'carol-gh',
          labels: ['rfc'],
          url: 'https://github.com/acme-core/.osdi/discussions/7',
          created_at: day(5),
          updated_at: day(4),
          comments: [
            {
              id: 'gh-dc:701',
              kind: 'discussion_comment',
              author_handle: 'alice-gh',
              author_github_login: 'alice-gh',
              body: 'Approved by Steering Committee — adopted as the standard org governance model.',
              is_answer: true,
              url: 'https://github.com/acme-core/.osdi/discussions/7#discussioncomment-701',
              created_at: day(4),
              updated_at: day(4),
            },
          ],
        },
      ],
    }),
  });

  // 3. Seed one release + run recompute
  await d1
    .prepare(
      `INSERT OR REPLACE INTO releases (id, github_org, repo_full_name, tag_name, name, body, author_login, is_prerelease, url, published_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`,
    )
    .bind(
      'gh-rel:acme-core/engine:v0.10.0',
      'acme-core',
      'acme-core/engine',
      'v0.10.0',
      'Engine v0.10.0',
      'Fixes authentication timeout under concurrent config reload.',
      'alice-gh',
      'https://github.com/acme-core/engine/releases/tag/v0.10.0',
      day(1),
    )
    .run();

  await fetch(`${baseUrl}/api/internal/ingest/batch`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ mode: 'recompute', org: 'acme-core', recompute: true }),
  });
}

const server = http.createServer(async (req, res) => {
  try {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk));
    const body = chunks.length > 0 ? Buffer.concat(chunks) : undefined;
    const url = `http://localhost:${PORT}${req.url ?? '/'}`;
    const headers = new Headers();
    for (const [k, v] of Object.entries(req.headers)) {
      if (Array.isArray(v)) for (const item of v) headers.append(k, item);
      else if (v !== undefined) headers.set(k, v);
    }
    const request = new Request(url, {
      method: req.method,
      headers,
      body: req.method === 'GET' || req.method === 'HEAD' ? undefined : body,
    });
    const response = await app.fetch(request, env, {
      waitUntil: () => {},
      passThroughOnException: () => {},
    } as unknown as ExecutionContext);
    res.statusCode = response.status;
    response.headers.forEach((value, key) => {
      res.setHeader(key, value);
    });
    res.end(Buffer.from(await response.arrayBuffer()));
  } catch (err) {
    res.statusCode = 500;
    res.end(String(err));
  }
});

server.listen(PORT, '127.0.0.1', async () => {
  const baseUrl = `http://localhost:${PORT}`;
  if (SEED) {
    await seedDemoData(baseUrl);
    console.log(
      `[osdi] Seeded demo data for acme-core (threads, PRs, discussions, Discord, releases, Ed25519 keys)`,
    );
  }
  console.log(`[osdi] Local SQLite/Hono server listening at ${baseUrl}`);
  console.log(
    `[osdi] OpenAPI Spec: ${baseUrl}/openapi.json | Admin Token: ${env.OSDI_ADMIN_TOKEN}`,
  );
});
