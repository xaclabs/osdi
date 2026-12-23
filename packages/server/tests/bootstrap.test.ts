import { afterEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app';
import type { OSDIEnv } from '../src/config';
import { decryptSecret } from '../src/lib/crypto';
import { createTestDb } from './helpers/d1';
import { createTestEnv, TEST_ADMIN_TOKEN, TEST_MASTER_KEY } from './helpers/env';

const cleanups: Array<() => void> = [];
afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()!();
});

const GITHUB_CREDENTIALS = {
  github_app_id: '4242',
  github_app_private_key:
    '-----BEGIN RSA PRIVATE KEY-----\nTEST-PRIVATE-KEY\n-----END RSA PRIVATE KEY-----',
  github_webhook_secret: 'whsec_test_secret',
};

const UNMIGRATED_BODY = {
  ok: false,
  error: 'database_not_migrated',
  message:
    'D1 schema is not initialized. Run: mise run migrate (or cf d1 migrations apply <database_id> --dir <migrations_dir>)',
};

function adminHeaders(token = TEST_ADMIN_TOKEN): Record<string, string> {
  return {
    authorization: `Bearer ${token}`,
    'content-type': 'application/json',
  };
}

function harness(envOverrides: Partial<OSDIEnv> = {}) {
  const { d1, close } = createTestDb();
  cleanups.push(close);
  const env = createTestEnv(d1, envOverrides);
  const app = createApp();
  return { d1, env, app };
}

async function systemKvRows(d1: D1Database) {
  const rows = await d1
    .prepare('SELECT key, value, is_secret FROM system_kv')
    .all<{ key: string; value: string; is_secret: number }>();
  return new Map((rows.results ?? []).map((row) => [row.key, row]));
}

const EXPECTED_STATUS_FIELDS = {
  site_name: 'Acme Open Source',
  public_url: 'https://osdi.test',
  webhook_url: 'https://osdi.test/webhooks/github',
  orgs: ['acme-core', 'acme-labs'],
};

describe('legacy /setup routes', () => {
  it('removes all public /setup/* endpoints', async () => {
    const { env, app } = harness();
    const routes: Array<[string, string]> = [
      ['GET', '/setup/status'],
      ['POST', '/setup/manifest'],
      ['GET', '/setup/callback'],
      ['POST', '/setup/discord'],
      ['POST', '/setup/complete'],
    ];
    for (const [method, path] of routes) {
      const res = await app.request(path, { method, headers: adminHeaders() }, env);
      expect(res.status, `${method} ${path}`).toBe(404);
    }
    // Legacy query-string callback should be gone as well.
    const callback = await app.request(
      '/setup/callback?code=abc&state=xyz',
      { method: 'GET' },
      env,
    );
    expect(callback.status).toBe(404);
  });
});

