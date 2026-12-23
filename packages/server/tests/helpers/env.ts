import type { OSDIConfigInput, OSDIEnv } from '../../src/config';

/** RFC 8037 Ed25519 test keypair; injected directly into Worker Secret env bindings. */
export const TEST_ED25519_PRIVATE_JWK = {
  kty: 'OKP',
  crv: 'Ed25519',
  x: '11qYAYKxCrfVS_7TyWQHOg7hcvPapiMlrwIaaPcHURo',
  d: 'nWGxne_9WmC6hEr0kuwsxERJxWl7MmkZcDusAxyuf2A',
};
export const TEST_ED25519_PRIVATE_KEY = JSON.stringify(TEST_ED25519_PRIVATE_JWK);
export const TEST_ADMIN_TOKEN = 'test-admin-token';
export const TEST_WEBHOOK_SECRET = 'test-webhook-secret';

export function baseConfigInput(overrides: Partial<OSDIConfigInput> = {}): OSDIConfigInput {
  return {
    site_name: 'Acme Open Source',
    public_url: 'https://osdi.test',
    orgs: ['Acme-Core', 'acme-labs'],
    events: { mode: 'governance', retention_days: 90 },
    ...overrides,
  };
}

export function createTestEnv(
  db: D1Database,
  overrides: Partial<OSDIEnv> & { config?: Partial<OSDIConfigInput> } = {},
): OSDIEnv {
  const { config, ...envOverrides } = overrides;
  return {
    DB: db,
    OSDI_CONFIG: JSON.stringify(baseConfigInput(config)),
    OSDI_ADMIN_TOKEN: TEST_ADMIN_TOKEN,
    GITHUB_WEBHOOK_SECRET: TEST_WEBHOOK_SECRET,
    ED25519_PRIVATE_KEY: TEST_ED25519_PRIVATE_KEY,
    ...envOverrides,
  };
}
