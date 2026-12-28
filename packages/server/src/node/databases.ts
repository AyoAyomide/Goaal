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

interface OpenDatabases {
  gateway: Gateway;
  shards: Map<string, Shard>;
  // Removes what a shard kept long enough.
  cleanUp(shardId: string, shard: Shard): void;
  close(): void;
}

// For the server below, and for scripts/move-workspace.ts.
export function openDatabases(directory: string, settings: Settings): OpenDatabases {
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
  let closed = false;
  const close = (): void => {
    closed = true;
    for (const database of opened.splice(0)) database.close();
  };
  // A server that is stopped in between goes on the next time.
  const cleanUp = (shardId: string, found: Shard): void => {
    void found.cleanUp().catch(error => { if (!closed) console.error(`Could not remove everything old from ${shardId}:`, (error as Error).name); });
  };

  const shards = new Map<string, Shard>();
  function shard(shardId: string): Shard {
    let found = shards.get(shardId);
    if (!found) {
      shards.set(shardId, found = createShard(open(shardId), settings, contents));
      cleanUp(shardId, found);
    }
    return found;
  }

  try {
    const control = createControlTables(open('control'), settings.shards);
    return { gateway: createGateway({ control: () => control, shard }), shards, cleanUp, close };
  }
  catch (error) { close(); throw error; }
}

export interface NodeUsers extends Pick<Gateway, 'answer' | 'callTool'>, Pick<Users, 'mayAsk'> { close(): void }

export function createUsers(directory: string, settings: Settings): NodeUsers {
  const { gateway, shards, cleanUp, close } = openDatabases(directory, settings);
  const finishMoves = (): void => { gateway.finishMoves().catch(error => console.error('Could not finish moving workspaces:', (error as Error).name)); };
  finishMoves();

  const daily = setInterval(() => {
    finishMoves();
    for (const [shardId, found] of shards) cleanUp(shardId, found);
  }, DAY).unref();

  let minute = 0;
  let asked = new Map<string, number>();

  return {
    answer: gateway.answer,
    callTool: gateway.callTool,
    mayAsk({ provider, subject }: Identity) {
      const now = Math.floor(Date.now() / 60_000);
      if (now !== minute) [minute, asked] = [now, new Map()];
      const key = JSON.stringify([provider, subject]);
      const count = (asked.get(key) ?? 0) + 1;
      asked.set(key, count);
      return count <= REQUESTS_A_MINUTE;
    },
    close() {
      clearInterval(daily);
      close();
    },
  };
}
