import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { assignShortIds, resolveIdArgs } from '../../../app/src/short-ids.ts';

const exec = promisify(execFile);
const cliPath = fileURLToPath(new URL('../../bin/goaal.ts', import.meta.url));

test('every task gets a unique short ID, and duplicates from merges are renumbered', () => {
  const workspace = { tabs: [
    { id: 'tab_a', tree: { id: 'a', title: 'A', shortId: 'id_3', children: [
      { id: 'b', title: 'B', children: [] },
      { id: 'c', title: 'C', shortId: 'id_3', children: [] },
    ] } },
    { id: 'tab_b', tree: { id: 'd', title: 'D', shortId: 'nonsense', children: [] } },
  ] };
  assert.equal(assignShortIds(workspace), true);
  const ids = [workspace.tabs[0].tree, ...workspace.tabs[0].tree.children, workspace.tabs[1].tree].map(node => node.shortId);
  assert.deepEqual(ids, ['id_3', 'id_4', 'id_5', 'id_6']);
  assert.equal(assignShortIds(workspace), false);
  assert.deepEqual(resolveIdArgs(workspace, { nodeId: 'ID_5', tabId: 'id_6' }), { nodeId: 'c', tabId: 'tab_b' });
  assert.throws(() => resolveIdArgs(workspace, { nodeId: 'id_99' }), /Task not found: id_99/);
});

test('the CLI shows and accepts short IDs', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'goaal-short-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const env = { ...process.env, GOAAL_APP_SERVER: '0', GOAAL_DATA_DIR: directory };
  const cli = async (...args: string[]) => JSON.parse((await exec(process.execPath, [cliPath, ...args], { env })).stdout);

  const goal = await cli('goal', 'create', 'Short goal', '--template', 'blank');
  const [listed] = (await cli('list')).goals;
  assert.equal(listed.shortId, 'id_1');
  const parent = await cli('task', 'add', 'Parent', '--tab', 'id_1');
  const parentId = parent.added.shortId;
  assert.match(parentId, /^id_\d+$/);
  const child = await cli('task', 'add', 'Child', '--parent', parentId);
  const childId = child.added.shortId;
  assert.equal(Number(childId.slice(3)), Number(parentId.slice(3)) + 1);
  const done = await cli('task', 'toggle', childId, '--done');
  assert.equal(done.completed, true);
  const tree = await exec(process.execPath, [cliPath, 'tree', goal.tabId], { env });
  assert.match(tree.stdout, new RegExp(`\\[x\\] Child \\(100%\\) \\[${childId}\\]`));
  const removed = await cli('task', 'delete', parentId);
  assert.equal(removed.deletedShortId, parentId);
  await assert.rejects(cli('task', 'toggle', childId), /Task not found/);
});
