// The SQLite database of one user, inside their Durable Object, in the form the goal tables use.
import type { SqlDatabase, SqlInput, SqlValue } from '../models/sqlite/database.ts';
import { GOAL_SCHEMA } from '../models/sqlite/goal-tables.ts';
import { VERSION_SCHEMA } from '../models/sqlite/version-tables.ts';

const SCHEMA_VERSION = 1;

// Buffers can share memory with others, so only their own bytes are passed on.
const toInput = (value: SqlInput): SqlValue | ArrayBuffer => value instanceof Uint8Array ? new Uint8Array(value).buffer : value;
const toValue = (value: unknown): unknown => value instanceof ArrayBuffer ? new Uint8Array(value) : value;

export function openHostedDatabase(storage: DurableObjectStorage): SqlDatabase {
  const { sql } = storage;
  const database: SqlDatabase = {
    exec: text => { sql.exec(text); },
    run: (text, ...values) => { sql.exec(text, ...values.map(toInput)); },
    all: <T>(text: string, ...values: SqlValue[]) =>
      sql.exec(text, ...values).toArray().map(row => Object.fromEntries(Object.entries(row).map(([key, value]) => [key, toValue(value)])) as T),
    // Cloudflare does not allow BEGIN and COMMIT. Nothing else runs in between, also when only reading.
    transaction: (kind, action) => storage.transactionSync(action),
    close: () => {},
  };
  // PRAGMA user_version, which the local database uses, is not allowed here.
  database.transaction('write', () => {
    database.exec('CREATE TABLE IF NOT EXISTS schema_version (version INTEGER NOT NULL) STRICT');
    const [saved] = database.all<{ version: number }>('SELECT version FROM schema_version');
    if (saved && saved.version > SCHEMA_VERSION) throw new Error('These goals were saved by a newer Goaal.');
    if (saved) return;
    database.exec(GOAL_SCHEMA + VERSION_SCHEMA);
    database.run('INSERT INTO schema_version (version) VALUES (?)', SCHEMA_VERSION);
  });
  return database;
}
