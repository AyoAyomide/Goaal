import { test } from 'node:test';
import type { TestContext } from 'node:test';
import type { AddressInfo } from 'node:net';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm, stat, writeFile, copyFile, unlink } from 'node:fs/promises';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createWorkspaceRepository, INDEX_FORMAT } from '../../server/workspace-repository.ts';
import { createAppHandler } from '../../server/app-server.ts';
import { callGoalTool } from '../../server/goal-tools.ts';
import type { WorkspaceIndex, WorkspaceRepository, WorkspaceSnapshot } from '../../server/workspace-repository.ts';
import type { AppHandler } from '../../server/app-server.ts';
import type { GoalNode, Workspace } from '../../../app/src/types.ts';

type Created = { tabId: string };
type GoalFile = { tree: GoalNode };

async function setup(t: TestContext) {
  const directory = await mkdtemp(join(tmpdir(), 'goaal-goals-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const repository = createWorkspaceRepository(directory);
  const call = (name: string, args: Record<string, unknown> = {}) => callGoalTool(repository, name, args);
  const a = await call('create_goal', { title: 'Goal A' }) as Created;
  const b = await call('create_goal', { title: 'Goal B' }) as Created;
  return { directory, repository, call, a, b };
}

const goalPath = (repository: WorkspaceRepository, id: string) => join(repository.goalsDirectory, id, 'goal.json');

test('each goal is its own file and the index holds no goal content', async t => {
  const { repository, call, a, b } = await setup(t);
  const index = JSON.parse(await readFile(repository.file, 'utf8')) as WorkspaceIndex;
  assert.equal(index.format, INDEX_FORMAT);
  assert.deepEqual(index.goals.map(goal => goal.id), [a.tabId, b.tabId]);
  assert.ok(!JSON.stringify(index).includes('Goal A'));
  const fileA = JSON.parse(await readFile(goalPath(repository, a.tabId), 'utf8')) as GoalFile;
  assert.equal(fileA.tree.title, 'Goal A');
  if (process.platform !== 'win32') assert.equal((await stat(goalPath(repository, a.tabId))).mode & 0o777, 0o600);

  // Editing goal A leaves goal B's file untouched.
  const beforeB = await readFile(goalPath(repository, b.tabId), 'utf8');
  const mtimeB = (await stat(goalPath(repository, b.tabId))).mtimeMs;
  await call('add_task', { tabId: a.tabId, title: 'Only in A' });
  assert.equal(await readFile(goalPath(repository, b.tabId), 'utf8'), beforeB);
  assert.equal((await stat(goalPath(repository, b.tabId))).mtimeMs, mtimeB);
  assert.match(await readFile(goalPath(repository, a.tabId), 'utf8'), /Only in A/);

  // Closing a goal moves its folder out of goals/.
  await call('close_goal', { tabId: b.tabId });
  assert.deepEqual(await readdir(repository.goalsDirectory), [a.tabId]);
});

test('single-file workspaces are split into goal files, and a backup restores the old layout', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'goaal-legacy-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const legacy = { revision: 7, workspace: { tabs: [
    { id: 'tab_one', tree: { id: 'node_one', title: 'Old goal', children: [{ id: 'node_two', title: 'Old task' }] } },
  ] } };
  await writeFile(join(directory, 'workspace.json'), JSON.stringify(legacy));
  const repository = createWorkspaceRepository(directory);
  assert.equal((await repository.read()).workspace!.tabs[0].tree.title, 'Old goal');

  await callGoalTool(repository, 'add_task', { tabId: 'tab_one', title: 'New task' });
  const index = JSON.parse(await readFile(repository.file, 'utf8')) as WorkspaceIndex;
  assert.equal(index.format, INDEX_FORMAT);
  assert.equal(index.revision, 8);
  assert.match(await readFile(goalPath(repository, 'tab_one'), 'utf8'), /New task/);
  const [backup] = await readdir(join(directory, 'backups'));
  assert.ok(backup, 'the single-file workspace is backed up before splitting');

  // Copying a backup over workspace.json restores it.
  await copyFile(join(directory, 'backups', backup), repository.file);
  const restored = await repository.read();
  assert.deepEqual(restored.workspace!.tabs[0].tree.children!.map(node => node.title), ['Old task']);
  await callGoalTool(repository, 'rename_goal', { tabId: 'tab_one', title: 'Restored' });
  assert.equal((JSON.parse(await readFile(repository.file, 'utf8')) as WorkspaceIndex).format, INDEX_FORMAT);
});

