import { describe, expect, it } from 'vitest';
import { defaultFetch, SubrequestBudget } from '../src/cron/budget';

function strictGlobalFetch(
  this: unknown,
  _input: RequestInfo | URL,
  _init?: RequestInit,
): Promise<Response> {
  if (this !== undefined && this !== globalThis) {
    throw new TypeError("Illegal invocation: function called with incorrect 'this' reference");
  }
  return Promise.resolve(new Response(JSON.stringify({ ok: true }), { status: 200 }));
}

describe('SubrequestBudget', () => {
  it('never binds globalThis.fetch or a strict worker fetch to the budget instance', async () => {
    const budget = new SubrequestBudget(5, strictGlobalFetch as typeof fetch);
    const response = await budget.fetch('https://example.com');
    expect(response.status).toBe(200);
    expect(budget.used).toBe(1);

    const defaultBudget = new SubrequestBudget(5);
    expect(defaultBudget.remaining()).toBe(5);
  });

  it('defaultFetch calls globalThis.fetch without a custom this binding', async () => {
    const original = globalThis.fetch;
    let observedThis: unknown = Symbol('unset');
    globalThis.fetch = function (this: unknown, _input: RequestInfo | URL, _init?: RequestInit) {
      observedThis = this;
      return Promise.resolve(new Response(JSON.stringify({ ok: true }), { status: 200 }));
    } as typeof fetch;
    try {
      const budget = new SubrequestBudget(5, defaultFetch);
      const response = await budget.fetch('https://example.com');
      expect(response.status).toBe(200);
      expect(observedThis).toBe(globalThis);

      const responseViaGlobal = await new SubrequestBudget(5, globalThis.fetch).fetch(
        'https://example.com',
      );
      expect(responseViaGlobal.status).toBe(200);
      expect(observedThis).toBe(globalThis);
    } finally {
      globalThis.fetch = original;
    }
  });

  it('enforces the subrequest budget limit', async () => {
    const budget = new SubrequestBudget(1, strictGlobalFetch as typeof fetch);
    await budget.fetch('https://example.com/1');
    await expect(budget.fetch('https://example.com/2')).rejects.toThrow(
      'Cron subrequest budget exhausted (1)',
    );
  });
});
