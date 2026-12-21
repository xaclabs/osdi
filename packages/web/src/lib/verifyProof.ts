import {
  base64UrlToBytes,
  canonicalizeJson,
  normalizePublicJwk,
  type ProofFailureCode,
  type ProofVerificationResult,
  verifyProofDocument,
} from '@osdi/shared';
import type { ProofDocument } from './types';

export type { ProofVerificationResult } from '@osdi/shared';
export { base64UrlToBytes, canonicalizeJson, normalizePublicJwk, verifyProofDocument };

/** Explicit, machine-readable verification outcome state. */
export type ProofVerificationStatus = 'verified' | 'invalid' | 'unavailable' | 'network_error';

export interface ProofVerificationOutcome {
  valid: boolean;
  algorithm: 'Ed25519';
  status: ProofVerificationStatus;
  reason?: string;
  code?: ProofFailureCode;
  payload?: Record<string, unknown>;
  publicKey?: JsonWebKey;
  proof?: ProofDocument;
  publicKeyJwk?: JsonWebKey;
}

export interface FetchVerifyOptions {
  baseUrl?: string;
  fetchImpl?: typeof fetch;
}

function unavailableOutcome(reason: string): ProofVerificationOutcome {
  return {
    valid: false,
    algorithm: 'Ed25519',
    status: 'unavailable',
    reason,
  };
}

function networkErrorOutcome(reason: string): ProofVerificationOutcome {
  return {
    valid: false,
    algorithm: 'Ed25519',
    status: 'network_error',
    reason,
  };
}

function toOutcome(
  result: ProofVerificationResult,
  proof: ProofDocument,
  publicKeyJwk: JsonWebKey,
): ProofVerificationOutcome {
  return {
    valid: result.valid,
    algorithm: 'Ed25519',
    status: result.valid ? 'verified' : 'invalid',
    reason: result.reason,
    code: result.code,
    payload: result.payload,
    publicKey: result.publicKey,
    proof,
    publicKeyJwk,
  };
}

/**
 * Fetches `/.well-known/osdi-pubkey.json` and `/c/:login/proof.json` and verifies the
 * signature locally with `crypto.subtle.verify('Ed25519', ...)` using the shared verifier.
 * Subject binding (`proof.subject.github_login === login`) and strict proof type checks are
 * enforced by `verifyProofDocument`.
 */
export async function fetchAndVerifyProof(
  login: string,
  options: FetchVerifyOptions = {},
): Promise<ProofVerificationOutcome> {
  const baseUrl = (options.baseUrl ?? '').replace(/\/+$/, '');
  const fetchImpl = options.fetchImpl ?? fetch;
  const encodedLogin = encodeURIComponent(login.toLowerCase());

  let proofResponse: Response;
  let pubkeyResponse: Response;
  try {
    [proofResponse, pubkeyResponse] = await Promise.all([
      fetchImpl(`${baseUrl}/c/${encodedLogin}/proof.json`, {
        headers: { Accept: 'application/json' },
      }),
      fetchImpl(`${baseUrl}/.well-known/osdi-pubkey.json`, {
        headers: { Accept: 'application/json' },
      }),
    ]);
  } catch (error) {
    return networkErrorOutcome(
      error instanceof Error
        ? `Network error: ${error.message}`
        : 'Network error fetching proof or public key',
    );
  }

  if (!proofResponse.ok) {
    return unavailableOutcome(`Proof unavailable (HTTP ${proofResponse.status})`);
  }
  if (!pubkeyResponse.ok) {
    return unavailableOutcome(`Public key unavailable (HTTP ${pubkeyResponse.status})`);
  }

  let proof: ProofDocument;
  let publicKeyJwk: JsonWebKey;
  try {
    proof = (await proofResponse.json()) as ProofDocument;
    publicKeyJwk = (await pubkeyResponse.json()) as JsonWebKey;
  } catch (error) {
    return networkErrorOutcome(
      error instanceof Error
        ? `Network error: ${error.message}`
        : 'Failed to read proof or public key response',
    );
  }

  const result = await verifyProofDocument(
    publicKeyJwk,
    proof as unknown as Record<string, unknown>,
    login,
  );
  return toOutcome(result, proof, publicKeyJwk);
}
