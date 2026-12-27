import { test } from 'node:test';
import type { TestContext } from 'node:test';
import type { AddressInfo } from 'node:net';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm, stat, writeFile, copyFile, unlink } from 'node:fs/promises';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createWorkspaceRepository } from '../src/models/workspace-repository.ts';
import { DATABASE_FILE, GOAL_FORMAT, INDEX_FORMAT, LAYOUT_VERSION } from '../src/models/goal-store.ts';
import { openGoalTables } from '../src/models/sqlite/goal-tables.ts';
import { writeOldGoals } from './old-goals.ts';
import { createAppHandler } from '../src/local/app-server.ts';
import { mergeWorkspace } from '../src/shared/merge.ts';
import { callGoalTool } from '../src/tools/goal-tools.ts';
import type { WorkspaceSnapshot } from '../src/models/workspace-repository.ts';
import type { AppHandler } from '../src/local/app-server.ts';
import type { GoalNode, Workspace } from '../src/shared/types.ts';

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

// Reads the database itself, not through the repository.
function stored(directory: string) {
  const tables = openGoalTables(join(directory, DATABASE_FILE));
  try { return tables.read(); } finally { tables.close(); }
}

test('goals are in the database, and workspace.json only points at it', async t => {
  const { directory, repository, call, a, b } = await setup(t);
  const marker = JSON.parse(await readFile(repository.file, 'utf8'));
  assert.deepEqual(marker, { format: INDEX_FORMAT, version: LAYOUT_VERSION, database: DATABASE_FILE });
  const before = stored(directory);
  assert.deepEqual(before.goals.map(goal => goal.id), [a.tabId, b.tabId]);
  assert.equal(before.tabs[0].tree.title, 'Goal A');
  if (process.platform !== 'win32') assert.equal((await stat(join(directory, DATABASE_FILE))).mode & 0o777, 0o600);

  // Editing goal A leaves goal B as it was, and touches workspace.json so that listeners notice.
  const touched = (await stat(repository.file, { bigint: true })).mtimeNs;
  await call('add_task', { tabId: a.tabId, title: 'Only in A' });
  const after = stored(directory);
  assert.deepEqual(after.goals[1], before.goals[1]);
  assert.deepEqual(after.tabs[1], before.tabs[1]);
  assert.equal(after.tabs[0].tree.children!.at(-1)!.title, 'Only in A');
  assert.notEqual((await stat(repository.file, { bigint: true })).mtimeNs, touched);

  // A closed goal leaves the database. Its folder moves out of goals/, with the goal in a file.
  await call('close_goal', { tabId: b.tabId });
  assert.deepEqual(stored(directory).goals.map(goal => goal.id), [a.tabId]);
  assert.deepEqual(await readdir(repository.goalsDirectory), [a.tabId]);
  assert.equal((JSON.parse(await readFile(join(directory, 'deleted', b.tabId, 'goal.json'), 'utf8')) as GoalFile).tree.title, 'Goal B');
});

test('single-file workspaces move into the database, and copying a backup back restores it', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'goaal-legacy-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const legacy = { revision: 7, workspace: { tabs: [
    { id: 'tab_one', tree: { id: 'node_one', title: 'Old goal', children: [{ id: 'node_two', title: 'Old task' }] } },
  ] } };
  await writeFile(join(directory, 'workspace.json'), JSON.stringify(legacy));
  const repository = createWorkspaceRepository(directory);
  assert.equal((await repository.read()).workspace!.tabs[0].tree.title, 'Old goal');

  await callGoalTool(repository, 'add_task', { tabId: 'tab_one', title: 'New task' });
  assert.equal(JSON.parse(await readFile(repository.file, 'utf8')).format, INDEX_FORMAT);
  const saved = stored(directory);
  assert.equal(saved.revision, 8);
  assert.deepEqual(saved.tabs[0].tree.children!.map(node => node.title), ['Old task', 'New task']);
  const [backup] = await readdir(join(directory, 'backups'));
  assert.ok(backup, 'the single-file workspace is backed up before the move');

  // Copying a backup over workspace.json restores it.
  await copyFile(join(directory, 'backups', backup), repository.file);
  const restored = await repository.read();
  assert.deepEqual(restored.workspace!.tabs[0].tree.children!.map(node => node.title), ['Old task']);
  await callGoalTool(repository, 'rename_goal', { tabId: 'tab_one', title: 'Restored' });
  assert.equal(JSON.parse(await readFile(repository.file, 'utf8')).format, INDEX_FORMAT);
  const after = stored(directory);
  assert.ok(after.revision > saved.revision, 'open pages notice the restored goals');
  assert.deepEqual(after.tabs.map(tab => [tab.tree.title, tab.tree.children!.length]), [['Restored', 1]]);
  // The goals that the backup replaced are in a backup too.
  const texts = await Promise.all((await readdir(join(directory, 'backups'))).map(name => readFile(join(directory, 'backups', name), 'utf8')));
  assert.ok(texts.some(text => text.includes('New task')));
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

