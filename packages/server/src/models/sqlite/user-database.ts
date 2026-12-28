// The tables in the database of one user, on a server with sign-in.
import type { SqlDatabase } from './database.ts';
import { GOAL_SCHEMA } from './goal-tables.ts';
import { VERSION_SCHEMA } from './version-tables.ts';

const SCHEMA_VERSION = 1;

// Makes the tables in a new database. Cloudflare does not allow PRAGMA user_version, which goaal.db on a
// computer uses, so the version is in a table.
export function prepareUserDatabase(database: SqlDatabase): void {
  database.transaction('write', () => {
    database.exec('CREATE TABLE IF NOT EXISTS schema_version (version INTEGER NOT NULL) STRICT');
    const [saved] = database.all<{ version: number }>('SELECT version FROM schema_version');
    if (saved && saved.version > SCHEMA_VERSION) throw new Error('These goals were saved by a newer Goaal.');
    if (saved) return;
    database.exec(GOAL_SCHEMA + VERSION_SCHEMA);
    database.run('INSERT INTO schema_version (version) VALUES (?)', SCHEMA_VERSION);
  });
}
