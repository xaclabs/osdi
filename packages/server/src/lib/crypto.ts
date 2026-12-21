/**
 * Web Crypto helpers used across the Worker:
 * - HMAC-SHA256 verification
 * - AES-256-GCM encryption for secrets at rest (`system_kv.is_secret = 1`)
 * - Ed25519 signing key generation / signing / verification
 * - JWT helpers for GitHub App (RS256) signing
 */

import {
  base64UrlToBytes,
  bytesToBase64Url,
  canonicalizeJson,
  normalizePublicJwk,
  verifyProofDocument,
} from '@osdi/shared';

export {
  base64UrlToBytes,
  bytesToBase64Url,
  canonicalizeJson,
  normalizePublicJwk,
  verifyProofDocument,
};

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function bs(bytes: Uint8Array): BufferSource {
  return bytes as unknown as BufferSource;
}

export function utf8(value: string): Uint8Array {
  return encoder.encode(value);
}

export function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

export function hexToBytes(hex: string): Uint8Array {
  const clean = hex.startsWith('0x') ? hex.slice(2) : hex;
  if (clean.length % 2 !== 0) throw new Error('Invalid hex string');
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  return out;
}

export function timingSafeEqualStrings(a: string, b: string): boolean {
  const left = encoder.encode(a);
  const right = encoder.encode(b);
  if (left.length !== right.length) {
    // Still compare to avoid leaking early-return timing shape for same-length inputs.
    let diff = left.length ^ right.length;
    const len = Math.max(left.length, right.length);
    for (let i = 0; i < len; i++) {
      diff |= (left[i % (left.length || 1)] ?? 0) ^ (right[i % (right.length || 1)] ?? 0);
    }
    return diff === 0 && left.length === right.length;
  }
  let diff = 0;
  for (let i = 0; i < left.length; i++) diff |= left[i] ^ right[i];
  return diff === 0;
}

export async function sha256Bytes(data: string | Uint8Array): Promise<Uint8Array> {
  const bytes = typeof data === 'string' ? utf8(data) : data;
  const digest = await crypto.subtle.digest('SHA-256', bs(bytes));
  return new Uint8Array(digest);
}

export async function sha256Hex(data: string | Uint8Array): Promise<string> {
  return bytesToHex(await sha256Bytes(data));
}

/** Deterministic, truncated SHA-256 content fingerprint used for dirty checks. */
export async function contentHash(parts: unknown): Promise<string> {
  const serialized = typeof parts === 'string' ? parts : canonicalizeJson(parts);
  return (await sha256Hex(serialized)).slice(0, 32);
}

export async function hmacSha256(secret: string, body: string | Uint8Array): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey(
    'raw',
    bs(utf8(secret)),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const payload = typeof body === 'string' ? utf8(body) : body;
  const sig = await crypto.subtle.sign('HMAC', key, bs(payload));
  return new Uint8Array(sig);
}

export async function hmacSha256Hex(secret: string, body: string | Uint8Array): Promise<string> {
  return bytesToHex(await hmacSha256(secret, body));
}

/** Verify `X-Hub-Signature-256: sha256=<hex>` in constant time. */
export async function verifyGithubSignature(
  secret: string,
  body: string | Uint8Array,
  signatureHeader: string | null | undefined,
): Promise<boolean> {
  if (!signatureHeader || !secret) return false;
  const prefix = 'sha256=';
  if (!signatureHeader.startsWith(prefix)) return false;
  const provided = signatureHeader.slice(prefix.length).toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(provided)) return false;
  const expected = await hmacSha256Hex(secret, body);
  return timingSafeEqualStrings(expected, provided);
}

// ---------------------------------------------------------------------------
// AES-256-GCM secret encryption
// ---------------------------------------------------------------------------

async function decodeMasterKey(masterKey: string): Promise<Uint8Array> {
  const value = masterKey.trim();
  // Hex encoded 32-byte key
  if (/^[0-9a-fA-F]{64}$/.test(value)) return hexToBytes(value);
  // base64 / base64url encoded 32-byte key
  if (/^[A-Za-z0-9+/_-]+={0,2}$/.test(value) && value.length >= 40) {
    try {
      const decoded = base64UrlToBytes(value);
      if (decoded.length === 32) return decoded;
    } catch {
      // fall through
    }
  }
  // Raw string / fallback: derive a deterministic 32-byte key with SHA-256.
  // Callers should supply a 32-byte base64/hex key in production.
  return sha256Bytes(value);
}

async function importMasterKey(masterKey: string): Promise<CryptoKey> {
  const raw = await decodeMasterKey(masterKey);
  return crypto.subtle.importKey('raw', bs(raw), { name: 'AES-GCM' }, false, [
    'encrypt',
    'decrypt',
  ]);
}

export async function encryptSecret(plaintext: string, masterKey: string): Promise<string> {
  const key = await importMasterKey(masterKey);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const cipher = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: bs(iv) },
    key,
    bs(utf8(plaintext)),
  );
  return `v1.${bytesToBase64Url(iv)}.${bytesToBase64Url(new Uint8Array(cipher))}`;
}

export async function decryptSecret(ciphertext: string, masterKey: string): Promise<string> {
  const parts = ciphertext.split('.');
  if (parts.length !== 3 || parts[0] !== 'v1')
    throw new Error('Unsupported secret ciphertext format');
  const iv = base64UrlToBytes(parts[1]);
  const data = base64UrlToBytes(parts[2]);
  const key = await importMasterKey(masterKey);
  const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bs(iv) }, key, bs(data));
  return decoder.decode(plain);
}

