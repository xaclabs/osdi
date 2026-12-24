import { z } from 'zod';
import type { InternalAuth } from './lib/auth';

export type EventMode = 'off' | 'governance' | 'all';

export const EventsConfigSchema = z
  .object({
    mode: z.enum(['off', 'governance', 'all']).default('governance'),
    retention_days: z.number().int().positive().default(90),
  })
  .default({ mode: 'governance', retention_days: 90 });

export const OSDIConfigSchema = z.object({
  site_name: z.string().min(1).default('OSDI'),
  public_url: z
    .string()
    .min(1)
    .transform((value) => value.replace(/\/+$/, '')),
  orgs: z.array(z.string().min(1)).transform((orgs) => {
    return Array.from(new Set(orgs.map((org) => org.trim().toLowerCase()).filter(Boolean)));
  }),
  events: EventsConfigSchema,
});

export type OSDIConfig = z.infer<typeof OSDIConfigSchema>;
export type OSDIConfigInput = z.input<typeof OSDIConfigSchema>;

export interface OSDIEnv {
  DB: D1Database;
  OSDI_CONFIG: string | Record<string, unknown>;
  OSDI_ADMIN_TOKEN?: string;

  // Worker Secrets and non-secret instance metadata (strictly env.*; never persisted to D1)
  GITHUB_APP_ID?: string;
  GITHUB_APP_PRIVATE_KEY?: string;
  GITHUB_WEBHOOK_SECRET?: string;
  GITHUB_APP_SLUG?: string;
  DISCORD_BOT_TOKEN?: string;
  ED25519_PRIVATE_KEY?: string;
  ED25519_PUBLIC_JWK?: string;

  // Optional injection points used by tests / isolates
  OSDI_FETCH?: typeof fetch;

  // Optional Cloud extension seams. Self-hosted instances leave these unset.
  /** Resolve a short-lived GitHub installation token scoped strictly to `org`. */
  OSDI_GET_GITHUB_TOKEN?: (org: string) => Promise<string | null>;
  /** Trust X-Hub-Signature-256 verification already performed by an upstream edge ingress worker. */
  OSDI_TRUSTED_INTERNAL_WEBHOOK?: boolean;
  /** Override internal write authentication (for example Cloud PAT or OIDC validation). */
  OSDI_AUTHENTICATE_INTERNAL?: (
    request: Request,
    config: OSDIConfig,
  ) => Promise<InternalAuth | null>;
  /** Reserved flag for Zero-Config onboarding when `<org>/.osdi` does not exist yet. */
  OSDI_ZERO_CONFIG_FALLBACK?: boolean;
}

const configCache = new WeakMap<object, OSDIConfig>();

export function parseConfig(raw: unknown): OSDIConfig {
  let value: unknown = raw;
  if (typeof raw === 'string') {
    try {
      value = JSON.parse(raw);
    } catch (error) {
      throw new Error(`OSDI_CONFIG is not valid JSON: ${(error as Error).message}`);
    }
  }
  const parsed = OSDIConfigSchema.safeParse(value);
  if (!parsed.success) {
    throw new Error(
      `Invalid OSDI_CONFIG: ${parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`,
    );
  }
  return parsed.data;
}

export function getConfig(env: Pick<OSDIEnv, 'OSDI_CONFIG'>): OSDIConfig {
  const cacheKey = env as object;
  const cached = configCache.get(cacheKey);
  if (cached) return cached;
  const parsed = parseConfig(env.OSDI_CONFIG);
  configCache.set(cacheKey, parsed);
  return parsed;
}

export function isAllowedOrg(config: OSDIConfig, org: string | null | undefined): boolean {
  if (!org) return false;
  return config.orgs.includes(org.toLowerCase());
}
