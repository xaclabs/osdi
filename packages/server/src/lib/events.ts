import type { EventMode } from '../config';

export interface OSDIEvent {
  id?: string;
  source: 'github' | 'discord' | 'osdi' | string;
  githubOrg: string;
  eventType: string;
  repoFullName?: string | null;
  actor?: string | null;
  targetUri?: string | null;
  summary: string;
  payload?: unknown;
  occurredAt?: number;
}

export interface EventSink {
  readonly mode: EventMode;
  emit(events: OSDIEvent[] | OSDIEvent): Promise<void>;
}

const GOVERNANCE_PREFIXES = new Set([
  'team',
  'membership',
  'organization',
  'repository',
  'label',
  'config',
]);

export function isGovernanceEventType(eventType: string): boolean {
  const prefix = eventType.split('.')[0]?.toLowerCase() ?? '';
  return GOVERNANCE_PREFIXES.has(prefix);
}

export class NoopEventSink implements EventSink {
  readonly mode: EventMode = 'off';
  async emit(): Promise<void> {
    // Intentionally a no-op: events.mode = "off" keeps the events table completely untouched.
  }
}

export class D1EventSink implements EventSink {
  constructor(
    private readonly db: D1Database,
    readonly mode: Exclude<EventMode, 'off'>,
  ) {}

  private accepts(event: OSDIEvent): boolean {
    if (this.mode === 'all') return true;
    return isGovernanceEventType(event.eventType);
  }

  async emit(input: OSDIEvent[] | OSDIEvent): Promise<void> {
    const events = Array.isArray(input) ? input : [input];
    const accepted = events.filter((event) => this.accepts(event));
    if (accepted.length === 0) return;

    const statements = accepted.map((event) => {
      const id = event.id ?? crypto.randomUUID();
      const payloadJson =
        event.payload === undefined || event.payload === null
          ? null
          : typeof event.payload === 'string'
            ? event.payload
            : JSON.stringify(event.payload);
      return this.db
        .prepare(
          `INSERT OR IGNORE INTO events
           (id, source, github_org, event_type, repo_full_name, actor, target_uri, summary, payload_json, occurred_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(
          id,
          event.source,
          event.githubOrg.toLowerCase(),
          event.eventType,
          event.repoFullName?.toLowerCase() ?? null,
          event.actor?.toLowerCase() ?? null,
          event.targetUri ?? null,
          event.summary,
          payloadJson,
          event.occurredAt ?? Date.now(),
        );
    });

    await this.db.batch(statements);
  }
}

export function createEventSink(db: D1Database, mode: EventMode): EventSink {
  if (mode === 'off') return new NoopEventSink();
  return new D1EventSink(db, mode);
}
