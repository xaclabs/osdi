import { describe, expect, it, vi } from 'vitest';
import {
  ApiError,
  apiFetch,
  buildQuery,
  cardUrl,
  getContributor,
  getEvents,
  getProof,
  getThreads,
  getTriage,
  proofUrl,
} from './api';

describe('API client', () => {
  it('buildQuery omits empty, null, and undefined values and encodes params', () => {
    expect(buildQuery()).toBe('');
    expect(buildQuery({})).toBe('');
    expect(
      buildQuery({
        q: 'queue crash',
        org: 'acme-core',
        empty: '',
        spaced: '   ',
        nothing: null,
        missing: undefined,
        limit: 20,
        bots: true,
      }),
    ).toBe('?q=queue+crash&org=acme-core&limit=20&bots=true');
  });

  it('apiFetch requests JSON with query params and returns parsed data', async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(JSON.stringify({ ok: true, total: 3 }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
    );
    const data = await apiFetch<{ ok: boolean; total: number }>('/api/v1/example', {
      query: { a: 'x y', b: 2, skip: undefined },
      fetchImpl: fetchMock as unknown as typeof fetch,
    });
    expect(data).toEqual({ ok: true, total: 3 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/v1/example?a=x+y&b=2',
      expect.objectContaining({
        method: 'GET',
        headers: { Accept: 'application/json' },
      }),
    );
  });

  it('throws ApiError with status, path, and response body on HTTP errors', async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(JSON.stringify({ error: 'thread_not_found' }), {
          status: 404,
          headers: { 'content-type': 'application/json' },
        }),
    );

    await expect(
      getThreads({ org: 'acme-core' }, fetchMock as unknown as typeof fetch),
    ).rejects.toMatchObject({
      name: 'ApiError',
      status: 404,
      message: 'thread_not_found',
      path: '/api/v1/threads',
    });
    await expect(
      apiFetch('/api/v1/meta', { fetchImpl: fetchMock as unknown as typeof fetch }),
    ).rejects.toBeInstanceOf(ApiError);
  });

  it('wraps network failures as ApiError with status 0', async () => {
    const fetchMock = vi.fn(async () => {
      throw new TypeError('network offline');
    });
    await expect(
      apiFetch('/api/v1/meta', { fetchImpl: fetchMock as unknown as typeof fetch }),
    ).rejects.toMatchObject({
      name: 'ApiError',
      status: 0,
      path: '/api/v1/meta',
    });
  });

  it('builds exact endpoint URLs for threads, triage, events, contributors, and proofs', async () => {
    const calls: string[] = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      calls.push(String(input));
      return new Response(JSON.stringify({}), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    });
    const fetchImpl = fetchMock as unknown as typeof fetch;

    await getThreads(
      {
        q: 'queue crash',
        org: 'acme-core',
        kind: 'issue',
        state: 'open',
        label: 'bug',
        author: 'alice',
        limit: 20,
        offset: 0,
      },
      fetchImpl,
    );
    await getTriage('acme-core', fetchImpl);
    await getEvents({ org: 'acme-core', limit: 10 }, fetchImpl);
    await getContributor('Alice', null, fetchImpl);
    await getProof('Alice', fetchImpl);

    expect(calls).toEqual([
      '/api/v1/threads?q=queue+crash&org=acme-core&kind=issue&state=open&label=bug&author=alice&limit=20&offset=0',
      '/api/v1/triage?org=acme-core',
      '/api/v1/events?org=acme-core&limit=10',
      '/api/v1/contributors/Alice',
      '/c/Alice/proof.json',
    ]);
    expect(cardUrl('alice')).toBe('/c/alice/card.svg');
    expect(proofUrl('alice')).toBe('/c/alice/proof.json');
  });
});
