// Makes the tables of a control or shard database. Cloudflare does not allow PRAGMA user_version, which
// a file on a computer could use, so the version is in a table.
import type { SqlDatabase } from './database.ts';

export function prepareSchema(database: SqlDatabase, version: number, schema: string): void {
  database.transaction('write', () => {
    database.exec('CREATE TABLE IF NOT EXISTS schema_version (version INTEGER NOT NULL) STRICT');
    const [saved] = database.all<{ version: number }>('SELECT version FROM schema_version');
    if (saved && saved.version > version) throw new Error('These goals were saved by a newer Goaal. Update Goaal to open them.');
    if (saved) return;
    database.exec(schema);
    database.run('INSERT INTO schema_version (version) VALUES (?)', version);
  });
}
