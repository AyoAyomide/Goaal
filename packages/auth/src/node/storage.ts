// What AuthStore uses of Durable Object storage, in one SQLite file: key-value storage and one alarm.
import { closeSync, openSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

interface ListOptions { prefix?: string; start?: string; end?: string; limit?: number }

// First string strictly after all keys that start with `prefix`.
const after = (prefix: string): string => prefix.slice(0, -1) + String.fromCharCode(prefix.charCodeAt(prefix.length - 1) + 1);
const ALARM = 'alarm';
const LONGEST = 2 ** 31 - 1;
const TRY_AGAIN = 60 * 1000;

export class Storage {
  private readonly db: DatabaseSync;
  private timer?: ReturnType<typeof setTimeout>;
  private isWriting = false;
  private inExclusive = false;
  private tail: Promise<void> = Promise.resolve();
  private onAlarm?: () => Promise<void>;

  constructor(path: string) {
    // Only this OS user may read it. SQLite creates -wal/-shm with the same permissions.
    if (path !== ':memory:') closeSync(openSync(path, 'a', 0o600));
    this.db = new DatabaseSync(path);
    // One process at a time so alarms and rate limits never split across processes.
    this.db.exec('PRAGMA locking_mode = EXCLUSIVE');
    this.db.exec('PRAGMA journal_mode = WAL');
    this.db.exec('PRAGMA synchronous = FULL');
    this.db.exec('CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT NOT NULL) WITHOUT ROWID');
    this.db.exec('CREATE TABLE IF NOT EXISTS settings (name TEXT PRIMARY KEY, value TEXT NOT NULL) WITHOUT ROWID');
  }

  // Serializes operations against this SQLite instance, committing on success and rolling back on failure.
  exclusive<T>(work: () => T | Promise<T>): Promise<T> {
    const run = this.tail.then(async () => {
      this.inExclusive = true;
      try {
        const result = await work();
        this.save();
        return result;
      } catch (error) {
        this.rollback();
        throw error;
      } finally {
        this.inExclusive = false;
      }
    });
    this.tail = run.then(() => undefined, () => undefined);
    return run;
  }

  // Batches synchronous writes into one SQLite transaction, rolling back cleanly on any failure.
  private write(sql: string, ...values: string[]): number {
    if (!this.isWriting) {
      this.db.exec('BEGIN IMMEDIATE');
      this.isWriting = true;
      if (!this.inExclusive) queueMicrotask(() => this.save());
    }
    try {
      return Number(this.db.prepare(sql).run(...values).changes);
    } catch (error) {
      this.rollback();
      throw error;
    }
  }

  save(): void {
    if (!this.isWriting) return;
    this.isWriting = false;
    try {
      this.db.exec('COMMIT');
    } catch (error) {
      try { this.db.exec('ROLLBACK'); } catch { /* Already rolled back. */ }
      throw error;
    }
  }

  rollback(): void {
    if (!this.isWriting) return;
    this.isWriting = false;
    try { this.db.exec('ROLLBACK'); } catch { /* Already rolled back. */ }
  }

  readonly kv = {
    get: <T>(key: string): T | undefined => {
      const row = this.db.prepare('SELECT value FROM kv WHERE key = ?').get(key) as { value: string } | undefined;
      return row && (JSON.parse(row.value) as T);
    },
    put: (key: string, value: unknown): void => { this.write('INSERT INTO kv VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value', key, JSON.stringify(value)); },
    delete: (key: string): boolean => this.write('DELETE FROM kv WHERE key = ?', key) > 0,
    list: <T>({ prefix, start = '', end, limit = -1 }: ListOptions = {}): [string, T][] => {
      const from = prefix && prefix > start ? prefix : start;
      const ends = [end, prefix && after(prefix)].filter((one): one is string => Boolean(one)).sort();
      const rows = ends.length
        ? this.db.prepare('SELECT key, value FROM kv WHERE key >= ? AND key < ? ORDER BY key LIMIT ?').all(from, ends[0]!, limit)
        : this.db.prepare('SELECT key, value FROM kv WHERE key >= ? ORDER BY key LIMIT ?').all(from, limit);
      return (rows as unknown as { key: string; value: string }[]).map(({ key, value }) => [key, JSON.parse(value) as T]);
    },
  };

  // --- Alarm ---

  private alarmTime(): number | null {
    const row = this.db.prepare('SELECT value FROM settings WHERE name = ?').get(ALARM) as { value: string } | undefined;
    return row ? Number(row.value) : null;
  }

  async getAlarm(): Promise<number | null> { return this.alarmTime(); }

  async setAlarm(time: number): Promise<void> {
    this.write('INSERT INTO settings VALUES (?, ?) ON CONFLICT (name) DO UPDATE SET value = excluded.value', ALARM, String(time));
    this.wait();
  }

  startAlarms(onAlarm: () => Promise<void>): void {
    this.onAlarm = onAlarm;
    this.wait();
  }

  private wait(): void {
    clearTimeout(this.timer);
    const time = this.alarmTime();
    if (time === null || !this.onAlarm) return;
    this.timer = setTimeout(() => { if (Date.now() < time) this.wait(); else void this.runAlarm(); }, Math.min(Math.max(0, time - Date.now()), LONGEST));
    this.timer.unref();
  }

  async runAlarm(): Promise<boolean> {
    return this.exclusive(async () => {
      if (this.alarmTime() === null || !this.onAlarm) return false;
      clearTimeout(this.timer);
      this.write('DELETE FROM settings WHERE name = ?', ALARM);
      this.save();
      try {
        await this.onAlarm();
        this.save();
      } catch (error) {
        this.rollback();
        console.error(JSON.stringify({ route: 'alarm', error: (error as Error).name }));
        if (this.alarmTime() === null) {
          await this.setAlarm(Date.now() + TRY_AGAIN);
          this.save();
        }
      }
      return true;
    });
  }

  close(): void {
    clearTimeout(this.timer);
    this.save();
    this.db.close();
  }
}
