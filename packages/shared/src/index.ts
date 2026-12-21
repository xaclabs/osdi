/**
 * Lightweight, dependency-free cryptographic/verification primitives shared between
 * the Cloudflare Worker server and the browser web client.
 */

/** Deterministic JSON canonicalization matching JSON.stringify semantics for arrays. */
export function canonicalizeJson(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    const encoded = JSON.stringify(value);
    return encoded === undefined ? 'null' : encoded;
  }
  if (Array.isArray(value)) {
    return `[${value
      .map((item) => {
        if (item === undefined || typeof item === 'function' || typeof item === 'symbol') {
          return 'null';
        }
        return canonicalizeJson(item);
      })
      .join(',')}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj)
    .filter((key) => {
      const item = obj[key];
      return item !== undefined && typeof item !== 'function' && typeof item !== 'symbol';
    })
    .sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalizeJson(obj[key])}`).join(',')}}`;
}

export function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function base64UrlToBytes(value: string): Uint8Array {
  const normalized = value.replace(/-/g, '+').replace(/_/g, '/');
  const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

export function normalizePublicJwk(jwk: JsonWebKey): JsonWebKey {
  if (jwk?.kty !== 'OKP' || jwk?.crv !== 'Ed25519' || typeof jwk?.x !== 'string') {
    throw new Error('Invalid Ed25519 public key JWK');
  }
  return {
    kty: 'OKP',
    crv: 'Ed25519',
    x: jwk.x,
    ext: true,
    key_ops: ['verify'],
  };
}

export type ProofVerificationFailureCode =
  | 'invalid_document'
  | 'missing_signature'
  | 'invalid_proof_type'
  | 'subject_login_mismatch'
  | 'invalid_public_key'
  | 'invalid_signature'
  | 'verification_error';

export type ProofVerificationFailureReason =
  | 'Proof document is not a JSON object'
  | 'Proof document is missing a signature'
  | 'Unexpected proof type'
  | 'Contributor login does not match proof subject'
  | 'Invalid Ed25519 public key JWK'
  | 'Signature does not match the canonical proof payload'
  | 'Ed25519 verification failed';

export type ProofFailureReason = ProofVerificationFailureReason;
export type ProofFailureCode = ProofVerificationFailureCode;
export type VerifyProofResult = ProofVerificationResult;

export interface ProofVerificationResult {
  valid: boolean;
  algorithm: 'Ed25519';
  reason?: ProofVerificationFailureReason;
  code?: ProofVerificationFailureCode;
  payload?: Record<string, unknown>;
  publicKey?: JsonWebKey;
}

function invalid(
  code: ProofVerificationFailureCode,
  reason: ProofVerificationFailureReason,
): ProofVerificationResult {
  return { valid: false, algorithm: 'Ed25519', code, reason };
}

function asBufferSource(bytes: Uint8Array): BufferSource {
  return bytes as unknown as BufferSource;
}

/**
 * Verifies an Ed25519-signed OSDI contributor proof document. The signature covers the
 * canonical JSON of the proof without its `signature` field.
 */
export async function verifyProofDocument(
  publicKeyJwk: JsonWebKey,
  proof: Record<string, unknown>,
  expectedLogin?: string,
): Promise<ProofVerificationResult> {
  try {
    if (!proof || typeof proof !== 'object' || Array.isArray(proof)) {
      return invalid('invalid_document', 'Proof document is not a JSON object');
    }
    const signature = proof.signature;
    if (typeof signature !== 'string' || signature.length === 0) {
      return invalid('missing_signature', 'Proof document is missing a signature');
    }
    if (proof.type !== 'osdi.contributor_proof') {
      return invalid('invalid_proof_type', 'Unexpected proof type');
    }
    if (expectedLogin !== undefined && expectedLogin !== null && expectedLogin !== '') {
      const subject = proof.subject;
      const subjectLogin =
        subject && typeof subject === 'object' && !Array.isArray(subject)
          ? (subject as { github_login?: unknown }).github_login
          : undefined;
      if (
        typeof subjectLogin !== 'string' ||
        subjectLogin.toLowerCase() !== String(expectedLogin).trim().toLowerCase()
      ) {
        return invalid('subject_login_mismatch', 'Contributor login does not match proof subject');
      }
    }
    let normalizedKey: JsonWebKey;
    try {
      normalizedKey = normalizePublicJwk(publicKeyJwk);
    } catch {
      return invalid('invalid_public_key', 'Invalid Ed25519 public key JWK');
    }
    const { signature: _signature, ...payload } = proof;
    const canonical = canonicalizeJson(payload);
    const key = await crypto.subtle.importKey('jwk', normalizedKey, { name: 'Ed25519' }, false, [
      'verify',
    ]);
    const signatureBytes = base64UrlToBytes(signature);
    const data = new TextEncoder().encode(canonical);
    const valid = await crypto.subtle.verify(
      'Ed25519',
      key,
      asBufferSource(signatureBytes),
      asBufferSource(data),
    );
    if (!valid) {
      return invalid('invalid_signature', 'Signature does not match the canonical proof payload');
    }
    return {
      valid: true,
      algorithm: 'Ed25519',
      payload,
      publicKey: publicKeyJwk,
    };
  } catch {
    return invalid('verification_error', 'Ed25519 verification failed');
  }
}
