// The control and shard databases on Node.js: control.db, shard_0.db and so on, in the data folder, and the
// folder with files.
import { mkdirSync, readdirSync, rmSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { Users } from '../access/signed-in.ts';
import type { Settings } from '../config.ts';
import { createGateway } from '../models/gateway.ts';
import type { Gateway } from '../models/gateway.ts';
import { CLOSED } from '../models/news.ts';
import { createShard } from '../models/shard.ts';
import type { LocalShard, SocketShard } from '../models/shard.ts';
import { createControlTables, createUserKeyResolver, hasWorkspace, usesShard } from '../models/sqlite/control-tables.ts';
import type { ControlTables, Who } from '../models/sqlite/control-tables.ts';
import { openDatabase } from '../models/sqlite/database.ts';
import type { SqlDatabase } from '../models/sqlite/database.ts';
import type { FileContents } from '../models/workspace-files.ts';
import { backupDatabase, backupGoals, oldestBackup } from './backups.ts';
import { createFileFolder } from './file-folder.ts';
import { createTabs } from './tabs.ts';

const DAY = 24 * 60 * 60 * 1000;
// The same as USER_LIMITER and APP_LIMITER in wrangler.jsonc.
export const REQUESTS_A_MINUTE = 300;
export const APP_ADDRESS_REQUESTS_A_MINUTE = 6000;
const MAX_LIMITER_KEYS = 50_000;

function createMinuteLimiter(maxKeys = MAX_LIMITER_KEYS) {
  let minute = 0;
  let counts = new Map<string, number>();
  return (key: string, limit: number): boolean => {
    const now = Math.floor(Date.now() / 60_000);
    if (now !== minute) [minute, counts] = [now, new Map()];
    const prev = counts.get(key);
    if (prev !== undefined) {
      counts.delete(key);
      counts.set(key, prev + 1);
      return prev + 1 <= limit;
    }
    if (counts.size >= maxKeys) {
      const oldest = counts.keys().next().value;
      if (oldest !== undefined) counts.delete(oldest);
    }
    counts.set(key, 1);
    return 1 <= limit;
  };
}

export const missingDatabase = (path: string): Error => new Error(`Missing database: ${path}. Restore it from the backups folder first.`);

// Which file is there now. Another one with the same name has another identity.
const identityOf = (path: string): string | null => {
  const info = statSync(path, { bigint: true, throwIfNoEntry: false });
  return info ? `${info.dev}:${info.ino}:${info.birthtimeNs}` : null;
};

// `log`: the identity of the -wal file, which has the newest changes until SQLite puts them in the database.
interface Open<T> { database: SqlDatabase; identity: string | null; log: string | null; tables: T }

export interface OpenDatabases {
  gateway: Gateway;
  control(): ControlTables;
  shard(shardId: string): LocalShard;
  // Whether the control database names this workspace.
  isKnown(workspaceId: string): boolean;
  // The database of a shard itself.
  database(shardId: string): SqlDatabase;
  contents: FileContents;
  // Now, and then once a day: finishes moves that stopped, and removes what was kept long enough, guests too.
  tidyDaily(): void;
  close(): void;
}

// For everyone who signs in (below), for the person who uses Goaal without it (own-goals.ts), and for
// scripts/move-workspace.ts.
export function openDatabases(directory: string, settings: Settings): OpenDatabases {
  const folder = resolve(directory);
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  if (settings.files === 'r2') throw new Error('GOAAL_FILES=r2 works on Cloudflare only. Set it to a folder.');
  const contents = createFileFolder(resolve(folder, settings.files ?? 'files'));

  let closed = false;
  let daily: NodeJS.Timeout | undefined;
  const opened = new Map<string, Open<unknown>>();
  // Kept open, and opened again when someone put a backup in its place. A database that was used and is gone
  // must not become an empty one.
  function open<T>(name: string, isUsed: () => boolean, tablesOf: (database: SqlDatabase) => T): Open<T> {
    if (closed) throw new Error('Goaal is stopping.');
    const path = join(folder, `${name}.db`);
    const identity = identityOf(path);
    const found = opened.get(name) as Open<T> | undefined;
    if (identity && found?.identity === identity) return found;
    // Empty: someone is copying a backup to it right now. SQLite would make a new database of it.
    if ((!identity || !statSync(path).size) && (found || isUsed())) throw missingDatabase(path);
    if (found) {
      found.database.close();
      opened.delete(name);
      // SQLite leaves the log of the file that was replaced, and would put its changes in the new one.
      if (found.log && identityOf(`${path}-wal`) === found.log) for (const end of ['-wal', '-shm']) rmSync(path + end, { force: true });
    }
    const database = openDatabase(path);
    try {
      const tables = tablesOf(database);
      const next = { database, identity: identityOf(path), log: identityOf(`${path}-wal`), tables };
      opened.set(name, next);
      return next;
    } catch (error) {
      database.close();
      throw error;
    }
  }

  // Kept when a database is opened again, and asked for its shard each time.
  // While a database is missing, such as when a backup is put back, a page that leaves must not stop the server.
  const tabs = createTabs({
    heard(tab, text) {
      if (closed) return;
      try { openShard(tab.info.shardId).tables.heard(tab, text); } catch { tab.close(CLOSED.ended, 'connect again'); }
    },
    closed(info) {
      if (closed) return;
      try { openShard(info.shardId).tables.closed(info); } catch { /* The next request says why. */ }
    },
  });
  const control = (): Open<ControlTables> => open('control', () => readdirSync(folder).some(name => /^shard_\d+\.db$/.test(name)), database => createControlTables(database, settings));
  const openShard = (shardId: string): Open<LocalShard & SocketShard> => open(shardId, () => usesShard(control().database, shardId), database => {
    const shard = createShard(database, settings, contents, {
      tabs,
      // A full disk must not stop the save itself.
      beforeSave: () => Promise.all([['control', control().database] as const, [shardId, database] as const].map(([name, one]) => backupDatabase(folder, name, one, settings.backupDays)))
        .then(() => {}, error => console.error('Could not make the daily backup:', (error as Error).message)),
      // One person's own computer. A server with sign-in must not write what someone deleted to a file.
      ...(settings.signIn || !settings.backupDays ? {} : { beforeRemoval: (revision, tabs) => backupGoals(folder, revision, tabs) }),
      historyWaits: () => storeLater(shardId),
      oldestBackup: () => oldestBackup(folder),
    });
    cleanUp(shardId, shard);
    return shard;
  });
  // A server that is stopped in between goes on the next time.
  const cleanUp = (shardId: string, shard: LocalShard): void => {
    void shard.cleanUp().catch(error => { if (!closed) console.error(`Could not remove everything old from ${shardId}:`, (error as Error).name); })
      .then(() => storeHistory(shardId, shard));
  };

  async function storeHistory(shardId: string, shard: LocalShard): Promise<void> {
    try { while (!closed && await shard.storeHistory()) { /* There is more. */ } }
    catch (error) {
      if (closed) return;
      console.error(`Could not move all history of ${shardId} to files:`, (error as Error).name);
      storeLater(shardId);
    }
  }
  const waiting = new Map<string, NodeJS.Timeout>();
  function storeLater(shardId: string): void {
    if (closed || waiting.has(shardId)) return;
    waiting.set(shardId, setTimeout(() => {
      waiting.delete(shardId);
      const found = opened.get(shardId) as Open<LocalShard> | undefined;
      if (found) void storeHistory(shardId, found.tables);
    }, settings.historyDelay).unref());
  }

  const shard = (shardId: string): LocalShard => openShard(shardId).tables;
  const gateway = createGateway({
    control: () => control().tables, shard,
    listen: (shardId, access, until) => shard(shardId).listen(access, shardId, until),
    hasShard: shardId => usesShard(control().database, shardId),
  });
  async function removeGuests(): Promise<void> {
    while (!closed && await gateway.removeGuests()) { /* There are more. */ }
  }
  function tidy(): void {
    if (settings.signIn) removeGuests().catch(error => { if (!closed) console.error('Could not remove old guests:', (error as Error).name); });
    gateway.finishMoves().catch(error => { if (!closed) console.error('Could not finish moving workspaces:', (error as Error).name); });
    for (const [name, { tables }] of opened) if (name !== 'control') cleanUp(name, tables as LocalShard);
  }

  // Says at once when it can't be opened.
  control();
  return {
    gateway, shard, contents,
    control: () => control().tables,
    isKnown: workspaceId => hasWorkspace(control().database, workspaceId),
    database: shardId => openShard(shardId).database,
    tidyDaily() {
      tidy();
      daily ??= setInterval(tidy, DAY).unref();
    },
    close() {
      closed = true;
      tabs.closeAll();
      clearInterval(daily);
      for (const timer of waiting.values()) clearTimeout(timer);
      for (const { database } of opened.values()) database.close();
      opened.clear();
    },
  };
}

export interface NodeUsers extends Gateway, Pick<Users, 'mayAsk' | 'mayTry'> { close(): void }

export function createUsers(directory: string, settings: Settings): NodeUsers {
  const { gateway, control, tidyDaily, close } = openDatabases(directory, settings);
  tidyDaily();

  const askLimiter = createMinuteLimiter();
  const tryGeneralLimiter = createMinuteLimiter();
  const tryAppLimiter = createMinuteLimiter();
  const keyFor = createUserKeyResolver(() => control());

  return {
    close,
    ...gateway,
    async mayAsk(who: Who) {
      return askLimiter(await keyFor(who), REQUESTS_A_MINUTE);
    },
    mayTry(address: string, forApps: boolean) {
      return forApps
        ? tryAppLimiter(address, APP_ADDRESS_REQUESTS_A_MINUTE)
        : tryGeneralLimiter(address, settings.addressRequests);
    },
  };
}
