// @vitest-environment node

import {
  base64UrlToBytes,
  canonicalizeJson,
  normalizePublicJwk,
  verifyProofDocument,
} from '@osdi/shared';
import { describe, expect, it } from 'vitest';
import { createSignedProof } from '../test/crypto';
import { fetchAndVerifyProof } from './verifyProof';

const basePayload = {
  version: 1,
  type: 'osdi.contributor_proof',
  subject: { github_login: 'alice', avatar_url: null },
  stats: { prs_merged: 2, prs_reviewed: 4 },
  generated_at: 1_700_000_000_000,
};

describe('browser-side Ed25519 proof verification', () => {
  it('canonicalizes JSON deterministically (sorted keys, no whitespace, arrays preserved)', () => {
    expect(canonicalizeJson({ b: 1, a: { d: 2, c: [3, { z: 1, y: 2 }] } })).toBe(
      '{"a":{"c":[3,{"y":2,"z":1}],"d":2},"b":1}',
    );
    expect(canonicalizeJson({ a: undefined, b: null, c: true })).toBe('{"b":null,"c":true}');
    expect(canonicalizeJson('hello')).toBe('"hello"');
    expect(canonicalizeJson([1, 'a', null])).toBe('[1,"a",null]');
    expect(canonicalizeJson({ a: 1, b: 2 })).toBe(canonicalizeJson({ b: 2, a: 1 }));
  });

  it('normalizes public JWKs and rejects malformed keys', () => {
    const normalized = normalizePublicJwk({ kty: 'OKP', crv: 'Ed25519', x: 'abc' });
    expect(normalized).toEqual({
      kty: 'OKP',
      crv: 'Ed25519',
      x: 'abc',
      ext: true,
      key_ops: ['verify'],
    });
    expect(() => normalizePublicJwk({ kty: 'RSA', n: 'x', e: 'AQAB' })).toThrow(/Invalid Ed25519/);
    expect(() => normalizePublicJwk({ kty: 'OKP', crv: 'X25519', x: 'abc' })).toThrow(
      /Invalid Ed25519/,
    );
  });

  it('decodes base64url signatures with and without padding', () => {
    expect(Array.from(base64UrlToBytes('_-8'))).toEqual([255, 239]);
    expect(Array.from(base64UrlToBytes('AQID'))).toEqual([1, 2, 3]);
  });

  it('verifies a real Web Crypto Ed25519 signature and rejects tampered payloads', async () => {
    const { publicJwk, proof } = await createSignedProof(basePayload);

    const valid = await verifyProofDocument(publicJwk, proof);
    expect(valid.valid).toBe(true);
    expect(valid.algorithm).toBe('Ed25519');
    expect(valid.payload).toMatchObject({ type: 'osdi.contributor_proof', version: 1 });

    const tampered = {
      ...proof,
      stats: { prs_merged: 99, prs_reviewed: 4 },
    };
    const tamperedResult = await verifyProofDocument(publicJwk, tampered);
    expect(tamperedResult.valid).toBe(false);
    expect(tamperedResult.reason).toMatch(/Signature does not match/i);

    const unexpectedField = await verifyProofDocument(publicJwk, { ...proof, injected: true });
    expect(unexpectedField.valid).toBe(false);
  });

  it('enforces subject login binding when expectedLogin is provided', async () => {
    const { publicJwk, proof } = await createSignedProof(basePayload);

    const matched = await verifyProofDocument(publicJwk, proof, 'Alice');
    expect(matched.valid).toBe(true);

    const mismatched = await verifyProofDocument(publicJwk, proof, 'bob');
    expect(mismatched.valid).toBe(false);
    expect(mismatched.code).toBe('subject_login_mismatch');
    expect(mismatched.reason).toMatch(/Contributor login does not match proof subject/i);
  });

  it('rejects proofs with a missing or unexpected type', async () => {
    const missingTypePayload: Record<string, unknown> = { ...basePayload };
    delete missingTypePayload.type;
    const missingType = await createSignedProof(missingTypePayload);
    const missingResult = await verifyProofDocument(missingType.publicJwk, missingType.proof);
    expect(missingResult.valid).toBe(false);
    expect(missingResult.code).toBe('invalid_proof_type');
    expect(missingResult.reason).toMatch(/Unexpected proof type/i);

    const wrongType = await createSignedProof({ ...basePayload, type: 'something_else' });
    const wrongResult = await verifyProofDocument(wrongType.publicJwk, wrongType.proof);
    expect(wrongResult.valid).toBe(false);
    expect(wrongResult.code).toBe('invalid_proof_type');
  });

  it('rejects signatures from a different keypair, malformed signatures, and missing signatures', async () => {
    const { publicJwk, proof } = await createSignedProof(basePayload);
    const other = await createSignedProof(basePayload);

    expect((await verifyProofDocument(publicJwk, other.proof)).valid).toBe(false);
    expect((await verifyProofDocument(other.publicJwk, proof)).valid).toBe(false);
    expect(
      (await verifyProofDocument(publicJwk, { ...proof, signature: 'not-valid-base64!!' })).valid,
    ).toBe(false);
    const missing = await verifyProofDocument(publicJwk, { ...basePayload });
    expect(missing.valid).toBe(false);
    expect(missing.reason).toMatch(/missing a signature/i);
    expect((await verifyProofDocument({ kty: 'RSA', n: 'x', e: 'AQAB' }, proof)).valid).toBe(false);
  });

  it('fetchAndVerifyProof fetches pubkey + proof and verifies end-to-end', async () => {
    const { publicJwk, proof } = await createSignedProof(basePayload);
    const requested: string[] = [];
    const fetchMock = (async (input: RequestInfo | URL) => {
      const url = String(input);
      requested.push(url);
      if (url.endsWith('/c/alice/proof.json')) {
        return new Response(JSON.stringify(proof), { status: 200 });
      }
      if (url.endsWith('/.well-known/osdi-pubkey.json')) {
        return new Response(JSON.stringify(publicJwk), { status: 200 });
      }
      return new Response(JSON.stringify({ error: 'not_found' }), { status: 404 });
    }) as typeof fetch;

    const outcome = await fetchAndVerifyProof('Alice', { fetchImpl: fetchMock });
    expect(outcome.valid).toBe(true);
    expect(outcome.status).toBe('verified');
    expect(outcome.proof).toMatchObject({ type: 'osdi.contributor_proof' });
    expect(outcome.publicKeyJwk).toMatchObject({ kty: 'OKP', crv: 'Ed25519' });
    expect(requested.sort()).toEqual(['/.well-known/osdi-pubkey.json', '/c/alice/proof.json']);

    const tampered = { ...proof, stats: { prs_merged: 999, prs_reviewed: 4 } };
    const tamperedFetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/c/alice/proof.json')) {
        return new Response(JSON.stringify(tampered), { status: 200 });
      }
      return new Response(JSON.stringify(publicJwk), { status: 200 });
    }) as typeof fetch;
    const tamperedOutcome = await fetchAndVerifyProof('alice', { fetchImpl: tamperedFetch });
    expect(tamperedOutcome.valid).toBe(false);
    expect(tamperedOutcome.status).toBe('invalid');
    expect(tamperedOutcome.reason).toMatch(/Signature does not match/i);

    const missingFetch = (async () => new Response('{}', { status: 404 })) as typeof fetch;
    const missingOutcome = await fetchAndVerifyProof('nobody', { fetchImpl: missingFetch });
    expect(missingOutcome.valid).toBe(false);
    expect(missingOutcome.status).toBe('unavailable');
    expect(missingOutcome.reason).toContain('unavailable');
  });

  it('returns network_error (never invalid) when the fetch rejects', async () => {
    const networkFetch = (async () => {
      throw new TypeError('network offline');
    }) as typeof fetch;
    const outcome = await fetchAndVerifyProof('alice', { fetchImpl: networkFetch });
    expect(outcome.valid).toBe(false);
    expect(outcome.status).toBe('network_error');
    expect(outcome.status).not.toBe('invalid');
    expect(outcome.reason).toMatch(/Network error/i);
  });

  it('rejects a proof whose subject does not match the requested login', async () => {
    const { publicJwk, proof } = await createSignedProof(basePayload);
    const fetchMock = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/c/bob/proof.json')) {
        return new Response(JSON.stringify(proof), { status: 200 });
      }
      return new Response(JSON.stringify(publicJwk), { status: 200 });
    }) as typeof fetch;
    const outcome = await fetchAndVerifyProof('bob', { fetchImpl: fetchMock });
    expect(outcome.valid).toBe(false);
    expect(outcome.status).toBe('invalid');
    expect(outcome.code).toBe('subject_login_mismatch');
  });
});
