import type { Context } from 'hono';
import { z } from 'zod';
import { getConfig, type OSDIEnv } from '../config';
import { timingSafeEqualStrings } from '../lib/crypto';
import { ensureSigningKeys, setSystemValue } from '../lib/secrets';
import { validationErrorBody } from '../lib/util';

const GITHUB_KEYS = ['github_app_id', 'github_app_private_key', 'github_webhook_secret'] as const;

const nonEmptyString = z
  .string()
  .refine((value) => value.trim().length > 0, { message: 'Must be a non-empty string' })
  .transform((value) => value.trim());

const BootstrapBodySchema = z.object({
  github_app_id: nonEmptyString.optional(),
  github_app_private_key: nonEmptyString.optional(),
  github_webhook_secret: nonEmptyString.optional(),
  discord_bot_token: nonEmptyString.optional(),
});

/**
 * Strict admin-only authentication for internal bootstrap endpoints.
 * Only accepts `Authorization: Bearer <OSDI_ADMIN_TOKEN>`; never query params or bodies.
 */
function requireAdmin(c: Context<{ Bindings: OSDIEnv }>): Response | null {
  const configured = c.env.OSDI_ADMIN_TOKEN;
  if (!configured) {
    return c.json({ ok: false, error: 'admin_token_not_configured' }, 500);
  }
  const match = /^Bearer\s+(.+)$/i.exec(c.req.header('authorization') ?? '');
  const provided = match?.[1]?.trim();
  if (!provided || !timingSafeEqualStrings(provided, configured)) {
    return c.json({ ok: false, error: 'unauthorized' }, 401);
  }
  return null;
}

interface BootstrapStatus {
  site_name: string;
  public_url: string;
  webhook_url: string;
  orgs: string[];
  github_app_configured: boolean;
  discord_configured: boolean;
  signing_key_ready: boolean;
}

async function readBootstrapStatus(env: OSDIEnv): Promise<BootstrapStatus> {
  const config = getConfig(env);
  const kvRows = await env.DB.prepare(
    "SELECT key FROM system_kv WHERE key IN ('github_app_id', 'github_app_private_key', 'github_webhook_secret', 'discord_bot_token', 'ed25519_private_key')",
  ).all<{ key: string }>();
  const keys = new Set((kvRows.results ?? []).map((row) => row.key));
  const isConfigured = (key: string, envValue: string | undefined): boolean =>
    keys.has(key) || (typeof envValue === 'string' && envValue.trim().length > 0);

  const githubAppConfigured =
    isConfigured('github_app_id', env.GITHUB_APP_ID) &&
    isConfigured('github_app_private_key', env.GITHUB_APP_PRIVATE_KEY) &&
    isConfigured('github_webhook_secret', env.GITHUB_WEBHOOK_SECRET);
  const discordConfigured = isConfigured('discord_bot_token', env.DISCORD_BOT_TOKEN);
  const signingKeyReady = isConfigured('ed25519_private_key', env.ED25519_PRIVATE_KEY);

  return {
    site_name: config.site_name,
    public_url: config.public_url,
    webhook_url: `${config.public_url}/webhooks/github`,
    orgs: config.orgs,
    github_app_configured: githubAppConfigured,
    discord_configured: discordConfigured,
    signing_key_ready: signingKeyReady,
  };
}

export async function handleBootstrapStatus(c: Context<{ Bindings: OSDIEnv }>): Promise<Response> {
  const denied = requireAdmin(c);
  if (denied) return denied;
  const status = await readBootstrapStatus(c.env);
  return c.json({ ok: true, ...status }, 200);
}

export async function handleBootstrapConfigure(
  c: Context<{ Bindings: OSDIEnv }>,
): Promise<Response> {
  const env = c.env;
  const denied = requireAdmin(c);
  if (denied) return denied;

  let rawBody: unknown;
  try {
    rawBody = await c.req.json();
  } catch {
    return c.json({ ok: false, error: 'invalid_json' }, 400);
  }
  const parsed = BootstrapBodySchema.safeParse(rawBody);
  if (!parsed.success) {
    return c.json(validationErrorBody(parsed.error.issues), 400);
  }

  const body = parsed.data;
  const providedGithub = GITHUB_KEYS.filter((key) => body[key] !== undefined);
  if (providedGithub.length > 0 && providedGithub.length < GITHUB_KEYS.length) {
    const missing = GITHUB_KEYS.filter((key) => body[key] === undefined);
    return c.json(
      validationErrorBody(
        missing.map((key) => ({
          path: [key],
          message:
            'github_app_id, github_app_private_key, and github_webhook_secret must be provided together',
        })),
      ),
      400,
    );
  }

  const now = Date.now();
  if (
    body.github_app_id !== undefined &&
    body.github_app_private_key !== undefined &&
    body.github_webhook_secret !== undefined
  ) {
    await setSystemValue(env, 'github_app_id', body.github_app_id, false, now);
    await setSystemValue(env, 'github_app_private_key', body.github_app_private_key, true, now);
    await setSystemValue(env, 'github_webhook_secret', body.github_webhook_secret, true, now);
  }
  if (body.discord_bot_token !== undefined) {
    await setSystemValue(env, 'discord_bot_token', body.discord_bot_token, true, now);
  }

  // Always ensure the instance Ed25519 signing keypair exists, even for an empty bootstrap body.
  await ensureSigningKeys(env, now);

  const status = await readBootstrapStatus(env);
  return c.json({ ok: true, ...status }, 200);
}