test('a save from an older revision succeeds when only other goals changed', async t => {
  const { directory, repository, call, a, b } = await setup(t);
  const server = createServer((req, res) => handler!(req, res));
  let handler: AppHandler | undefined;
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const port = (server.address() as AddressInfo).port;
  handler = createAppHandler({ directory, port });
  const url = `http://127.0.0.1:${port}/api/workspace`;
  const put = (body: unknown) => fetch(url, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

  const browser = await (await fetch(url)).json() as WorkspaceSnapshot & { workspace: Workspace };
  // An agent edits goal B after the browser loaded.
  await call('add_task', { tabId: b.tabId, title: 'Agent task in B' });

  // The browser edits goal A from its older revision.
  const edited = structuredClone(browser.workspace);
  edited.tabs[0].tree.title = 'Goal A renamed in browser';
  const ok = await put({ revision: browser.revision, workspace: edited, changes: { goals: [a.tabId], order: false } });
  assert.equal(ok.status, 200);
  const saved = (await repository.read()).workspace!;
  assert.equal(saved.tabs[0].tree.title, 'Goal A renamed in browser');
  assert.ok(saved.tabs[1].tree.children!.some(node => node.title === 'Agent task in B'), 'the agent edit is kept');

  // Editing goal B from the old revision conflicts, as does a save that lists no changes.
  const clash = structuredClone(browser.workspace);
  clash.tabs[1].tree.title = 'Stale B';
  assert.equal((await put({ revision: browser.revision, workspace: clash, changes: { goals: [b.tabId] } })).status, 409);
  assert.equal((await put({ revision: browser.revision, workspace: edited })).status, 409);

  // A goal created elsewhere since the browser loaded is kept, and one deleted elsewhere is not revived.
  const latest = await (await fetch(url)).json() as WorkspaceSnapshot & { workspace: Workspace };
  const c = await call('create_goal', { title: 'Goal C from CLI' }) as Created;
  const renamed = structuredClone(latest.workspace);
  renamed.tabs[0].tree.title = 'Goal A again';
  assert.equal((await put({ revision: latest.revision, workspace: renamed, changes: { goals: [a.tabId] } })).status, 200);
  assert.deepEqual((await repository.read()).workspace!.tabs.map(tab => tab.id), [a.tabId, b.tabId, c.tabId]);

  const view = await (await fetch(url)).json() as WorkspaceSnapshot & { workspace: Workspace };
  await call('close_goal', { tabId: b.tabId });
  const revived = structuredClone(view.workspace);
  revived.tabs[1].tree.title = 'Edit to a deleted goal';
  assert.equal((await put({ revision: view.revision, workspace: revived, changes: { goals: [b.tabId] } })).status, 409);
  assert.ok(!(await repository.read()).workspace!.tabs.some(tab => tab.id === b.tabId));
});

test('the 5 MB limit applies to each goal, not the whole workspace', async t => {
  const { repository, a, b } = await setup(t);
  const big = (prefix: string) => Array.from({ length: 330 }, (_, i) => ({ id: `${prefix}_${i}`, title: 'x'.repeat(10000) }));
  await repository.update(workspace => {
    workspace.tabs[0].tree.children = big('a');
    workspace.tabs[1].tree.children = big('b');
  });
  const sizes = await Promise.all([a, b].map(async goal => (await stat(goalPath(repository, goal.tabId))).size));
  assert.ok(sizes[0] + sizes[1] > 5 * 1024 * 1024, 'together the goals exceed the old 5 MB workspace limit');
  await assert.rejects(repository.update(workspace => {
    workspace.tabs[0].tree.children = [...big('a'), ...big('c')];
  }), /exceeds 5 MB/);
});

test('a missing or broken goal file stops saves instead of losing the goal', async t => {
  const { repository, call, a, b } = await setup(t);
  const path = goalPath(repository, b.tabId);
  const index = await readFile(repository.file, 'utf8');
  await writeFile(path, '{broken');
  await assert.rejects(call('add_task', { tabId: a.tabId, title: 'Blocked' }), /Invalid goal file/);
  await unlink(path);
  await assert.rejects(repository.read(), /Missing goal file/);
  assert.equal(await readFile(repository.file, 'utf8'), index);
});

test('one goal file can be imported as a new goal', async t => {
  const { repository, call, a } = await setup(t);
  await call('add_task', { tabId: a.tabId, title: 'Shared task' });
  const shared = JSON.parse(await readFile(goalPath(repository, a.tabId), 'utf8')) as GoalFile;
  const result = await call('import_workspace', { data: shared, mode: 'append_tab' }) as { importedTabIds: string[] };
  const added = (await repository.read()).workspace!.tabs.find(tab => tab.id === result.importedTabIds[0])!;
  assert.equal(added.tree.title, 'Goal A');
  assert.notEqual(added.tree.id, shared.tree.id);
  assert.ok(added.tree.children!.some(node => node.title === 'Shared task'));
});

test('links in an imported shared goal follow the copy, including old local numbers', async t => {
  const { repository, call, a } = await setup(t);
  const { added } = await call('add_task', { tabId: a.tabId, title: 'Plan' }) as { added: GoalNode };
  await repository.enableSharedIds(a.tabId);
  const original = (await repository.read()).workspace!.tabs.find(tab => tab.id === a.tabId)!.tree;
  const sharedId = original.children!.find(node => node.id === added.id)!.shortId!;
  original.notes = `[plan](#${sharedId}) [before](#${added.shortId}) [full](#${added.id})`;
  const result = await call('import_workspace', { data: original, mode: 'append_tab' }) as { importedTabIds: string[] };
  const copy = (await repository.read()).workspace!.tabs.find(tab => tab.id === result.importedTabIds[0])!.tree;
  const child = copy.children!.find(node => node.title === 'Plan')!;
  assert.notEqual(child.id, added.id);
  assert.match(child.shortId!, /^gl_[a-z]{3}\d+$/);
  assert.notEqual(child.shortId, added.shortId);
  assert.equal(copy.notes, `[plan](#${child.shortId}) [before](#${child.shortId}) [full](#${child.shortId})`);
});
