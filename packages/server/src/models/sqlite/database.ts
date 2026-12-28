// One small way to use SQLite, on Node (npm package) and on Bun (standalone binary).
// Each has SQLite built in, under a different name and with slightly different calls.
import { createRequire } from 'node:module';
import { closeSync, openSync } from 'node:fs';

export type SqlValue = string | number | null;
// Bytes can be saved too. A query that reads them says so in its type.
export type SqlInput = SqlValue | Uint8Array;
export type SqlRow = Record<string, SqlValue>;

export interface SqlDatabase {
  exec(sql: string): void;
  run(sql: string, ...values: SqlInput[]): void;
  all<T = SqlRow>(sql: string, ...values: SqlValue[]): T[];
  // Runs all of `action` or none of it. It must not wait for anything. 'write' takes the write
  // lock at once, so what it reads can't change before it writes.
  transaction<T>(kind: 'read' | 'write', action: () => T): T;
  close(): void;
}

interface Statement { run(...values: SqlInput[]): unknown; all(...values: SqlInput[]): unknown[]; finalize?(): void }
interface Driver { exec(sql: string): unknown; prepare(sql: string): Statement; close(): void }
type DriverClass = new (path: string) => Driver;

// How long to wait for another Goaal process that is writing.
const BUSY_MS = 10_000;

// The names are not written as imports, because each one is missing on the other runtime.
function loadDriver(): DriverClass {
  const load = createRequire(import.meta.url);
  if (process.versions.bun) return load('bun:' + 'sqlite').Database;
  // Node 22 and 24 print a warning that SQLite is new. It would appear on every CLI command.
  const emitWarning = process.emitWarning;
  process.emitWarning = ((warning: string | Error, ...rest: unknown[]) => {
    if (!String(warning).includes('SQLite')) Reflect.apply(emitWarning, process, [warning, ...rest]);
  }) as typeof process.emitWarning;
  try { return load('node:' + 'sqlite').DatabaseSync; }
  catch (error) { throw new Error(`Goaal needs Node 22.13 or newer. This is Node ${process.versions.node}.`, { cause: error }); }
  finally { process.emitWarning = emitWarning; }
}

let driver: DriverClass | undefined;

// SQLite does not wait by itself when several processes open a new file at the same moment
// and each turns on WAL.
function retryWhileBusy(action: () => void): void {
  for (const end = Date.now() + BUSY_MS; ;) {
    try { return action(); }
    catch (error) {
      if (Date.now() > end || !/locked|busy/i.test((error as Error).message)) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
    }
  }
}

// Bun reads a byte order mark at the start of a text value as an instruction: it drops U+FEFF, and
// swaps the bytes of all that follows U+FFFE. As bytes, the text is saved exactly as it is.
// No statement here has a question mark that is not a value.
const isMarked = (value: SqlInput): value is string => typeof value === 'string' && /^[\uFEFF\uFFFE]/.test(value);
function keepMarks(sql: string, values: SqlInput[]): [string, SqlInput[]] {
  if (!values.some(isMarked)) return [sql, values];
  let index = 0;
  return [
    sql.replace(/\?/g, () => isMarked(values[index++]) ? 'CAST(? AS TEXT)' : '?'),
    values.map(value => isMarked(value) ? new TextEncoder().encode(value) : value),
  ];
}

export function openDatabase(path: string): SqlDatabase {
  driver ??= loadDriver();
  // Only this user may read it. SQLite gives its two helper files the same rights.
  closeSync(openSync(path, 'a', 0o600));
  const database = new driver(path);
  const statements = new Map<string, Statement>();
  const prepare = (sql: string): Statement => {
    let statement = statements.get(sql);
    if (!statement) statements.set(sql, statement = database.prepare(sql));
    return statement;
  };
  try {
    database.exec(`PRAGMA busy_timeout = ${BUSY_MS}`);
    // Readers and a writer don't block each other, and a confirmed save survives a power cut.
    retryWhileBusy(() => database.exec('PRAGMA journal_mode = WAL'));
    database.exec('PRAGMA synchronous = FULL');
    database.exec('PRAGMA foreign_keys = ON');
  } catch (error) {
    database.close();
    throw error;
  }
  return {
    exec: sql => { database.exec(sql); },
    run(sql, ...values) {
      const [text, inputs] = keepMarks(sql, values);
      prepare(text).run(...inputs);
    },
    all<T>(sql: string, ...values: SqlValue[]) {
      const [text, inputs] = keepMarks(sql, values);
      return prepare(text).all(...inputs) as T[];
    },
    transaction(kind, action) {
      database.exec(kind === 'write' ? 'BEGIN IMMEDIATE' : 'BEGIN');
      try {
        const result = action();
        database.exec('COMMIT');
        return result;
      } catch (error) {
        // SQLite may have undone it already, such as when the disk is full.
        try { database.exec('ROLLBACK'); } catch { /* nothing left to undo */ }
        throw error;
      }
    },
    close() {
      // Bun keeps the file open, and the last saves in its helper file, while a statement is left.
      for (const statement of statements.values()) statement.finalize?.();
      statements.clear();
      database.close();
    },
  };
}
