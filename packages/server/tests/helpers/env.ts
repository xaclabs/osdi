import type { OSDIConfigInput, OSDIEnv } from '../../src/config';

export const TEST_MASTER_KEY = Buffer.alloc(32, 0x5a).toString('base64');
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
    OSDI_MASTER_KEY: TEST_MASTER_KEY,
    OSDI_ADMIN_TOKEN: TEST_ADMIN_TOKEN,
    GITHUB_WEBHOOK_SECRET: TEST_WEBHOOK_SECRET,
    ...envOverrides,
  };
}
