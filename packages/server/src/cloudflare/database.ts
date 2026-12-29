// Opens Cloudflare's SQLite: the database inside one Durable Object. On Node.js, models/sqlite/database.ts
// does the same with a file.
import type { SqlDatabase, SqlInput, SqlValue } from '../models/sqlite/database.ts';

// Buffers can share memory with others, so only their own bytes are passed on.
const toInput = (value: SqlInput): SqlValue | ArrayBuffer => value instanceof Uint8Array ? new Uint8Array(value).buffer : value;
const toValue = (value: unknown): unknown => value instanceof ArrayBuffer ? new Uint8Array(value) : value;

export function openDatabase(storage: DurableObjectStorage): SqlDatabase {
  const { sql } = storage;
  return {
    exec: text => { sql.exec(text); },
    run: (text, ...values) => { sql.exec(text, ...values.map(toInput)); },
    all: <T>(text: string, ...values: SqlValue[]) =>
      sql.exec(text, ...values).toArray().map(row => Object.fromEntries(Object.entries(row).map(([key, value]) => [key, toValue(value)])) as T),
    // Cloudflare does not allow BEGIN and COMMIT. Nothing else runs in between, also when only reading.
    transaction: (kind, action) => storage.transactionSync(action),
    close: () => {},
  };
}
