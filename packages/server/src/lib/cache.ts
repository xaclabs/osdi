import type { Context } from 'hono';

/**
 * Wraps a public GET handler with Cloudflare Edge Cache (when available) and sets
 * the documented `s-maxage` cache-control header for successful 2xx responses only.
 */
export async function edgeCached(
  c: Context,
  maxAgeSeconds: number,
  handler: () => Promise<Response> | Response,
): Promise<any> {
  const request = c.req.raw;
  const cacheStorage =
    typeof caches !== 'undefined' ? (caches as unknown as { default?: Cache }).default : undefined;
  const canCache = Boolean(cacheStorage) && request.method === 'GET';
  if (cacheStorage && canCache) {
    try {
      const hit = await cacheStorage.match(request);
      if (hit) return hit;
    } catch {
      // Cache API failures must never break API availability.
    }
  }

  const response = await handler();
  const isCacheable = response.status >= 200 && response.status < 300;
  const headers = new Headers(response.headers);
  headers.set('Cache-Control', isCacheable ? `public, s-maxage=${maxAgeSeconds}` : 'no-store');
  const output = new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
  if (cacheStorage && canCache && isCacheable) {
    try {
      const putPromise = cacheStorage.put(request, output.clone()).catch(() => {});
      let executionCtx: ExecutionContext | undefined;
      try {
        executionCtx = (c as unknown as { executionCtx?: ExecutionContext }).executionCtx;
      } catch {
        executionCtx = undefined;
      }
      if (executionCtx && typeof executionCtx.waitUntil === 'function') {
        executionCtx.waitUntil(putPromise);
      } else {
        void putPromise.catch(() => {
          // Ignore cache put failures in non-Worker test environments.
        });
      }
    } catch {
      // Ignore cache put failures (e.g. response too large / unsupported scheme).
    }
  }
  return output;
}
