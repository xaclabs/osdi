import { afterEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app';
import { runScheduled } from '../src/cron/scheduler';
import { createEventSink, NoopEventSink, type OSDIEvent } from '../src/lib/events';
import { createTestDb } from './helpers/d1';
import { createTestEnv } from './helpers/env';

const cleanups: Array<() => void> = [];
afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()!();
});

const sampleEvents = (): OSDIEvent[] => [
  {
    id: 'evt-issues',
    source: 'github',
    githubOrg: 'Acme-Core',
    eventType: 'issues.opened',
    repoFullName: 'Acme-Core/Engine',
    actor: 'Alice',
    summary: 'Issue opened',
    occurredAt: 1000,
  },
  {
    id: 'evt-team',
    source: 'github',
    githubOrg: 'Acme-Core',
    eventType: 'team.edited',
    actor: 'alice',
    summary: 'Team edited',
    occurredAt: 2000,
  },
  {
    id: 'evt-config',
    source: 'osdi',
    githubOrg: 'Acme-Core',
    eventType: 'config.synced',
    actor: 'github-webhook',
    summary: 'Config pushed',
    payload: { commit_sha: 'abc' },
    occurredAt: 3000,
  },
];

describe('EventSink modes', () => {
  it('NoopEventSink writes nothing', async () => {
    const { d1, close } = createTestDb();
    cleanups.push(close);
    const sink = createEventSink(d1, 'off');
    expect(sink).toBeInstanceOf(NoopEventSink);
    await sink.emit(sampleEvents());
    expect((await d1.prepare('SELECT COUNT(*) AS c FROM events').first<{ c: number }>())?.c).toBe(
      0,
    );
  });

  it('governance mode records only governance/config events and is idempotent by id', async () => {
    const { d1, close } = createTestDb();
    cleanups.push(close);
    const sink = createEventSink(d1, 'governance');
    await sink.emit(sampleEvents());
    await sink.emit(sampleEvents());
    const rows = await d1
      .prepare(
        'SELECT id, github_org, event_type, actor, summary, payload_json FROM events ORDER BY id',
      )
      .all<Record<string, any>>();
    expect(rows.results.map((row) => row.id)).toEqual(['evt-config', 'evt-team']);
    expect(rows.results.map((row) => row.event_type)).toEqual(['config.synced', 'team.edited']);
    expect(rows.results[0].github_org).toBe('acme-core');
    expect(JSON.parse(rows.results[0].payload_json)).toEqual({ commit_sha: 'abc' });
  });

  it('all mode records collaboration + governance events', async () => {
    const { d1, close } = createTestDb();
    cleanups.push(close);
    const sink = createEventSink(d1, 'all');
    await sink.emit(sampleEvents());
    const rows = await d1.prepare('SELECT id FROM events ORDER BY id').all<{ id: string }>();
    expect(rows.results.map((row) => row.id)).toEqual(['evt-config', 'evt-issues', 'evt-team']);
  });

  it('exposes events through GET /api/v1/events honoring events.mode = off', async () => {
    const { d1, close } = createTestDb();
    cleanups.push(close);
    const app = createApp();
    const offEnv = createTestEnv(d1, {
      config: { events: { mode: 'off', retention_days: 90 } },
    });
    const offRes = await app.request('/api/v1/events', { method: 'GET' }, offEnv);
    expect(offRes.status).toBe(200);
    expect(await offRes.json()).toEqual({ enabled: false, events: [] });

    const govEnv = createTestEnv(d1, {
      config: { events: { mode: 'governance', retention_days: 90 } },
    });
    const sink = createEventSink(d1, 'governance');
    await sink.emit(sampleEvents());
    const res = await app.request(
      '/api/v1/events?org=acme-core&type=team',
      { method: 'GET' },
      govEnv,
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      enabled: boolean;
      mode: string;
      events: Array<{ id: string }>;
    };
    expect(body.enabled).toBe(true);
    expect(body.mode).toBe('governance');
    expect(body.events.map((event) => event.id)).toEqual(['evt-team']);
  });

  it('prunes expired events daily via P3 only when events.mode === all', async () => {
    const { d1, close } = createTestDb();
    cleanups.push(close);
    const now = Date.parse('2026-08-01T00:00:00.000Z');
    const old = now - 100 * 86_400_000;
    const recent = now - 5 * 86_400_000;
    await d1
      .prepare(
        `INSERT INTO events (id, source, github_org, event_type, summary, occurred_at)
         VALUES ('old-event', 'github', 'acme-core', 'issues.opened', 'old', ?),
                ('new-event', 'github', 'acme-core', 'issues.opened', 'new', ?)`,
      )
      .bind(old, recent)
      .run();
    const allEnv = createTestEnv(d1, { config: { events: { mode: 'all', retention_days: 90 } } });
    const summary = await runScheduled(allEnv, {
      now,
      fetchImpl: (async (input: RequestInfo | URL) => {
        const url = String(input);
        if (
          url.startsWith('https://api.github.com/repos/') &&
          url.endsWith('/.osdi/commits/main')
        ) {
          return new Response(null, { status: 304 });
        }
        throw new Error('no network expected');
      }) as unknown as typeof fetch,
    });
    expect(summary.errors).toEqual({});
    const remaining = await d1.prepare('SELECT id FROM events ORDER BY id').all<{ id: string }>();
    expect(remaining.results.map((row) => row.id)).toEqual(['new-event']);
  });
});