describe('/api/internal/bootstrap authentication', () => {
  it('rejects unauthenticated, query-param, body-token, wrong-token, and OIDC JWT requests', async () => {
    const { env, app } = harness();
    const oidcJwt =
      'eyJhbGciOiJSUzI1NiJ9.eyJpc3MiOiJodHRwczovL3Rva2VuLmFjdGlvbnMuZ2l0aHVidXNlcmNvbnRlbnQuY29tIn0.c2lnbmF0dXJl';

    const attempts: Array<RequestInit> = [
      { method: 'GET' },
      { method: 'GET', headers: { authorization: 'Bearer wrong-token' } },
      {
        method: 'GET',
        headers: { authorization: `Bearer ${oidcJwt}` },
      },
      {
        method: 'GET',
        headers: { 'x-admin-token': TEST_ADMIN_TOKEN },
      },
      { method: 'POST' },
      {
        method: 'POST',
        headers: { authorization: 'Bearer wrong-token', 'content-type': 'application/json' },
        body: '{}',
      },
      {
        method: 'POST',
        headers: { authorization: `Bearer ${oidcJwt}`, 'content-type': 'application/json' },
        body: '{}',
      },
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ token: TEST_ADMIN_TOKEN, admin_token: TEST_ADMIN_TOKEN }),
      },
    ];
    for (const init of attempts) {
      const res = await app.request('/api/internal/bootstrap', init, env);
      expect(res.status).toBe(401);
      expect(await res.json()).toEqual({ ok: false, error: 'unauthorized' });
    }

    // Tokens in query parameters are never accepted.
    for (const query of [
      `token=${TEST_ADMIN_TOKEN}`,
      `admin_token=${TEST_ADMIN_TOKEN}`,
      `access_token=${TEST_ADMIN_TOKEN}`,
    ]) {
      const getRes = await app.request(`/api/internal/bootstrap?${query}`, { method: 'GET' }, env);
      expect(getRes.status).toBe(401);
      expect(await getRes.json()).toEqual({ ok: false, error: 'unauthorized' });

      const postRes = await app.request(
        `/api/internal/bootstrap?${query}`,
        { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' },
        env,
      );
      expect(postRes.status).toBe(401);
      expect(await postRes.json()).toEqual({ ok: false, error: 'unauthorized' });
    }
  });

  it('returns 500 admin_token_not_configured when OSDI_ADMIN_TOKEN is unset', async () => {
    const { env, app } = harness({ OSDI_ADMIN_TOKEN: undefined });

    const getAnon = await app.request('/api/internal/bootstrap', { method: 'GET' }, env);
    expect(getAnon.status).toBe(500);
    expect(await getAnon.json()).toEqual({ ok: false, error: 'admin_token_not_configured' });

    const getWithToken = await app.request(
      '/api/internal/bootstrap',
      { method: 'GET', headers: adminHeaders() },
      env,
    );
    expect(getWithToken.status).toBe(500);
    expect(await getWithToken.json()).toEqual({ ok: false, error: 'admin_token_not_configured' });

    const post = await app.request(
      '/api/internal/bootstrap',
      { method: 'POST', headers: adminHeaders(), body: '{}' },
      env,
    );
    expect(post.status).toBe(500);
    expect(await post.json()).toEqual({ ok: false, error: 'admin_token_not_configured' });
  });
});

describe('POST /api/internal/bootstrap validation', () => {
  it('rejects partial GitHub App credentials with 400 validation_error', async () => {
    const { env, app } = harness();
    const partialBodies = [
      { github_app_id: '4242' },
      { github_app_id: '4242', github_app_private_key: GITHUB_CREDENTIALS.github_app_private_key },
      {
        github_app_private_key: GITHUB_CREDENTIALS.github_app_private_key,
        github_webhook_secret: 'whsec_only',
      },
      { github_webhook_secret: 'whsec_only' },
    ];
    for (const body of partialBodies) {
      const res = await app.request(
        '/api/internal/bootstrap',
        { method: 'POST', headers: adminHeaders(), body: JSON.stringify(body) },
        env,
      );
      expect(res.status, JSON.stringify(body)).toBe(400);
      const parsed = (await res.json()) as {
        ok: boolean;
        error: string;
        issues: Array<{ path: string; message: string }>;
      };
      expect(parsed.ok).toBe(false);
      expect(parsed.error).toBe('validation_error');
      expect(parsed.issues.length).toBeGreaterThan(0);
    }
  });

  it('rejects empty strings, malformed JSON, and invalid types', async () => {
    const { env, app } = harness();
    for (const body of [
      { discord_bot_token: '' },
      { discord_bot_token: '   ' },
      { github_app_id: '4242', github_app_private_key: '', github_webhook_secret: 'x' },
      { discord_bot_token: 123 },
    ]) {
      const res = await app.request(
        '/api/internal/bootstrap',
        { method: 'POST', headers: adminHeaders(), body: JSON.stringify(body) },
        env,
      );
      expect(res.status, JSON.stringify(body)).toBe(400);
      expect(((await res.json()) as { error: string }).error).toBe('validation_error');
    }

    const malformed = await app.request(
      '/api/internal/bootstrap',
      { method: 'POST', headers: adminHeaders(), body: '{not-json' },
      env,
    );
    expect(malformed.status).toBe(400);
    expect(await malformed.json()).toEqual({ ok: false, error: 'invalid_json' });
  });
});

