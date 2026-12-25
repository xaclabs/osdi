export class BudgetExhaustedError extends Error {
  constructor(readonly limit: number) {
    super(`Cron subrequest budget exhausted (${limit})`);
    this.name = 'BudgetExhaustedError';
  }
}

export function defaultFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  return globalThis.fetch(input, init);
}

/** Strict outbound subrequest budget shared by all tasks in a single Cron invocation. */
export class SubrequestBudget {
  private usedCount = 0;
  private readonly fetchImpl: typeof fetch;

  constructor(
    readonly limit: number = 35,
    fetchImpl: typeof fetch = defaultFetch,
  ) {
    this.fetchImpl = (input, init) =>
      fetchImpl === globalThis.fetch ? globalThis.fetch(input, init) : fetchImpl(input, init);
  }

  get used(): number {
    return this.usedCount;
  }

  remaining(): number {
    return Math.max(0, this.limit - this.usedCount);
  }

  canSpend(count = 1): boolean {
    return this.usedCount + count <= this.limit;
  }

  async fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
    if (!this.canSpend(1)) throw new BudgetExhaustedError(this.limit);
    this.usedCount++;
    return this.fetchImpl(input, init);
  }
}

export function d1Changes(result: unknown): number {
  if (!result || typeof result !== 'object') return 0;
  const r = result as { meta?: { changes?: number }; changes?: number };
  if (typeof r.meta?.changes === 'number') return r.meta.changes;
  if (typeof r.changes === 'number') return r.changes;
  return 0;
}
