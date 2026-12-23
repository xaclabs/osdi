import type { OSDIEnv } from '../config';
import { createGithubAppJwt, parseJwk, publicJwkFromPrivate } from './crypto';

/** Worker Secret keys are read strictly from `env.*` and are never stored in D1 `system_kv`. */
export const SECRET_ENV_OVERRIDES: Record<string, keyof OSDIEnv> = {
  github_app_id: 'GITHUB_APP_ID',
  github_app_private_key: 'GITHUB_APP_PRIVATE_KEY',
  github_webhook_secret: 'GITHUB_WEBHOOK_SECRET',
  discord_bot_token: 'DISCORD_BOT_TOKEN',
  ed25519_private_key: 'ED25519_PRIVATE_KEY',
  ed25519_public_jwk: 'ED25519_PUBLIC_JWK',
};

export class SigningKeyNotConfiguredError extends Error {
  constructor(
    message = 'Ed25519 signing key is not configured. Run `osdi setup` to configure Worker Secrets.',
  ) {
    super(message);
    this.name = 'SigningKeyNotConfiguredError';
  }
}

function trimmedEnvValue(env: Pick<OSDIEnv, keyof OSDIEnv>, name: keyof OSDIEnv): string | null {
  const raw = env[name];
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/**
 * Returns an instance configuration value or null.
 * Secret keys are read strictly from Worker Secret env bindings; they are never read from D1.
 * Non-secret metadata may be read from `system_kv` rows where `is_secret = 0`.
 */
export async function getSystemValue(env: OSDIEnv, key: string): Promise<string | null> {
  const secretEnvName = SECRET_ENV_OVERRIDES[key];
  if (secretEnvName) {
    return trimmedEnvValue(env, secretEnvName);
  }
  if (key === 'github_app_slug') {
    const direct = trimmedEnvValue(env, 'GITHUB_APP_SLUG');
    if (direct) return direct;
  }
  const row = await env.DB.prepare('SELECT value FROM system_kv WHERE key = ? AND is_secret = 0')
    .bind(key)
    .first<{ value: string }>();
  if (!row) return null;
  if (key === 'github_app_slug') {
    const trimmed = row.value.trim();
    return trimmed.length > 0 ? trimmed : null;
  }
  return row.value;
}

/** Stores non-secret runtime metadata in `system_kv`. Secret keys are rejected. */
export async function setSystemValue(
  env: OSDIEnv,
  key: string,
  value: string,
  now: number = Date.now(),
): Promise<void> {
  if (SECRET_ENV_OVERRIDES[key]) {
    throw new Error(
      `Refusing to store secret key "${key}" in D1 system_kv; configure Worker Secrets instead.`,
    );
  }
  await env.DB.prepare(
    `INSERT INTO system_kv (key, value, is_secret, updated_at)
     VALUES (?, ?, 0, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, is_secret = 0, updated_at = excluded.updated_at`,
  )
    .bind(key, value, now)
    .run();
}

export interface SigningKeys {
  privateJwk: JsonWebKey;
  publicJwk: JsonWebKey;
}

function isOkpEd25519PrivateJwk(jwk: JsonWebKey | null | undefined): jwk is JsonWebKey {
  if (!jwk || typeof jwk !== 'object') return false;
  return (
    jwk.kty === 'OKP' &&
    jwk.crv === 'Ed25519' &&
    typeof jwk.x === 'string' &&
    jwk.x.length > 0 &&
    typeof jwk.d === 'string' &&
    jwk.d.length > 0
  );
}

export function parsePrivateKeyValue(value: string): JsonWebKey {
  const trimmed = value.trim();
  let parsed: JsonWebKey;
  try {
    parsed = parseJwk(trimmed);
  } catch {
    throw new SigningKeyNotConfiguredError(
      'ED25519_PRIVATE_KEY must be an OKP/Ed25519 private JWK JSON string.',
    );
  }
  if (!isOkpEd25519PrivateJwk(parsed)) {
    throw new SigningKeyNotConfiguredError(
      'ED25519_PRIVATE_KEY must be an OKP/Ed25519 private JWK JSON string.',
    );
  }
  return parsed;
}

/** Ensures the Ed25519 signing keypair from Worker Secret env bindings; never writes to D1. */
export async function ensureSigningKeys(env: OSDIEnv): Promise<SigningKeys> {
  const envPrivate = env.ED25519_PRIVATE_KEY?.trim();
  if (!envPrivate) throw new SigningKeyNotConfiguredError();
  const privateJwk = parsePrivateKeyValue(envPrivate);
  const envPublic = env.ED25519_PUBLIC_JWK?.trim();
  const publicJwk = envPublic ? parseJwk(envPublic) : await publicJwkFromPrivate(privateJwk);
  return { privateJwk, publicJwk };
}

/** Read-only public key lookup from Worker Secret env bindings; never writes to D1. */
export async function getPublicSigningJwk(env: OSDIEnv): Promise<JsonWebKey> {
  const envPublic = env.ED25519_PUBLIC_JWK?.trim();
  if (envPublic) return parseJwk(envPublic);
  const envPrivate = env.ED25519_PRIVATE_KEY?.trim();
  if (envPrivate) return publicJwkFromPrivate(parsePrivateKeyValue(envPrivate));
  throw new SigningKeyNotConfiguredError();
}

export interface GithubAppConfigValidation {
  configured: boolean;
  valid: boolean;
  slug: string | null;
}

/** Validates GitHub App Worker Secrets and proves the private key PEM can sign an App JWT. */
export async function validateGithubAppConfig(
  env: Pick<
    OSDIEnv,
    'GITHUB_APP_ID' | 'GITHUB_APP_PRIVATE_KEY' | 'GITHUB_WEBHOOK_SECRET' | 'GITHUB_APP_SLUG'
  >,
): Promise<GithubAppConfigValidation> {
  const appId = env.GITHUB_APP_ID?.trim() ?? '';
  const privateKey = env.GITHUB_APP_PRIVATE_KEY?.trim() ?? '';
  const webhookSecret = env.GITHUB_WEBHOOK_SECRET?.trim() ?? '';
  const slug = env.GITHUB_APP_SLUG?.trim() || null;
  const configured = appId.length > 0 && privateKey.length > 0 && webhookSecret.length > 0;
  let valid = false;
  if (configured) {
    try {
      await createGithubAppJwt(appId, privateKey, Date.now());
      valid = true;
    } catch {
      valid = false;
    }
  }
  return { configured, valid, slug };
}

/** Returns true iff `ED25519_PRIVATE_KEY` is a valid OKP/Ed25519 private JWK. */
export function isSigningKeyConfigured(env: Pick<OSDIEnv, 'ED25519_PRIVATE_KEY'>): boolean {
  const raw = env.ED25519_PRIVATE_KEY?.trim();
  if (!raw) return false;
  try {
    parsePrivateKeyValue(raw);
    return true;
  } catch {
    return false;
  }
}