describe('/api/internal/bootstrap status and persistence', () => {
  it('reports unconfigured status initially, then encrypts and persists credentials and signing keys', async () => {
    const { d1, env, app } = harness();

    const before = await app.request(
      '/api/internal/bootstrap',
      { method: 'GET', headers: adminHeaders() },
      env,
    );
    expect(before.status).toBe(200);
    expect(await before.json()).toEqual({
      ok: true,
      ...EXPECTED_STATUS_FIELDS,
      github_app_configured: false,
      discord_configured: false,
      signing_key_ready: false,
    });

    const configured = await app.request(
      '/api/internal/bootstrap',
      {
        method: 'POST',
        headers: adminHeaders(),
        body: JSON.stringify({
          ...GITHUB_CREDENTIALS,
          discord_bot_token: 'discord-token-1',
        }),
      },
      env,
    );
    expect(configured.status).toBe(200);
    expect(await configured.json()).toEqual({
      ok: true,
      ...EXPECTED_STATUS_FIELDS,
      github_app_configured: true,
      discord_configured: true,
      signing_key_ready: true,
    });

    const rows = await systemKvRows(d1);
    expect(rows.get('github_app_id')).toMatchObject({ value: '4242', is_secret: 0 });

    const privateKeyRow = rows.get('github_app_private_key');
    expect(privateKeyRow?.is_secret).toBe(1);
    expect(privateKeyRow?.value.startsWith('v1.')).toBe(true);
    expect(privateKeyRow?.value).not.toContain('TEST-PRIVATE-KEY');
    expect(await decryptSecret(privateKeyRow!.value, TEST_MASTER_KEY)).toBe(
      GITHUB_CREDENTIALS.github_app_private_key,
    );

    const webhookSecretRow = rows.get('github_webhook_secret');
    expect(webhookSecretRow?.is_secret).toBe(1);
    expect(webhookSecretRow?.value.startsWith('v1.')).toBe(true);
    expect(await decryptSecret(webhookSecretRow!.value, TEST_MASTER_KEY)).toBe(
      GITHUB_CREDENTIALS.github_webhook_secret,
    );

    const discordRow = rows.get('discord_bot_token');
    expect(discordRow?.is_secret).toBe(1);
    expect(discordRow?.value.startsWith('v1.')).toBe(true);
    expect(await decryptSecret(discordRow!.value, TEST_MASTER_KEY)).toBe('discord-token-1');

    const signingPrivateRow = rows.get('ed25519_private_key');
    expect(signingPrivateRow?.is_secret).toBe(1);
    expect(signingPrivateRow?.value.startsWith('v1.')).toBe(true);
    const signingPublicRow = rows.get('ed25519_public_jwk');
    expect(signingPublicRow?.is_secret).toBe(0);
    expect(JSON.parse(signingPublicRow!.value).crv).toBe('Ed25519');

    const after = await app.request(
      '/api/internal/bootstrap',
      { method: 'GET', headers: adminHeaders() },
      env,
    );
    expect(after.status).toBe(200);
    expect(await after.json()).toEqual({
      ok: true,
      ...EXPECTED_STATUS_FIELDS,
      github_app_configured: true,
      discord_configured: true,
      signing_key_ready: true,
    });
  });

  it('supports empty bootstrap, subsequent rotations, and preserves existing signing keys', async () => {
    const { d1, env, app } = harness();

    // Empty body is a valid idempotent bootstrap that ensures signing keys exist.
    const emptyPost = await app.request(
      '/api/internal/bootstrap',
      { method: 'POST', headers: adminHeaders(), body: '{}' },
      env,
    );
    expect(emptyPost.status).toBe(200);
    expect(await emptyPost.json()).toEqual({
      ok: true,
      ...EXPECTED_STATUS_FIELDS,
      github_app_configured: false,
      discord_configured: false,
      signing_key_ready: true,
    });
    const initialRows = await systemKvRows(d1);
    const initialSigningPrivate = initialRows.get('ed25519_private_key')?.value;
    expect(initialSigningPrivate).toBeTruthy();
    expect(initialRows.get('ed25519_public_jwk')?.value).toBeTruthy();

    // Initial full credentials.
    const first = await app.request(
      '/api/internal/bootstrap',
      {
        method: 'POST',
        headers: adminHeaders(),
        body: JSON.stringify({ ...GITHUB_CREDENTIALS, discord_bot_token: 'discord-token-1' }),
      },
      env,
    );
    expect(first.status).toBe(200);

    // Rotate only the Discord token.
    const rotateDiscord = await app.request(
      '/api/internal/bootstrap',
      {
        method: 'POST',
        headers: adminHeaders(),
        body: JSON.stringify({ discord_bot_token: 'discord-token-2' }),
      },
      env,
    );
    expect(rotateDiscord.status).toBe(200);
    expect(await rotateDiscord.json()).toEqual({
      ok: true,
      ...EXPECTED_STATUS_FIELDS,
      github_app_configured: true,
      discord_configured: true,
      signing_key_ready: true,
    });
    let rows = await systemKvRows(d1);
    expect(await decryptSecret(rows.get('discord_bot_token')!.value, TEST_MASTER_KEY)).toBe(
      'discord-token-2',
    );

    // Rotate the GitHub App credentials.
    const rotatedCredentials = {
      github_app_id: '9001',
      github_app_private_key:
        '-----BEGIN RSA PRIVATE KEY-----\nROTATED-PRIVATE-KEY\n-----END RSA PRIVATE KEY-----',
      github_webhook_secret: 'whsec_rotated',
    };
    const rotateGithub = await app.request(
      '/api/internal/bootstrap',
      {
        method: 'POST',
        headers: adminHeaders(),
        body: JSON.stringify(rotatedCredentials),
      },
      env,
    );
    expect(rotateGithub.status).toBe(200);
    expect(await rotateGithub.json()).toEqual({
      ok: true,
      ...EXPECTED_STATUS_FIELDS,
      github_app_configured: true,
      discord_configured: true,
      signing_key_ready: true,
    });
    rows = await systemKvRows(d1);
    expect(rows.get('github_app_id')?.value).toBe('9001');
    expect(await decryptSecret(rows.get('github_app_private_key')!.value, TEST_MASTER_KEY)).toBe(
      rotatedCredentials.github_app_private_key,
    );
    expect(await decryptSecret(rows.get('github_webhook_secret')!.value, TEST_MASTER_KEY)).toBe(
      'whsec_rotated',
    );
    expect(await decryptSecret(rows.get('discord_bot_token')!.value, TEST_MASTER_KEY)).toBe(
      'discord-token-2',
    );
    // Signing keys are retained across subsequent bootstraps.
    expect(rows.get('ed25519_private_key')?.value).toBe(initialSigningPrivate);
  });

  it('reports configuration supplied through direct Worker Secret env overrides', async () => {
    const { env, app } = harness({
      GITHUB_APP_ID: 'env-app-id',
      GITHUB_APP_PRIVATE_KEY: 'env-private-key',
      GITHUB_WEBHOOK_SECRET: 'env-webhook-secret',
      DISCORD_BOT_TOKEN: 'env-discord-token',
      ED25519_PRIVATE_KEY: 'env-ed25519-private-key',
    });
    const res = await app.request(
      '/api/internal/bootstrap',
      { method: 'GET', headers: adminHeaders() },
      env,
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      ok: true,
      ...EXPECTED_STATUS_FIELDS,
      github_app_configured: true,
      discord_configured: true,
      signing_key_ready: true,
    });
  });
});

describe('unmigrated D1 database', () => {
  it('returns 503 database_not_migrated on /api/v1/health and /api/internal/bootstrap instead of 500', async () => {
    const { d1, close } = createTestDb({ migrate: false });
    cleanups.push(close);
    const env = createTestEnv(d1);
    const app = createApp();

    const health = await app.request('/api/v1/health', { method: 'GET' }, env);
    expect(health.status).toBe(503);
    expect(await health.json()).toEqual(UNMIGRATED_BODY);

    const bootstrapGet = await app.request(
      '/api/internal/bootstrap',
      { method: 'GET', headers: adminHeaders() },
      env,
    );
    expect(bootstrapGet.status).toBe(503);
    expect(await bootstrapGet.json()).toEqual(UNMIGRATED_BODY);

    const bootstrapPost = await app.request(
      '/api/internal/bootstrap',
      { method: 'POST', headers: adminHeaders(), body: '{}' },
      env,
    );
    expect(bootstrapPost.status).toBe(503);
    expect(await bootstrapPost.json()).toEqual(UNMIGRATED_BODY);
  });
});
