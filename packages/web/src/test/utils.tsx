import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { vi } from 'vitest';
import { AppRoutes } from '../App';
import { OrgProvider } from '../context/OrgContext';
import { LocaleProvider } from '../i18n/LocaleContext';

export const T = Date.parse('2026-07-01T12:00:00.000Z');

export function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

export interface FetchMockOptions {
  handler: (url: URL, init?: RequestInit) => unknown | Response;
  fallback?: unknown | Response;
}

export function installFetchMock({ handler, fallback }: FetchMockOptions) {
  const mock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const url = new URL(raw, 'http://localhost');
    const result = handler(url, init);
    if (result instanceof Response) return result;
    if (result !== undefined) return jsonResponse(result, 200);
    if (fallback instanceof Response) return fallback;
    if (fallback !== undefined) return jsonResponse(fallback, 200);
    return jsonResponse({ error: 'not_found' }, 404);
  });
  vi.stubGlobal('fetch', mock);
  return mock;
}

export function fetchUrls(mock: ReturnType<typeof installFetchMock>): string[] {
  return mock.mock.calls.map(([input]) => {
    const raw =
      typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.href
          : (input as Request).url;
    return raw;
  });
}

function LocationProbe() {
  const location = useLocation();
  return (
    <output data-testid="location-search" hidden>
      {location.search}
    </output>
  );
}

export function renderApp(initialPath = '/') {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false, refetchOnWindowFocus: false, gcTime: 0 },
    },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[initialPath]}>
        <LocaleProvider>
          <OrgProvider>
            <AppRoutes />
          </OrgProvider>
          <LocationProbe />
        </LocaleProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}