// The page merges its goals with what the server has, comparing them as text.
test('what a page saved comes back the same, so its next change of order is kept', async t => {
  const { repository, a, b } = await setup(t);
  const { revision, workspace } = await repository.read();
  const sent = structuredClone(workspace!);
  // Fields in an order of the page's own.
  sent.tabs[0].tree = { notes: 'Edited', ...sent.tabs[0].tree, children: [{ title: 'One', id: 'node_one', completed: false }, { title: 'Two', id: 'node_two' }] };
  const { saved } = await repository.compareAndSwap(revision, sent, { goals: [a.tabId], order: false });
  const base = structuredClone(saved.workspace!);
  const remote = (await repository.read()).workspace!;
  assert.equal(JSON.stringify(remote), JSON.stringify(base));
  const local = structuredClone(base);
  local.tabs.reverse();
  local.tabs[1].tree.children!.reverse();
  const merged = mergeWorkspace(base, local, remote);
  assert.deepEqual(merged.tabs.map(tab => tab.id), [b.tabId, a.tabId]);
  assert.deepEqual(merged.tabs[1].tree.children!.map(node => node.title), ['Two', 'One']);
});

test('the 5 MB limit applies to each goal, not the whole workspace', async t => {
  const { repository, a, b } = await setup(t);
  const big = (prefix: string) => Array.from({ length: 330 }, (_, i) => ({ id: `${prefix}_${i}`, title: 'x'.repeat(10000) }));
  await repository.update(workspace => {
    workspace.tabs[0].tree.children = big('a');
    workspace.tabs[1].tree.children = big('b');
  });
  const { workspace } = await repository.read();
  const sizes = [a, b].map(goal => JSON.stringify(workspace!.tabs.find(tab => tab.id === goal.tabId)).length);
  assert.ok(sizes[0] + sizes[1] > 5 * 1024 * 1024, 'together the goals exceed the old 5 MB workspace limit');
  await assert.rejects(repository.update(workspace => {
    workspace.tabs[0].tree.children = [...big('a'), ...big('c')];
  }), /exceeds 5 MB/);
});

test('a missing or broken old goal file stops the move instead of losing the goal', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'goaal-broken-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await writeOldGoals(directory, ['a', 'b'].map(name => ({ id: `tab_${name}`, tree: { id: `node_${name}`, title: name } })));
  const repository = createWorkspaceRepository(directory);
  const path = join(directory, 'goals', 'tab_b', 'goal.json');
  const index = await readFile(repository.file, 'utf8');
  const good = await readFile(path, 'utf8');
  await writeFile(path, '{broken');
  await assert.rejects(callGoalTool(repository, 'add_task', { tabId: 'tab_a', title: 'Blocked' }), /Invalid goal file/);
  await unlink(path);
  await assert.rejects(repository.read(), /Missing goal file/);
  assert.equal(await readFile(repository.file, 'utf8'), index);
  assert.ok(!existsSync(join(directory, DATABASE_FILE)));
  // With the file back, the move goes on.
  await writeFile(path, good);
  assert.deepEqual((await repository.read()).workspace!.tabs.map(tab => tab.tree.title), ['a', 'b']);
});

test('a missing or broken database stops saves instead of starting empty', async t => {
  const { directory, repository, call, a } = await setup(t);
  await repository.read();
  for (const end of ['', '-wal', '-shm']) await rm(join(directory, DATABASE_FILE + end), { force: true });
  // A new repository, like a new process: nothing is open yet.
  for (const repo of [repository, createWorkspaceRepository(directory)]) {
    await assert.rejects(repo.read(), /Missing database/);
    await assert.rejects(callGoalTool(repo, 'add_task', { tabId: a.tabId, title: 'Blocked' }), /Missing database/);
  }
  assert.ok(!existsSync(join(directory, DATABASE_FILE)), 'no empty database is made');
  await writeFile(join(directory, DATABASE_FILE), 'not a database, '.repeat(400));
  await assert.rejects(call('add_task', { tabId: a.tabId, title: 'Blocked' }));
  assert.match(await readFile(join(directory, DATABASE_FILE), 'utf8'), /^not a database/);
});

test('one goal file can be imported as a new goal', async t => {
  const { repository, call, a } = await setup(t);
  await call('add_task', { tabId: a.tabId, title: 'Shared task' });
  // As goal.json holds it in deleted/ and in the folders of Goaal 1.x.
  const tab = (await repository.read()).workspace!.tabs.find(saved => saved.id === a.tabId)!;
  const shared: GoalFile = JSON.parse(JSON.stringify({ format: GOAL_FORMAT, ...tab }));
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