// ---------------------------------------------------------------------------
// Ed25519 keys and signatures
// ---------------------------------------------------------------------------

export interface Ed25519Keypair {
  publicJwk: JsonWebKey;
  privateJwk: JsonWebKey;
}

export async function generateEd25519Keypair(): Promise<Ed25519Keypair> {
  const pair = (await crypto.subtle.generateKey({ name: 'Ed25519' }, true, [
    'sign',
    'verify',
  ])) as CryptoKeyPair;
  const publicJwk = await crypto.subtle.exportKey('jwk', pair.publicKey);
  const privateJwk = await crypto.subtle.exportKey('jwk', pair.privateKey);
  return { publicJwk: normalizePublicJwk(publicJwk), privateJwk };
}

export function parseJwk(value: string | JsonWebKey): JsonWebKey {
  if (typeof value === 'string') {
    try {
      return JSON.parse(value) as JsonWebKey;
    } catch {
      throw new Error('Invalid JWK JSON');
    }
  }
  return value;
}

export async function publicJwkFromPrivate(
  privateJwkInput: string | JsonWebKey,
): Promise<JsonWebKey> {
  const privateJwk = parseJwk(privateJwkInput);
  if (!privateJwk.x) throw new Error('Private JWK is missing public coordinate x');
  return normalizePublicJwk({ kty: 'OKP', crv: 'Ed25519', x: privateJwk.x });
}

export async function signPayload(
  privateJwkInput: string | JsonWebKey,
  payload: string | Uint8Array,
): Promise<string> {
  const privateJwk = parseJwk(privateJwkInput);
  const key = await crypto.subtle.importKey('jwk', privateJwk, { name: 'Ed25519' }, false, [
    'sign',
  ]);
  const data = typeof payload === 'string' ? utf8(payload) : payload;
  const signature = await crypto.subtle.sign('Ed25519', key, bs(data));
  return bytesToBase64Url(new Uint8Array(signature));
}

export async function verifyPayload(
  publicJwkInput: string | JsonWebKey,
  payload: string | Uint8Array,
  signatureBase64Url: string,
): Promise<boolean> {
  try {
    const publicJwk = normalizePublicJwk(parseJwk(publicJwkInput));
    const key = await crypto.subtle.importKey('jwk', publicJwk, { name: 'Ed25519' }, false, [
      'verify',
    ]);
    const data = typeof payload === 'string' ? utf8(payload) : payload;
    const signature = base64UrlToBytes(signatureBase64Url);
    return await crypto.subtle.verify('Ed25519', key, bs(signature), bs(data));
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// PEM / RSA helpers (GitHub App JWT signing)
// ---------------------------------------------------------------------------

export function pemToDer(pem: string): Uint8Array {
  const b64 = pem
    .replace(/-----BEGIN [A-Z0-9 ]+-----/g, '')
    .replace(/-----END [A-Z0-9 ]+-----/g, '')
    .replace(/\s+/g, '');
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function derLength(length: number): Uint8Array {
  if (length < 0x80) return new Uint8Array([length]);
  const bytes: number[] = [];
  let n = length;
  while (n > 0) {
    bytes.unshift(n & 0xff);
    n >>= 8;
  }
  return new Uint8Array([0x80 | bytes.length, ...bytes]);
}

function derWrap(tag: number, content: Uint8Array): Uint8Array {
  const len = derLength(content.length);
  const out = new Uint8Array(1 + len.length + content.length);
  out[0] = tag;
  out.set(len, 1);
  out.set(content, 1 + len.length);
  return out;
}

function concatBytes(...chunks: Uint8Array[]): Uint8Array {
  const total = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

/** Convert a PKCS#1 RSA private key (GitHub App format) into PKCS#8 for Web Crypto. */
function pkcs1ToPkcs8(pkcs1: Uint8Array): Uint8Array {
  const version = new Uint8Array([0x02, 0x01, 0x00]);
  const rsaAlgorithm = new Uint8Array([
    0x30, 0x0d, 0x06, 0x09, 0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x01, 0x05, 0x00,
  ]);
  const privateKeyOctet = derWrap(0x04, pkcs1);
  return derWrap(0x30, concatBytes(version, rsaAlgorithm, privateKeyOctet));
}

export async function importRsaPrivateKey(pem: string): Promise<CryptoKey> {
  let der = pemToDer(pem);
  if (pem.includes('BEGIN RSA PRIVATE KEY')) {
    der = pkcs1ToPkcs8(der);
  }
  return crypto.subtle.importKey(
    'pkcs8',
    bs(der),
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false,
    ['sign'],
  );
}

export async function signRs256(privateKey: CryptoKey, signingInput: string): Promise<string> {
  const sig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', privateKey, bs(utf8(signingInput)));
  return bytesToBase64Url(new Uint8Array(sig));
}

export async function createGithubAppJwt(
  appId: string,
  privateKeyPem: string,
  nowMs: number = Date.now(),
): Promise<string> {
  const header = bytesToBase64Url(utf8(JSON.stringify({ alg: 'RS256', typ: 'JWT' })));
  const iat = Math.floor(nowMs / 1000) - 60;
  const exp = Math.floor(nowMs / 1000) + 9 * 60;
  const payload = bytesToBase64Url(utf8(JSON.stringify({ iat, exp, iss: String(appId) })));
  const key = await importRsaPrivateKey(privateKeyPem);
  const signature = await signRs256(key, `${header}.${payload}`);
  return `${header}.${payload}.${signature}`;
}
