import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app';
import { type OSDIEnv, parseConfig } from '../src/config';
import { SubrequestBudget } from '../src/cron/budget';
import { syncGithubReconcile } from '../src/cron/github';
import { bytesToBase64Url } from '../src/lib/crypto';
import { syncOrgConfigFromGithub } from '../src/lib/org-sync';
import { MIGRATIONS } from '../src/migrations';
import { createTestDb } from './helpers/d1';
import { createTestEnv, TEST_ADMIN_TOKEN } from './helpers/env';

const cleanups: Array<() => void> = [];
afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()!();
});

const encoder = new TextEncoder();
const OIDC_JWKS_URL = 'https://token.actions.githubusercontent.com/.well-known/jwks';
const OIDC_KID = 'oidc-test-key';

const jsonResponse = (value: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(value), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });

let oidcKeyMaterial: Promise<{ privateKey: CryptoKey; jwk: JsonWebKey }> | null = null;

async function getOidcKeyMaterial(): Promise<{ privateKey: CryptoKey; jwk: JsonWebKey }> {
  if (!oidcKeyMaterial) {
    oidcKeyMaterial = (async () => {
      const pair = (await crypto.subtle.generateKey(
        {
          name: 'RSASSA-PKCS1-v1_5',
          modulusLength: 2048,
          publicExponent: new Uint8Array([1, 0, 1]),
          hash: 'SHA-256',
        },
        true,
        ['sign', 'verify'],
      )) as CryptoKeyPair;
      const publicJwk = await crypto.subtle.exportKey('jwk', pair.publicKey);
      return {
        privateKey: pair.privateKey,
        jwk: { ...publicJwk, kid: OIDC_KID, alg: 'RS256', use: 'sig' },
      };
    })();
  }
  return oidcKeyMaterial;
}

async function signOidcJwt(
  claims: Record<string, unknown>,
  options: { kid?: string; alg?: string } = {},
): Promise<string> {
  const { privateKey } = await getOidcKeyMaterial();
  const header = bytesToBase64Url(
    encoder.encode(
      JSON.stringify({
        alg: options.alg ?? 'RS256',
        typ: 'JWT',
        kid: options.kid ?? OIDC_KID,
      }),
    ),
  );
  const payload = bytesToBase64Url(encoder.encode(JSON.stringify(claims)));
  const signature = await crypto.subtle.sign(
    'RSASSA-PKCS1-v1_5',
    privateKey,
    encoder.encode(`${header}.${payload}`),
  );
  return `${header}.${payload}.${bytesToBase64Url(new Uint8Array(signature))}`;
}

async function createJwksFetch(): Promise<typeof fetch> {
  const { jwk } = await getOidcKeyMaterial();
  return (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url === OIDC_JWKS_URL) {
      return jsonResponse({ keys: [jwk] });
    }
    throw new Error(`Unexpected fetch: ${url}`);
  }) as unknown as typeof fetch;
}

function validOidcClaims(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  const nowSec = Math.floor(Date.now() / 1000);
  return {
    iss: 'https://token.actions.githubusercontent.com',
    sub: 'repo:acme/.osdi:ref:refs/heads/main',
    aud: 'https://osdi.test',
    ref: 'refs/heads/main',
    repository: 'acme/.osdi',
    repository_owner: 'acme',
    actor: 'octocat',
    workflow: 'release.yml',
    iat: nowSec - 60,
    nbf: nowSec - 60,
    exp: nowSec + 600,
    ...overrides,
  };
}

async function postBatch(
  app: ReturnType<typeof createApp>,
  env: OSDIEnv,
  body: unknown,
  token: string | null,
): Promise<Response> {
  return app.request(
    '/api/internal/ingest/batch',
    {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify(body),
    },
    env,
  );
}

function acmeIssue(uri: string, org = 'acme') {
  const t0 = Date.parse('2026-12-01T00:00:00.000Z');
  return {
    recompute: false,
    threads: [
      {
        uri,
        kind: 'issue',
        github_org: org,
        repo_full_name: `${org}/engine`,
        number: 1,
        title: 'OIDC ingested issue',
        body: 'hello',
        state: 'open',
        author_handle: 'alice',
        author_github_login: 'alice',
        created_at: t0,
        updated_at: t0,
      },
    ],
  };
}

