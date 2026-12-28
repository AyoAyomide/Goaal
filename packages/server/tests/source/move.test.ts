// Moving a workspace to another shard on Node.js: the shared tests, the start of a server, and the script.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { readSettings } from '../../src/config.ts';
import { createShard } from '../../src/models/shard.ts';
import type { Shard } from '../../src/models/shard.ts';
import { createControlTables } from '../../src/models/sqlite/control-tables.ts';
import { openDatabase } from '../../src/models/sqlite/database.ts';
import type { SqlDatabase } from '../../src/models/sqlite/database.ts';
import { createUsers } from '../../src/node/databases.ts';
import { createFileFolder } from '../../src/node/file-folder.ts';
import { moveTests, setUpMove } from '../move-suite.ts';
import type { MoveServer } from '../move-suite.ts';

const settings = readSettings({ GOAAL_SHARDS: '2' });
const SCRIPT = join(import.meta.dirname, '../../scripts/move-workspace.ts');

function setUp(t: TestContext): MoveServer & { folder: string } {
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
  return { folder, databases: { control: () => control, shard }, sql: async (name, text) => open(name).all(text) };
}

for (const [name, run] of Object.entries(moveTests)) test(name, t => run(setUp(t)));

// A move that ended right after both databases closed the workspace.
async function stopped(server: MoveServer) {
  const sam = await (await setUpMove(server)).person();
  const from = await sam.place();
  const to = from === 'shard_0' ? 'shard_1' : 'shard_0';
  const before = await sam.rows(from);
  const move = await server.databases.control().startMove(sam.id, to);
  assert.ok(move && 'run' in move);
  await server.databases.shard(from).holdWorkspace(sam.id, move.run);
  return { sam, to, before };
}

test('a server that starts finishes a move that stopped', async t => {
  const server = setUp(t);
  const { sam, to, before } = await stopped(server);
  const users = createUsers(server.folder, settings);
  t.after(() => users.close());
  for (let tries = 0; tries < 100 && (await server.sql('control', 'SELECT * FROM moves')).length; tries++) await delay(20);
  await sam.settled(to, before);
});

test('the script moves a workspace, and says what is wrong', async t => {
  const server = setUp(t);
  const { sam, to, before } = await stopped(server);
  const env = { ...process.env, GOAAL_SHARDS: '2' };
  const script = (...args: string[]) => promisify(execFile)(process.execPath, [SCRIPT, ...args], { env }).then(({ stdout }) => stdout, error => error.stderr as string);
  const parts = ['--data-dir', server.folder, '--workspace', sam.id, '--to'];
  assert.match(await script(...parts, to), new RegExp(`${sam.id} is in ${to}`));
  await sam.settled(to, before);
  const [wrongShard, noFolder, nothing] = await Promise.all([script(...parts, 'shard_7'), script('--data-dir', join(server.folder, 'none'), '--workspace', sam.id, '--to', to), script()]);
  assert.match(wrongShard, /There is no shard_7/);
  assert.match(noFolder, /no control\.db/);
  assert.match(nothing, /Use --data-dir/);
});
