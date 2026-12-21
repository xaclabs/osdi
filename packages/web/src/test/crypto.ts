import { canonicalizeJson } from '@osdi/shared';

export async function createSignedProof(
  payload: Record<string, unknown>,
): Promise<{ proof: Record<string, unknown>; publicJwk: JsonWebKey; privateJwk: JsonWebKey }> {
  const keyPair = (await crypto.subtle.generateKey({ name: 'Ed25519' }, true, [
    'sign',
    'verify',
  ])) as CryptoKeyPair;
  const publicJwk = await crypto.subtle.exportKey('jwk', keyPair.publicKey);
  const privateJwk = await crypto.subtle.exportKey('jwk', keyPair.privateKey);
  const canonical = canonicalizeJson(payload);
  const signature = await crypto.subtle.sign(
    'Ed25519',
    keyPair.privateKey,
    new TextEncoder().encode(canonical),
  );
  const signatureBase64Url = Buffer.from(new Uint8Array(signature)).toString('base64url');
  return {
    proof: { ...payload, signature: signatureBase64Url },
    publicJwk,
    privateJwk,
  };
}