describe('GitHub Actions OIDC internal authentication', () => {
  it('verifies offline JWTs, rejects invalid claims/signatures, and enforces org narrowing', async () => {
    const { d1, close } = createTestDb();
    cleanups.push(close);
    const app = createApp();
    const env = createTestEnv(d1, {
      OSDI_ADMIN_TOKEN: undefined,
      OSDI_FETCH: await createJwksFetch(),
      config: { orgs: ['acme', 'beta'] },
    });

    const validToken = await signOidcJwt(validOidcClaims());
    const valid = await postBatch(app, env, acmeIssue('gh:acme/engine#1'), validToken);
    expect(valid.status).toBe(200);
    const inserted = await d1
      .prepare('SELECT github_org FROM threads WHERE uri = ?')
      .bind('gh:acme/engine#1')
      .first<{ github_org: string }>();
    expect(inserted?.github_org).toBe('acme');

    const nowSec = Math.floor(Date.now() / 1000);
    const expiredToken = await signOidcJwt(validOidcClaims({ exp: nowSec - 3600 }));
    expect((await postBatch(app, env, acmeIssue('gh:acme/engine#2'), expiredToken)).status).toBe(
      401,
    );

    const wrongAudienceToken = await signOidcJwt(validOidcClaims({ aud: 'https://evil.test' }));
    expect(
      (await postBatch(app, env, acmeIssue('gh:acme/engine#3'), wrongAudienceToken)).status,
    ).toBe(401);

    const wrongRepoTenantToken = await signOidcJwt(validOidcClaims({ repository: 'acme/other' }));
    expect(
      (await postBatch(app, env, acmeIssue('gh:acme/engine#4'), wrongRepoTenantToken)).status,
    ).toBe(401);

    const wrongRefToken = await signOidcJwt(validOidcClaims({ ref: 'refs/heads/feature' }));
    expect((await postBatch(app, env, acmeIssue('gh:acme/engine#5'), wrongRefToken)).status).toBe(
      401,
    );

    const [tokenHeader, tokenPayload, tokenSignature] = validToken.split('.');
    const firstSigChar = tokenSignature.slice(0, 1);
    const tamperedToken = `${tokenHeader}.${tokenPayload}.${firstSigChar === 'A' ? 'B' : 'A'}${tokenSignature.slice(1)}`;
    expect((await postBatch(app, env, acmeIssue('gh:acme/engine#6'), tamperedToken)).status).toBe(
      401,
    );

    // The token is scoped to acme even though beta is also in config.orgs.
    const crossOrg = await postBatch(app, env, acmeIssue('gh:beta/engine#1', 'beta'), validToken);
    expect(crossOrg.status).toBe(403);
    expect(((await crossOrg.json()) as { error: string }).error).toBe('org_not_allowed');

    const crossOrgRecompute = await postBatch(
      app,
      env,
      { mode: 'recompute', org: 'beta' },
      validToken,
    );
    expect(crossOrgRecompute.status).toBe(403);

    const rejectedThreads = await d1
      .prepare("SELECT COUNT(*) AS c FROM threads WHERE uri != 'gh:acme/engine#1'")
      .first<{ c: number }>();
    expect(rejectedThreads?.c).toBe(0);
  });
});

describe('OSDI_AUTHENTICATE_INTERNAL cloud hook', () => {
  it('overrides default auth and enforces allowedOrgs narrowing', async () => {
    const { d1, close } = createTestDb();
    cleanups.push(close);
    const app = createApp();
    let hookCalls = 0;
    const env = createTestEnv(d1, {
      config: { orgs: ['acme', 'beta'] },
      OSDI_AUTHENTICATE_INTERNAL: async (request) => {
        hookCalls++;
        if (request.headers.get('authorization') === 'Bearer cloud-token') {
          return { kind: 'cloud', subject: 'u_1', allowedOrgs: ['acme'] };
        }
        return null;
      },
    });

    // Default admin token is ignored once the extension hook is configured.
    expect(
      (await postBatch(app, env, acmeIssue('gh:acme/engine#10'), TEST_ADMIN_TOKEN)).status,
    ).toBe(401);

    const allowed = await postBatch(app, env, acmeIssue('gh:acme/engine#11'), 'cloud-token');
    expect(allowed.status).toBe(200);

    const narrowed = await postBatch(
      app,
      env,
      acmeIssue('gh:beta/engine#1', 'beta'),
      'cloud-token',
    );
    expect(narrowed.status).toBe(403);
    expect(((await narrowed.json()) as { error: string }).error).toBe('org_not_allowed');
    expect(hookCalls).toBeGreaterThanOrEqual(3);
  });
});

