import { readdirSync, readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

const MIGRATIONS_DIR = fileURLToPath(new URL('../../migrations', import.meta.url));
let migrationSqlCache: string | null = null;

function migrationSql(): string {
  if (migrationSqlCache === null) {
    const files = readdirSync(MIGRATIONS_DIR)
      .filter((name) => name.endsWith('.sql'))
      .sort();
    migrationSqlCache = files
      .map((name) =>
        readFileSync(fileURLToPath(new URL(`../../migrations/${name}`, import.meta.url)), 'utf8'),
      )
      .join('\n');
  }
  return migrationSqlCache;
}

function coerceValue(value: unknown): unknown {
  if (value === undefined) {
    throw new Error("D1_TYPE_ERROR: Type 'undefined' not supported for value 'undefined'");
  }
  if (typeof value === 'boolean') return value ? 1 : 0;
  return value;
}

/**
 * A tiny faithful D1Database subset backed by node:sqlite so tests execute real SQLite
 * (foreign keys, FTS5 trigram, JSON1, triggers, transactions) instead of mocks.
 */
export class TestStatement {
  readonly sql: string;
  readonly params: unknown[];

  constructor(
    private readonly owner: TestD1Database,
    sql: string,
    params: unknown[] = [],
  ) {
    this.sql = sql;
    this.params = params;
  }

  bind(...values: unknown[]): TestStatement {
    return new TestStatement(this.owner, this.sql, values.map(coerceValue));
  }

  async first<T = unknown>(columnName?: string): Promise<T | null> {
    const row = this.owner.raw.prepare(this.sql).get(...(this.params as any[])) as
      | Record<string, unknown>
      | undefined;
    if (!row) return null;
    if (columnName) return (row[columnName] ?? null) as T | null;
    return row as T;
  }

  async all<T = unknown>() {
    const results = this.owner.raw.prepare(this.sql).all(...(this.params as any[])) as T[];
    return { results, success: true, meta: { changes: 0, duration: 0 } };
  }

  async run() {
    return this.execute();
  }

  async raw<T = unknown>(options?: { columnNames?: boolean }) {
    void options;
    const rows = this.owner.raw.prepare(this.sql).all(...(this.params as any[])) as unknown[];
    return { results: rows as T[], success: true };
  }

  execute() {
    const statement = this.owner.raw.prepare(this.sql);
    const result = statement.run(...(this.params as any[]));
    return {
      success: true,
      results: [],
      meta: {
        changes: Number(result.changes ?? 0),
        last_row_id: Number(result.lastInsertRowid ?? 0),
        duration: 0,
      },
    };
  }
}

export class TestD1Database {
  readonly raw: DatabaseSync;

  constructor(options: { migrate?: boolean } = {}) {
    this.raw = new DatabaseSync(':memory:');
    this.raw.exec('PRAGMA foreign_keys = ON;');
    if (options.migrate !== false) {
      this.raw.exec(migrationSql());
    }
  }

  prepare(sql: string): TestStatement {
    return new TestStatement(this, sql);
  }

  async batch(statements: D1PreparedStatement[]) {
    const results = [];
    this.raw.exec('BEGIN');
    try {
      for (const statement of statements as unknown as TestStatement[]) {
        if (/^\s*(SELECT|WITH|PRAGMA)\b/i.test(statement.sql)) {
          const rows = this.raw.prepare(statement.sql).all(...(statement.params as any[]));
          results.push({
            success: true,
            results: rows,
            meta: { changes: 0, duration: 0 },
          });
        } else {
          results.push(statement.execute());
        }
      }
      this.raw.exec('COMMIT');
    } catch (error) {
      this.raw.exec('ROLLBACK');
      throw error;
    }
    return results;
  }

  async exec(sql: string) {
    this.raw.exec(sql);
    return { count: 1, duration: 0 };
  }

  async dump() {
    return '';
  }

  close() {
    this.raw.close();
  }

  asD1(): D1Database {
    return this as unknown as D1Database;
  }
}

export function createTestDb(options: { migrate?: boolean } = {}): {
  d1: D1Database;
  rawDb: DatabaseSync;
  close: () => void;
} {
  const harness = new TestD1Database(options);
  return {
    d1: harness.asD1(),
    rawDb: harness.raw,
    close: () => harness.close(),
  };
}
