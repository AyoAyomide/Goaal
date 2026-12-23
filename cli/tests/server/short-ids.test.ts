import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createWorkspaceRepository } from '../../server/workspace-repository.ts';
import { createChatRepository } from '../../server/chat-repository.ts';
import { callChatTool } from '../../server/chat-tools.ts';
import type { Workspace } from '../../../app/src/types.ts';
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

test('existing shares upgrade offline, keeping local links, chats, CLI commands and pre-share history', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'goaal-upgrade-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const original = createWorkspaceRepository(directory);
  await original.update(ws => ws.tabs.push(
    { id: 'tab_team', tree: { id: 'node_team', title: 'Team', notes: '[Plan](#id_2)', children: [{ id: 'node_plan', title: 'Plan' }] } },
    { id: 'tab_home', tree: { id: 'node_home', title: 'Home' } },
  ));
  await original.update(ws => { ws.tabs[0].tree.children![0].title = 'Rename'; });
  const version = (await original.goalHistory('tab_team'))!.versions![0].id;
  await writeFile(join(directory, 'shares.json'), JSON.stringify({ shares: [{ tabId: 'tab_team' }] }));
  const repo = createWorkspaceRepository(directory);
  const { workspace, revision } = await repo.read();
  const child = workspace!.tabs[0].tree.children![0];
  const id = child.shortId!;
  assert.match(id, /^G[A-Z0-9]{3}-[A-Z0-9]{10}$/);
  assert.equal(child.localId, 'id_2');
  assert.equal(workspace!.tabs[1].tree.shortId, 'id_3');
  assert.equal((await repo.read()).revision, revision);
  assert.equal((await repo.goalHistory('tab_team'))!.versions!.length, 1);
  const restored = (await repo.restoreGoal('tab_team', version, revision))!.workspace.tabs[0].tree;
  assert.equal(restored.children![0].shortId, id);
  assert.equal(restored.notes, `[Plan](#${id})`);
  const chats = createChatRepository(directory);
  await callChatTool(chats, 'goaal_chat_create_thread', { taskId: id, userId: 'sam', request: 'Test', acceptanceCriteria: ['Done'] });
  for (const ref of ['id_2', id.toLowerCase(), child.id]) assert.equal((await chats.find(ref)).taskId, child.id);

  const env = { ...process.env, GOAAL_APP_SERVER: '0', GOAAL_DATA_DIR: directory };
  const cli = async (...args: string[]) => JSON.parse((await exec(process.execPath, [cliPath, ...args], { env })).stdout);
  assert.equal((await cli('search', id.toLowerCase())).results[0].nodeId, child.id);
  assert.equal((await cli('task', 'toggle', id, '--done')).completed, true);
  const added = (await cli('task', 'add', 'New', '--parent', id)).added;
  assert.ok(added.shortId.startsWith(id.slice(0, 5)));
  assert.equal((await cli('task', 'delete', added.shortId)).deletedNodeId, added.id);
  assert.equal((await cli('search', 'id_2')).results[0].shortId, id);
});

test('a shared ID is stable across old numbers, goal order and title changes', () => {
  for (const local of ['id_203', 'id_209']) {
    const ws: Workspace = { tabs: [
      { id: 'tab_' + local, tree: { id: 'node_team', title: 'Team', sharedIds: true, children: [
        { id: 'node_plan', title: 'Plan', shortId: local },
      ] } },
      { id: 'private', tree: { id: 'node_private', title: 'Other', shortId: 'id_1' } },
    ] };
    assert.equal(assignShortIds(ws), true);
    const task = ws.tabs[0].tree.children![0];
    assert.equal(task.shortId, 'G9HB-8R7HZ0BKL9');
    task.title = 'Renamed';
    ws.tabs.reverse();
    assert.equal(assignShortIds(ws), false);
    assert.equal(ws.tabs[0].tree.shortId, 'id_1');
    assert.deepEqual(resolveIdArgs(ws, { nodeId: local, parentId: task.shortId }), { nodeId: task.id, parentId: task.id });
  }
});
