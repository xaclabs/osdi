import { createVerify, generateKeyPairSync } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  canonicalizeJson,
  createGithubAppJwt,
  decryptSecret,
  encryptSecret,
  generateEd25519Keypair,
  hmacSha256Hex,
  signPayload,
  timingSafeEqualStrings,
  verifyGithubSignature,
  verifyPayload,
} from '../src/lib/crypto';

describe('HMAC-SHA256 webhook verification', () => {
  it('verifies a valid sha256 signature and rejects tampering', async () => {
    const secret = 'top-secret-webhook-key';
    const body = JSON.stringify({ hello: '世界', action: 'opened' });
    const sig = `sha256=${await hmacSha256Hex(secret, body)}`;
    expect(await verifyGithubSignature(secret, body, sig)).toBe(true);
    expect(await verifyGithubSignature(secret, `${body} `, sig)).toBe(false);
    expect(await verifyGithubSignature('wrong-secret', body, sig)).toBe(false);
    expect(await verifyGithubSignature(secret, body, null)).toBe(false);
    expect(await verifyGithubSignature(secret, body, 'sha1=deadbeef')).toBe(false);
    expect(timingSafeEqualStrings('abc', 'abc')).toBe(true);
    expect(timingSafeEqualStrings('abc', 'abd')).toBe(false);
  });
});

describe('AES-256-GCM secret encryption', () => {
  it('round-trips plaintext with random IVs and rejects wrong keys / tampering', async () => {
    const masterKey = Buffer.alloc(32, 7).toString('base64');
    const otherKey = Buffer.alloc(32, 8).toString('base64');
    const plaintext = '-----BEGIN PRIVATE KEY-----\nsecret-material\n-----END PRIVATE KEY-----';
    const first = await encryptSecret(plaintext, masterKey);
    const second = await encryptSecret(plaintext, masterKey);
    expect(first).not.toBe(second);
    expect(first.startsWith('v1.')).toBe(true);
    expect(first).not.toContain('secret-material');
    expect(await decryptSecret(first, masterKey)).toBe(plaintext);
    await expect(decryptSecret(first, otherKey)).rejects.toThrow();
    const parts = first.split('.');
    const tampered = `${parts[0]}.${parts[1]}.${parts[2].slice(0, -2)}AA`;
    await expect(decryptSecret(tampered, masterKey)).rejects.toThrow();
  });
});

describe('Ed25519 proof signing', () => {
  it('generates JWK keypairs, signs payloads and detects tampering', async () => {
    const keys = await generateEd25519Keypair();
    expect(keys.publicJwk.kty).toBe('OKP');
    expect(keys.publicJwk.crv).toBe('Ed25519');
    expect(keys.publicJwk.x).toBeTruthy();
    const payload = canonicalizeJson({ b: 2, a: 1, nested: { z: '日志', y: [3, 2, 1] } });
    const signature = await signPayload(keys.privateJwk, payload);
    expect(await verifyPayload(keys.publicJwk, payload, signature)).toBe(true);
    expect(await verifyPayload(keys.publicJwk, `${payload} `, signature)).toBe(false);
    const other = await generateEd25519Keypair();
    expect(await verifyPayload(other.publicJwk, payload, signature)).toBe(false);
  });
});

describe('GitHub App JWT RSA signing', () => {
  it('signs with a real PKCS#1 RSA private key PEM (-----BEGIN RSA PRIVATE KEY-----)', async () => {
    const { privateKey, publicKey } = generateKeyPairSync('rsa', {
      modulusLength: 2048,
      privateKeyEncoding: { type: 'pkcs1', format: 'pem' },
      publicKeyEncoding: { type: 'spki', format: 'pem' },
    });
    expect(privateKey.startsWith('-----BEGIN RSA PRIVATE KEY-----')).toBe(true);
    const now = Date.parse('2026-06-01T00:00:00.000Z');
    const jwt = await createGithubAppJwt('4321', privateKey, now);
    const parts = jwt.split('.');
    expect(parts).toHaveLength(3);
    const header = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8'));
    const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
    expect(header).toEqual({ alg: 'RS256', typ: 'JWT' });
    expect(payload.iss).toBe('4321');
    expect(payload.exp - payload.iat).toBe(10 * 60);
    const verifier = createVerify('RSA-SHA256');
    verifier.update(`${parts[0]}.${parts[1]}`);
    verifier.end();
    expect(verifier.verify(publicKey, Buffer.from(parts[2], 'base64url'))).toBe(true);
  });
});
