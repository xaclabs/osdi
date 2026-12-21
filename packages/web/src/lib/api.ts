import type {
  ContextResponse,
  ContributorDetail,
  ContributorsResponse,
  EventsResponse,
  HealthResponse,
  MetaResponse,
  OrgSnapshot,
  ProofDocument,
  PulseResponse,
  ThreadListResponse,
  ThreadQuery,
  TriageResponse,
} from './types';

export type QueryValue = string | number | boolean | null | undefined;

export class ApiError extends Error {
  readonly status: number;
  readonly path: string;
  readonly body: unknown;

  constructor(message: string, status: number, path: string, body?: unknown) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.path = path;
    this.body = body;
  }
}

export function buildQuery(params?: Record<string, QueryValue>): string {
  if (!params) return '';
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null) continue;
    const text = String(value).trim();
    if (text === '') continue;
    search.set(key, text);
  }
  const serialized = search.toString();
  return serialized ? `?${serialized}` : '';
}

function errorMessageFromBody(body: unknown, status: number): string {
  if (body && typeof body === 'object') {
    const record = body as Record<string, unknown>;
    if (typeof record.message === 'string' && record.message.length > 0) return record.message;
    if (typeof record.error === 'string' && record.error.length > 0) return record.error;
  }
  return `Request failed with status ${status}`;
}

export interface ApiFetchOptions {
  query?: Record<string, QueryValue>;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
  method?: 'GET' | 'POST';
  body?: unknown;
  headers?: Record<string, string>;
}

export async function apiFetch<T>(path: string, options: ApiFetchOptions = {}): Promise<T> {
  const { query, signal, fetchImpl = fetch, method = 'GET', body, headers } = options;
  const url = `${path}${buildQuery(query)}`;
  const requestHeaders: Record<string, string> = {
    Accept: 'application/json',
    ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    ...headers,
  };
  let response: Response;
  try {
    response = await fetchImpl(url, {
      method,
      headers: requestHeaders,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal,
    });
  } catch (error) {
    if (error instanceof Error && error.name === 'AbortError') throw error;
    throw new ApiError(
      error instanceof Error ? `Network error: ${error.message}` : 'Network error',
      0,
      path,
    );
  }

  if (!response.ok) {
    let body: unknown;
    try {
      body = await response.json();
    } catch {
      body = undefined;
    }
    throw new ApiError(errorMessageFromBody(body, response.status), response.status, path, body);
  }

  return (await response.json()) as T;
}

export function getMeta(fetchImpl?: typeof fetch): Promise<MetaResponse> {
  return apiFetch<MetaResponse>('/api/v1/meta', { fetchImpl });
}

export function getOrg(org: string, fetchImpl?: typeof fetch): Promise<OrgSnapshot> {
  return apiFetch<OrgSnapshot>(`/api/v1/orgs/${encodeURIComponent(org)}`, { fetchImpl });
}

export function getThreads(
  query: ThreadQuery = {},
  fetchImpl?: typeof fetch,
): Promise<ThreadListResponse> {
  return apiFetch<ThreadListResponse>('/api/v1/threads', {
    query: query as Record<string, QueryValue>,
    fetchImpl,
  });
}

export function getContext(uri: string, fetchImpl?: typeof fetch): Promise<ContextResponse> {
  return apiFetch<ContextResponse>('/api/v1/context', {
    query: { uri },
    fetchImpl,
  });
}

export function getTriage(org?: string | null, fetchImpl?: typeof fetch): Promise<TriageResponse> {
  return apiFetch<TriageResponse>('/api/v1/triage', {
    query: { org: org ?? undefined },
    fetchImpl,
  });
}

export interface EventsQuery {
  org?: string | null;
  type?: string;
  since?: string;
  limit?: number;
  offset?: number;
}

export function getEvents(
  query: EventsQuery = {},
  fetchImpl?: typeof fetch,
): Promise<EventsResponse> {
  return apiFetch<EventsResponse>('/api/v1/events', {
    query: query as Record<string, QueryValue>,
    fetchImpl,
  });
}

export function getPulse(org?: string | null, fetchImpl?: typeof fetch): Promise<PulseResponse> {
  return apiFetch<PulseResponse>('/api/v1/stats/pulse', {
    query: { org: org ?? undefined },
    fetchImpl,
  });
}

export interface ContributorsQuery {
  org?: string | null;
  q?: string;
  include_bots?: boolean;
  limit?: number;
  offset?: number;
}

export function getContributors(
  query: ContributorsQuery = {},
  fetchImpl?: typeof fetch,
): Promise<ContributorsResponse> {
  return apiFetch<ContributorsResponse>('/api/v1/contributors', {
    query: {
      org: query.org ?? undefined,
      q: query.q,
      include_bots: query.include_bots ? 'true' : undefined,
      limit: query.limit,
      offset: query.offset,
    },
    fetchImpl,
  });
}

export function getContributor(
  login: string,
  org?: string | null,
  fetchImpl?: typeof fetch,
): Promise<ContributorDetail> {
  return apiFetch<ContributorDetail>(`/api/v1/contributors/${encodeURIComponent(login)}`, {
    query: { org: org ?? undefined },
    fetchImpl,
  });
}

export function getProof(login: string, fetchImpl?: typeof fetch): Promise<ProofDocument> {
  return apiFetch<ProofDocument>(`/c/${encodeURIComponent(login)}/proof.json`, { fetchImpl });
}

export function getHealth(fetchImpl?: typeof fetch): Promise<HealthResponse> {
  return apiFetch<HealthResponse>('/api/v1/health', { fetchImpl });
}

export function cardUrl(login: string, theme?: 'light' | 'dark'): string {
  const base = `/c/${encodeURIComponent(login)}/card.svg`;
  return theme === 'dark' ? `${base}?theme=dark` : base;
}

export function proofUrl(login: string): string {
  return `/c/${encodeURIComponent(login)}/proof.json`;
}
