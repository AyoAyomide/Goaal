// The control and shard databases on Node.js: control.db, shard_0.db and so on, in the data folder, and the
// folder with files.
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { Users } from '../access/signed-in.ts';
import type { Settings } from '../config.ts';
import { createGateway } from '../models/gateway.ts';
import type { Gateway } from '../models/gateway.ts';
import { createShard } from '../models/shard.ts';
import type { Shard } from '../models/shard.ts';
import { createControlTables } from '../models/sqlite/control-tables.ts';
import type { Identity } from '../models/sqlite/control-tables.ts';
import { openDatabase } from '../models/sqlite/database.ts';
import type { SqlDatabase } from '../models/sqlite/database.ts';
import { createFileFolder } from './file-folder.ts';

const DAY = 24 * 60 * 60 * 1000;
// The same as USER_LIMITER in wrangler.jsonc.
export const REQUESTS_A_MINUTE = 300;

export interface NodeUsers extends Gateway, Pick<Users, 'mayAsk'> { close(): void }

export function createUsers(directory: string, settings: Settings): NodeUsers {
  const folder = resolve(directory);
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  if (settings.files === 'r2') throw new Error('GOAAL_FILES=r2 works on Cloudflare only. Set it to a folder.');
  const contents = createFileFolder(resolve(folder, settings.files ?? 'files'));
  const opened: SqlDatabase[] = [];
  const open = (name: string): SqlDatabase => {
    const database = openDatabase(join(folder, `${name}.db`));
    opened.push(database);
    return database;
  };
  const close = (): void => { for (const database of opened.splice(0)) database.close(); };

  const shards = new Map<string, Shard>();
  function shard(shardId: string): Shard {
    let found = shards.get(shardId);
    if (!found) {
      shards.set(shardId, found = createShard(open(shardId), settings, contents));
      cleanUp(shardId, found);
    }
    return found;
  }

  // A server that is stopped in between goes on the next time.
  let closed = false;
  const cleanUp = (shardId: string, found: Shard): void => {
    void found.cleanUp().catch(error => { if (!closed) console.error(`Could not remove everything old from ${shardId}:`, (error as Error).name); });
  };

  let gateway: Gateway;
  try {
    const control = createControlTables(open('control'), settings.shards);
    gateway = createGateway({ control: () => control, shard });
  }
  catch (error) { close(); throw error; }

  const daily = setInterval(() => {
    for (const [shardId, found] of shards) cleanUp(shardId, found);
  }, DAY).unref();

  let minute = 0;
  let asked = new Map<string, number>();

  return {
    ...gateway,
    mayAsk({ provider, subject }: Identity) {
      const now = Math.floor(Date.now() / 60_000);
      if (now !== minute) [minute, asked] = [now, new Map()];
      const key = JSON.stringify([provider, subject]);
      const count = (asked.get(key) ?? 0) + 1;
      asked.set(key, count);
      return count <= REQUESTS_A_MINUTE;
    },
    close() {
      closed = true;
      clearInterval(daily);
      close();
    },
  };
}