describe('OSDI_TRUSTED_INTERNAL_WEBHOOK', () => {
  it('accepts unsigned internal webhooks while preserving JSON, event, org, bot, and heartbeat guards', async () => {
    const { d1, close } = createTestDb();
    cleanups.push(close);
    const app = createApp();
    const env = createTestEnv(d1, {
      OSDI_TRUSTED_INTERNAL_WEBHOOK: true,
      GITHUB_WEBHOOK_SECRET: undefined,
    });
    const postUnsigned = (event: string | null, body: string) =>
      app.request(
        '/webhooks/github',
        {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            ...(event ? { 'x-github-event': event } : {}),
            'x-github-delivery': crypto.randomUUID(),
          },
          body,
        },
        env,
      );
    const nowIso = new Date().toISOString();
    const issuePayload = (number: number, user: Record<string, unknown>) => ({
      action: 'opened',
      repository: {
        full_name: 'Acme-Core/Engine',
        name: 'Engine',
        private: false,
        owner: { login: 'Acme-Core' },
      },
      organization: { login: 'Acme-Core' },
      sender: { login: 'alice', type: 'User' },
      issue: {
        number,
        title: `Issue ${number}`,
        body: 'body',
        state: 'open',
        user,
        created_at: nowIso,
        updated_at: nowIso,
      },
    });

    const human = await postUnsigned(
      'issues',
      JSON.stringify(issuePayload(1, { login: 'alice', type: 'User' })),
    );
    expect(human.status).toBe(200);
    expect(((await human.json()) as { ignored: boolean }).ignored).toBe(false);
    expect(
      (
        await d1
          .prepare("SELECT COUNT(*) AS c FROM threads WHERE uri = 'gh:acme-core/engine#1'")
          .first<{ c: number }>()
      )?.c,
    ).toBe(1);

    const bot = await postUnsigned(
      'issues',
      JSON.stringify(issuePayload(2, { login: 'dependabot[bot]', type: 'Bot' })),
    );
    expect(bot.status).toBe(200);
    expect(
      (
        await d1
          .prepare("SELECT COUNT(*) AS c FROM threads WHERE uri = 'gh:acme-core/engine#2'")
          .first<{ c: number }>()
      )?.c,
    ).toBe(0);

    const disallowed = await postUnsigned(
      'issues',
      JSON.stringify({
        ...issuePayload(3, { login: 'mallory', type: 'User' }),
        organization: { login: 'Evil-Org' },
      }),
    );
    expect(disallowed.status).toBe(200);
    expect(((await disallowed.json()) as { ignored: string }).ignored).toBe('org_not_allowed');

    expect((await postUnsigned('issues', '{not json')).status).toBe(400);
    expect(
      (await postUnsigned(null, JSON.stringify(issuePayload(4, { login: 'alice', type: 'User' }))))
        .status,
    ).toBe(400);

    const heartbeat = await d1
      .prepare("SELECT value FROM system_kv WHERE key = 'webhook_last_received_at'")
      .first<{ value: string }>();
    expect(Number(heartbeat?.value)).toBeGreaterThan(0);
  });
});

