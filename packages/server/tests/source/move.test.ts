// Moving a workspace to another shard.
import { test, type TestContext } from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readSettings } from '../../src/config.ts';
import { createShard } from '../../src/models/shard.ts';
import type { Shard } from '../../src/models/shard.ts';
import { createControlTables } from '../../src/models/sqlite/control-tables.ts';
import { openDatabase } from '../../src/models/sqlite/database.ts';
import type { SqlDatabase } from '../../src/models/sqlite/database.ts';
import { createFileFolder } from '../../src/node/file-folder.ts';
import { moveTests } from '../move-suite.ts';
import type { MoveServer } from '../move-suite.ts';

const settings = readSettings({ GOAAL_SHARDS: '2' });

function setUp(t: TestContext): MoveServer {
  const folder = mkdtempSync(join(tmpdir(), 'goaal-move-'));
  const databases: Record<string, SqlDatabase> = {};
  const open = (name: string) => databases[name] ??= openDatabase(join(folder, `${name}.db`));
  t.after(() => {
    for (const database of Object.values(databases)) database.close();
    rmSync(folder, { recursive: true, force: true, maxRetries: 5 });
  });
  const control = createControlTables(open('control'), settings);
  const shards: Record<string, Shard> = {};
  const shard = (id: string) => shards[id] ??= createShard(open(id), settings, createFileFolder(join(folder, 'files')));
  return { databases: { control: () => control, shard, listen: (id, access) => shard(id).listen(access, id) }, sql: async (name, text) => open(name).all(text) };
}

for (const [name, run] of Object.entries(moveTests)) test(name, t => run(setUp(t)));
