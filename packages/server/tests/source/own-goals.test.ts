// The goals of the person who uses Goaal without sign-in: what no command or page can cause by itself.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { copyFile, readdir, rename } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { readSettings } from '../../src/config.ts';
import { openOwnGoals } from '../../src/node/own-goals.ts';
import type { OwnGoals } from '../../src/node/own-goals.ts';
import { folder, sql } from '../program.ts';
import type { GoalNode } from '../../src/shared/types.ts';

const exec = promisify(execFile);
const goal = (id: string) => ({ id: `tab_${id}`, tree: { id: `node_${id}`, title: id, children: [] } as GoalNode });
const add = ({ repository }: OwnGoals, ...ids: string[]) => repository.update(workspace => { workspace.tabs.push(...ids.map(goal)); });
const titles = async ({ repository }: OwnGoals) => ((await repository.read()).workspace?.tabs ?? []).map(tab => tab.tree.title);

test('several processes can open a new folder and save at once, and nothing is lost', async t => {
  const directory = folder(t, 'busy');
  const script = `
    import { openOwnGoals } from ${JSON.stringify(new URL('../../src/node/own-goals.ts', import.meta.url).href)};
    const [directory, name] = process.argv.slice(-2);
    const goals = await openOwnGoals(directory);
    for (let index = 0; index < 20; index++) {
      const id = name + index;
      await goals.repository.update(workspace => { workspace.tabs.push({ id: 'tab_' + id, tree: { id: 'node_' + id, title: id, children: [] } }); });
    }
    goals.close();`;
  const runs = await Promise.all(['a', 'b', 'c', 'd'].map(name => exec(process.execPath, ['--input-type=module', '-e', script, directory, name])));
  assert.deepEqual(runs.map(run => run.stderr), ['', '', '', '']);
  const goals = await openOwnGoals(directory);
  t.after(() => goals.close());
  assert.equal(new Set(await titles(goals)).size, 80);
  assert.equal(sql(directory, 'SELECT * FROM shard_workspaces').length, 1, 'everyone uses the same workspace');
});

test('a database from the backups folder can be put back while Goaal runs', async t => {
  const directory = folder(t, 'restore');
  const goals = await openOwnGoals(directory);
  t.after(() => goals.close());
  await add(goals, 'one');
  await add(goals, 'two');
  const backups = join(directory, 'backups');
  const copy = (await readdir(backups)).find(name => name.startsWith('shard_0-'))!;
  // As a program does that never writes half a file.
  await copyFile(join(backups, copy), join(directory, 'copy'));
  await rename(join(directory, 'copy'), join(directory, 'shard_0.db'));
  assert.deepEqual(await titles(goals), ['one']);
  await add(goals, 'three');
  assert.deepEqual(await titles(goals), ['one', 'three']);
  assert.deepEqual(sql(directory, 'PRAGMA integrity_check'), [{ integrity_check: 'ok' }]);
});

test('without sign-in there are no limits on goals, unless one is set, and copies can be turned off', async t => {
  const directory = folder(t, 'settings');
  const goals = await openOwnGoals(directory, { settings: readSettings({ GOAAL_BACKUPS: '0', GOAAL_MAX_GOALS: '3' }) });
  t.after(() => goals.close());
  await add(goals, 'one', 'two', 'three');
  await assert.rejects(add(goals, 'four'), /You can have 3 goals/);
  await goals.repository.update(workspace => { workspace.tabs.pop(); });
  assert.deepEqual(await readdir(directory).then(names => names.filter(name => name === 'backups')), []);
  assert.equal(readSettings({}).limits.goals, Infinity);
  assert.throws(() => readSettings({ GOAAL_BACKUPS: '-1' }), /GOAAL_BACKUPS/);
});