describe('OSDI_GET_GITHUB_TOKEN hook', () => {
  it('drives syncGithubReconcile without GITHUB_APP_PRIVATE_KEY or installation rows', async () => {
    const { d1, close } = createTestDb();
    cleanups.push(close);
    const now = Date.parse('2026-12-02T00:00:00.000Z');
    const tokenRequests: string[] = [];
    const seenAuth: Array<string | null> = [];
    const env = createTestEnv(d1, {
      GITHUB_APP_PRIVATE_KEY: undefined,
      config: { orgs: ['acme-core'] },
      OSDI_GET_GITHUB_TOKEN: async (org) => {
        tokenRequests.push(org);
        return 'cloud-installation-token';
      },
    });
    const config = parseConfig(env.OSDI_CONFIG);
    const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/access_tokens')) {
        throw new Error(`Unexpected installation token request: ${url}`);
      }
      if (url === 'https://api.github.com/graphql') {
        seenAuth.push(new Headers(init?.headers).get('authorization'));
        return jsonResponse(
          { data: { search: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] } } },
          200,
          { 'x-ratelimit-remaining': '4200' },
        );
      }
      throw new Error(`Unexpected fetch: ${url}`);
    }) as unknown as typeof fetch;

    const tokenCache = new Map<string, string>();
    const result = await syncGithubReconcile({
      env,
      config,
      org: 'acme-core',
      repoFullName: 'acme-core/engine',
      budget: new SubrequestBudget(10, fetchImpl),
      now,
      tokenCache,
    });
    expect(result.status).toBe('ok');
    expect(tokenRequests).toEqual(['acme-core']);
    expect(tokenCache.get('acme-core')).toBe('cloud-installation-token');
    expect(seenAuth).toEqual(['Bearer cloud-installation-token']);
  });

  it('drives syncOrgConfigFromGithub without GITHUB_APP_PRIVATE_KEY', async () => {
    const { d1, close } = createTestDb();
    cleanups.push(close);
    const sha = '3333333333333333333333333333333333333333';
    const tarGz = await buildOrgTarGz('acme-core', sha, 'organization:\n  github_org: acme-core\n');
    let seenAuth: string | null = null;
    const env = createTestEnv(d1, {
      GITHUB_APP_PRIVATE_KEY: undefined,
      config: { orgs: ['acme-core'] },
      OSDI_GET_GITHUB_TOKEN: async () => 'cloud-config-token',
    });
    const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === `https://codeload.github.com/acme-core/.osdi/tar.gz/${sha}`) {
        seenAuth = new Headers(init?.headers).get('authorization');
        return new Response(tarGz as unknown as BodyInit, { status: 200 });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    }) as unknown as typeof fetch;

    const result = await syncOrgConfigFromGithub(env, 'acme-core', sha, {
      fetchImpl,
      now: Date.parse('2026-12-03T00:00:00.000Z'),
    });
    expect(result.ok).toBe(true);
    expect(seenAuth).toBe('Bearer cloud-config-token');
    const row = await d1
      .prepare('SELECT commit_sha FROM org_configs WHERE github_org = ?')
      .bind('acme-core')
      .first<{ commit_sha: string }>();
    expect(row?.commit_sha).toBe(sha);
  });
});

describe('MIGRATIONS parity', () => {
  it('embeds 0001_init.sql verbatim', () => {
    const diskSql = readFileSync(
      fileURLToPath(new URL('../migrations/0001_init.sql', import.meta.url)),
      'utf8',
    );
    expect(MIGRATIONS[0]?.id).toBe('0001_init');
    expect(MIGRATIONS[0]?.sql.trim()).toBe(diskSql.trim());
  });

  it('embeds 0002_contribution_replies.sql verbatim', () => {
    const diskSql = readFileSync(
      fileURLToPath(new URL('../migrations/0002_contribution_replies.sql', import.meta.url)),
      'utf8',
    );
    expect(MIGRATIONS.map((migration) => migration.id)).toEqual([
      '0001_init',
      '0002_contribution_replies',
    ]);
    expect(MIGRATIONS[1]?.sql.trim()).toBe(diskSql.trim());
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

function tarHeader(name: string, size: number): Uint8Array {
  const header = new Uint8Array(512);
  writeTarString(header, 0, 100, name);
  writeTarOctal(header, 100, 8, 0o644);
  writeTarOctal(header, 108, 8, 0);
  writeTarOctal(header, 116, 8, 0);
  writeTarOctal(header, 124, 12, size);
  writeTarOctal(header, 136, 12, 0);
  header.fill(0x20, 148, 156);
  header[156] = '0'.charCodeAt(0);
  writeTarString(header, 257, 6, 'ustar\0');
  writeTarString(header, 263, 2, '00');
  let checksum = 0;
  for (const byte of header) checksum += byte;
  const checksumText = checksum.toString(8).padStart(6, '0');
  writeTarString(header, 148, 8, `${checksumText}\0 `);
  return header;
}

async function buildOrgTarGz(org: string, sha: string, yaml: string): Promise<Uint8Array> {
  const name = `${org}-.osdi-${sha}/osdi.yaml`;
  const data = encoder.encode(yaml);
  const header = tarHeader(name, data.length);
  const pad = (512 - (data.length % 512)) % 512;
  const chunks = [header, data, new Uint8Array(pad), new Uint8Array(1024)];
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
