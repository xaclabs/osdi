import type { OSDIEnv } from '../config';
import {
  decryptSecret,
  encryptSecret,
  generateEd25519Keypair,
  parseJwk,
  publicJwkFromPrivate,
} from './crypto';

export const SECRET_ENV_OVERRIDES: Record<string, keyof OSDIEnv> = {
  github_app_id: 'GITHUB_APP_ID',
  github_app_private_key: 'GITHUB_APP_PRIVATE_KEY',
  github_webhook_secret: 'GITHUB_WEBHOOK_SECRET',
  discord_bot_token: 'DISCORD_BOT_TOKEN',
  ed25519_private_key: 'ED25519_PRIVATE_KEY',
  ed25519_public_jwk: 'ED25519_PUBLIC_JWK',
};

export function getMasterKey(env: Pick<OSDIEnv, 'OSDI_MASTER_KEY'>): string {
  if (!env.OSDI_MASTER_KEY) throw new Error('OSDI_MASTER_KEY is not configured');
  return env.OSDI_MASTER_KEY;
}

/**
 * Returns a system_kv value or null. Direct Worker Secret env bindings always take precedence
 * over D1 rows (so pure-Terraform secret management can override values stored by `osdi setup`
 * / `POST /api/internal/bootstrap` at runtime).
 */
export async function getSystemValue(env: OSDIEnv, key: string): Promise<string | null> {
  const envName = SECRET_ENV_OVERRIDES[key];
  if (envName) {
    const direct = env[envName];
    if (typeof direct === 'string' && direct.length > 0) return direct;
  }
  const row = await env.DB.prepare('SELECT value, is_secret FROM system_kv WHERE key = ?')
    .bind(key)
    .first<{ value: string; is_secret: number }>();
  if (!row) return null;
  if (row.is_secret === 1) {
    return decryptSecret(row.value, getMasterKey(env));
  }
  return row.value;
}

export async function setSystemValue(
  env: OSDIEnv,
  key: string,
  value: string,
  isSecret: boolean,
  now: number = Date.now(),
): Promise<void> {
  // If an explicit env override exists, still persist into system_kv so bootstrap configuration remains durable.
  const stored = isSecret ? await encryptSecret(value, getMasterKey(env)) : value;
  await env.DB.prepare(
    `INSERT INTO system_kv (key, value, is_secret, updated_at)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, is_secret = excluded.is_secret, updated_at = excluded.updated_at`,
  )
    .bind(key, stored, isSecret ? 1 : 0, now)
    .run();
}

export interface SigningKeys {
  privateJwk: JsonWebKey;
  publicJwk: JsonWebKey;
}

export function parsePrivateKeyValue(value: string): JsonWebKey {
  const trimmed = value.trim();
  try {
    return parseJwk(trimmed);
  } catch {
    throw new Error('ED25519 private key must be a JWK JSON string');
  }
}

/** Ensures an Ed25519 signing keypair exists; bootstrap generates it eagerly, this is a safe fallback. */
export async function ensureSigningKeys(
  env: OSDIEnv,
  now: number = Date.now(),
): Promise<SigningKeys> {
  const envPrivate = env.ED25519_PRIVATE_KEY?.trim();
  if (envPrivate) {
    const privateJwk = parsePrivateKeyValue(envPrivate);
    const publicJwk = env.ED25519_PUBLIC_JWK?.trim()
      ? parseJwk(env.ED25519_PUBLIC_JWK)
      : await publicJwkFromPrivate(privateJwk);
    return { privateJwk, publicJwk };
  }

  const privateRow = await env.DB.prepare('SELECT value, is_secret FROM system_kv WHERE key = ?')
    .bind('ed25519_private_key')
    .first<{ value: string; is_secret: number }>();

  if (privateRow) {
    const rawPrivate =
      privateRow.is_secret === 1
        ? await decryptSecret(privateRow.value, getMasterKey(env))
        : privateRow.value;
    const privateJwk = parsePrivateKeyValue(rawPrivate);
    const publicRow = await env.DB.prepare('SELECT value FROM system_kv WHERE key = ?')
      .bind('ed25519_public_jwk')
      .first<{ value: string }>();
    const publicJwk = publicRow
      ? parseJwk(publicRow.value)
      : await publicJwkFromPrivate(privateJwk);
    return { privateJwk, publicJwk };
  }

  const generated = await generateEd25519Keypair();
  const publicJson = JSON.stringify(generated.publicJwk);
  const encryptedPrivate = await encryptSecret(
    JSON.stringify(generated.privateJwk),
    getMasterKey(env),
  );
  // INSERT OR IGNORE inside one batch: the first concurrent writer wins both rows atomically.
  await env.DB.batch([
    env.DB.prepare(
      `INSERT OR IGNORE INTO system_kv (key, value, is_secret, updated_at)
       VALUES ('ed25519_private_key', ?, 1, ?)`,
    ).bind(encryptedPrivate, now),
    env.DB.prepare(
      `INSERT OR IGNORE INTO system_kv (key, value, is_secret, updated_at)
       VALUES ('ed25519_public_jwk', ?, 0, ?)`,
    ).bind(publicJson, now),
  ]);

  const winningPrivate = await env.DB.prepare(
    'SELECT value, is_secret FROM system_kv WHERE key = ?',
  )
    .bind('ed25519_private_key')
    .first<{ value: string; is_secret: number }>();
  if (!winningPrivate) throw new Error('Failed to persist Ed25519 private key');
  const rawPrivate =
    winningPrivate.is_secret === 1
      ? await decryptSecret(winningPrivate.value, getMasterKey(env))
      : winningPrivate.value;
  const privateJwk = parsePrivateKeyValue(rawPrivate);
  const winningPublic = await env.DB.prepare('SELECT value FROM system_kv WHERE key = ?')
    .bind('ed25519_public_jwk')
    .first<{ value: string }>();
  const publicJwk = winningPublic
    ? parseJwk(winningPublic.value)
    : await publicJwkFromPrivate(privateJwk);
  return { privateJwk, publicJwk };
}

/** Read-only public key lookup; generates + persists a keypair only if none exists yet. */
export async function getPublicSigningJwk(
  env: OSDIEnv,
  now: number = Date.now(),
): Promise<JsonWebKey> {
  const envPublic = env.ED25519_PUBLIC_JWK?.trim();
  if (envPublic) return parseJwk(envPublic);
  if (env.ED25519_PRIVATE_KEY?.trim()) {
    return publicJwkFromPrivate(env.ED25519_PRIVATE_KEY);
  }
  const publicRow = await env.DB.prepare('SELECT value FROM system_kv WHERE key = ?')
    .bind('ed25519_public_jwk')
    .first<{ value: string }>();
  if (publicRow) return parseJwk(publicRow.value);
  const keys = await ensureSigningKeys(env, now);
  return keys.publicJwk;
}
