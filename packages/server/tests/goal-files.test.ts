import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { goaal, sql } from './program.ts';
import { readdir, readFile, rm, stat, writeFile, copyFile, unlink } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { writeOldGoals } from './old-goals.ts';
import { mergeWorkspace } from '../src/shared/merge.ts';
import type { GoalNode, Workspace } from '../src/shared/types.ts';

// The names that the saved files use.
const [GOAL_FORMAT, INDEX_FORMAT, LAYOUT_VERSION] = ['goaal-goal', 'goaal-workspace-index', 4];

type GoalFile = { tree: GoalNode };

async function setup(t: TestContext) {
  const one = goaal(t, { name: 'goals' });
  const call = one.tool;
  const a = await call('create_goal', { title: 'Goal A' });
  const b = await call('create_goal', { title: 'Goal B' });
  return { ...one, call, a, b };
}

// Looks into the database itself.
function stored(directory: string) {
  const [{ seq }] = sql(directory, 'SELECT seq FROM shard_workspaces');
  const goals = sql(directory, 'SELECT * FROM goals WHERE deleted_at IS NULL ORDER BY position');
  return { revision: Number(seq), goals: goals.map(goal => ({ ...goal, id: goal.id, tree: JSON.parse(goal.data as string) as GoalNode })) };
}
const below = (goal: { tree: GoalNode }) => goal.tree.children!.map(task => task.title);

test('goals are in the databases, and workspace.json only points at them', async t => {
  const { directory, call, a, b } = await setup(t);
  const file = join(directory, 'workspace.json');
  const marker = JSON.parse(await readFile(file, 'utf8'));
  assert.deepEqual(marker, { format: INDEX_FORMAT, version: LAYOUT_VERSION, database: 'control.db' });
  const before = stored(directory);
  assert.deepEqual(before.goals.map(goal => goal.id), [a.tabId, b.tabId]);
  assert.equal(before.goals[0].tree.title, 'Goal A');
  for (const name of process.platform === 'win32' ? [] : ['control.db', 'shard_0.db']) assert.equal((await stat(join(directory, name))).mode & 0o777, 0o600, name);

  // Editing goal A leaves goal B as it was.
  await call('add_task', { tabId: a.tabId, title: 'Only in A' });
  const after = stored(directory);
  assert.deepEqual(after.goals[1], before.goals[1]);
  assert.equal(below(after.goals[0]).at(-1), 'Only in A');

  // A closed goal leaves the list of goals. It is kept for a while.
  await call('close_goal', { tabId: b.tabId });
  assert.deepEqual(stored(directory).goals.map(goal => goal.id), [a.tabId]);
  const [closed] = sql(directory, 'SELECT id, data FROM goals WHERE deleted_at IS NOT NULL');
  assert.deepEqual([closed.id, (JSON.parse(closed.data as string) as GoalNode).title], [b.tabId, 'Goal B']);
});

test('single-file workspaces move into the database, and copying a backup back restores it', async t => {
  const one = goaal(t, { name: 'legacy' });
  const { directory, tool } = one;
  const file = join(directory, 'workspace.json');
  const legacy = { revision: 7, workspace: { tabs: [
    { id: 'tab_one', tree: { id: 'node_one', title: 'Old goal', children: [{ id: 'node_two', title: 'Old task' }] } },
  ] } };
  await writeFile(join(directory, 'workspace.json'), JSON.stringify(legacy));
  assert.equal((await one.read()).workspace.tabs[0].tree.title, 'Old goal');

  await tool('add_task', { tabId: 'tab_one', title: 'New task' });
  assert.equal(JSON.parse(await readFile(file, 'utf8')).format, INDEX_FORMAT);
  const saved = stored(directory);
  assert.equal(saved.revision, 9, 'one for the new IDs, one for the new task');
  assert.deepEqual(below(saved.goals[0]), ['Old task', 'New task']);
  const [backup] = (await readdir(join(directory, 'backups'))).filter(name => name.startsWith('before-shards-'));
  assert.ok(backup, 'the single-file workspace is backed up before the move');

  // Copying a backup over workspace.json restores it.
  await copyFile(join(directory, 'backups', backup, 'workspace.json'), file);
  const restored = await one.read();
  assert.deepEqual(restored.workspace.tabs[0].tree.children!.map(node => node.title), ['Old task']);
  await tool('rename_goal', { tabId: 'tab_one', title: 'Restored' });
  assert.equal(JSON.parse(await readFile(file, 'utf8')).format, INDEX_FORMAT);
  const after = stored(directory);
  assert.ok(after.revision > saved.revision, 'open pages notice the restored goals');
  assert.deepEqual(after.goals.map(goal => [goal.tree.title, below(goal).length]), [['Restored', 1]]);
  // The goals that the backup replaced are in a backup too.
  const texts = await Promise.all((await readdir(join(directory, 'backups'))).filter(name => name.endsWith('.json')).map(name => readFile(join(directory, 'backups', name), 'utf8')));
  assert.ok(texts.some(text => text.includes('New task')));
});

test('a save from an older revision succeeds when only other goals changed', async t => {
  const { read, url: start, call, a, b } = await setup(t);
  const url = `${await start()}/api/workspace`;
  const put = (body: unknown) => fetch(url, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

  const browser = await (await fetch(url)).json() as { revision: number; workspace: Workspace };
  // An agent edits goal B after the browser loaded.
  await call('add_task', { tabId: b.tabId, title: 'Agent task in B' });

  // The browser edits goal A from its older revision.
  const edited = structuredClone(browser.workspace);
  edited.tabs[0].tree.title = 'Goal A renamed in browser';
  const ok = await put({ revision: browser.revision, workspace: edited, changes: { goals: [a.tabId], order: false } });
  assert.equal(ok.status, 200);
  const saved = (await read()).workspace;
  assert.equal(saved.tabs[0].tree.title, 'Goal A renamed in browser');
  assert.ok(saved.tabs[1].tree.children!.some(node => node.title === 'Agent task in B'), 'the agent edit is kept');

  // Editing goal B from the old revision conflicts, as does a save that lists no changes.
  const clash = structuredClone(browser.workspace);
  clash.tabs[1].tree.title = 'Stale B';
  assert.equal((await put({ revision: browser.revision, workspace: clash, changes: { goals: [b.tabId] } })).status, 409);
  assert.equal((await put({ revision: browser.revision, workspace: edited })).status, 409);

  // A goal created elsewhere since the browser loaded is kept, and one deleted elsewhere is not revived.
  const latest = await (await fetch(url)).json() as { revision: number; workspace: Workspace };
  const c = await call('create_goal', { title: 'Goal C from CLI' });
  const renamed = structuredClone(latest.workspace);
  renamed.tabs[0].tree.title = 'Goal A again';
  assert.equal((await put({ revision: latest.revision, workspace: renamed, changes: { goals: [a.tabId] } })).status, 200);
  assert.deepEqual((await read()).workspace.tabs.map(tab => tab.id), [a.tabId, b.tabId, c.tabId]);

  const view = await (await fetch(url)).json() as { revision: number; workspace: Workspace };
  await call('close_goal', { tabId: b.tabId });
  const revived = structuredClone(view.workspace);
  revived.tabs[1].tree.title = 'Edit to a deleted goal';
  assert.equal((await put({ revision: view.revision, workspace: revived, changes: { goals: [b.tabId] } })).status, 409);
  assert.ok(!(await read()).workspace.tabs.some(tab => tab.id === b.tabId));
});

// The page merges its goals with what the server has, comparing them as text.
test('what a page saved comes back the same, so its next change of order is kept', async t => {
  const { api, saved: read, a, b } = await setup(t);
  const { revision, workspace } = await read();
  const sent = structuredClone(workspace);
  // Fields in an order of the page's own.
  sent.tabs[0].tree = { notes: 'Edited', ...sent.tabs[0].tree, children: [{ title: 'One', id: 'node_one', completed: false }, { title: 'Two', id: 'node_two' }] };
  const { body: saved } = await api<{ workspace: Workspace }>('PUT', 'workspace', { revision, workspace: sent, changes: { goals: [a.tabId], order: false } });
  const base = structuredClone(saved.workspace);
  const remote = (await read()).workspace;
  assert.equal(JSON.stringify(remote), JSON.stringify(base));
  const local = structuredClone(base);
  local.tabs.reverse();
  local.tabs[1].tree.children!.reverse();
  const merged = mergeWorkspace(base, local, remote);
  assert.deepEqual(merged.tabs.map(tab => tab.id), [b.tabId, a.tabId]);
  assert.deepEqual(merged.tabs[1].tree.children!.map(node => node.title), ['Two', 'One']);
});

test('the 1.5 MB limit applies to each goal, not the whole workspace', async t => {
  const { read, update, a, b } = await setup(t);
  const big = (prefix: string) => Array.from({ length: 100 }, (_, i) => ({ id: `${prefix}_${i}`, title: 'x'.repeat(10000) }));
  await update(workspace => {
    workspace.tabs[0].tree.children = big('a');
    workspace.tabs[1].tree.children = big('b');
  });
  const { workspace } = await read();
  const sizes = [a, b].map(goal => JSON.stringify(workspace.tabs.find(tab => tab.id === goal.tabId)).length);
  assert.ok(sizes[0] + sizes[1] > 1.5 * 1024 * 1024, 'together the goals are over the limit of one');
  await assert.rejects(update(workspace => {
    workspace.tabs[0].tree.children = [...big('a'), ...big('c')];
  }), /exceeds 1\.5 MB/);
});

test('a missing or broken old goal file stops the move instead of losing the goal', async t => {
  const { directory, tool, read } = goaal(t, { name: 'broken' });
  const file = join(directory, 'workspace.json');
  await writeOldGoals(directory, ['a', 'b'].map(name => ({ id: `tab_${name}`, tree: { id: `node_${name}`, title: name } })));
  const path = join(directory, 'goals', 'tab_b', 'goal.json');
  const index = await readFile(file, 'utf8');
  const good = await readFile(path, 'utf8');
  await writeFile(path, '{broken');
  await assert.rejects(tool('add_task', { tabId: 'tab_a', title: 'Blocked' }), /Invalid goal file/);
  await unlink(path);
  await assert.rejects(read(), /Missing goal file/);
  assert.equal(await readFile(file, 'utf8'), index);
  assert.ok(!existsSync(join(directory, 'shard_0.db')));
  // With the file back, the move goes on.
  await writeFile(path, good);
  assert.deepEqual((await read()).workspace.tabs.map(tab => tab.tree.title), ['a', 'b']);
});

for (const name of ['control.db', 'shard_0.db']) test(`a missing or broken ${name} stops saves instead of starting empty`, async t => {
  const one = await setup(t);
  const { directory, call, a } = one;
  await one.read();
  const saved = await readFile(join(directory, name)).then(async () => { await one.stop(); return readFile(join(directory, name)); });
  await one.read();
  for (const end of ['', '-wal', '-shm']) await rm(join(directory, name + end), { force: true });
  // Also in a new process, where nothing is open yet.
  for (const restart of [false, true]) {
    if (restart) await one.stop();
    await assert.rejects(call('list_goals'), /Missing database/);
    await assert.rejects(call('add_task', { tabId: a.tabId, title: 'Blocked' }), /Missing database/);
  }
  assert.ok(!existsSync(join(directory, name)), 'no empty database is made');
  await writeFile(join(directory, name), 'not a database, '.repeat(400));
  await assert.rejects(call('add_task', { tabId: a.tabId, title: 'Blocked' }));
  assert.match(await readFile(join(directory, name), 'utf8'), /^not a database/);
  // With a good copy in its place, the same server goes on.
  await rm(join(directory, name));
  // A copy starts as an empty file. That must not become a new database, under the copy that follows.
  await writeFile(join(directory, name), '');
  await assert.rejects(call('list_goals'), /Missing database/);
  assert.equal((await readFile(join(directory, name))).length, 0);
  await writeFile(join(directory, name), saved);
  assert.equal((await one.read()).workspace.tabs.length, 2);
});

test('one goal file can be imported as a new goal', async t => {
  const { read, call, a } = await setup(t);
  await call('add_task', { tabId: a.tabId, title: 'Shared task' });
  // As goal.json holds it in the folders of Goaal 1.4 or older.
  const tab = (await read()).workspace.tabs.find(saved => saved.id === a.tabId)!;
  const shared: GoalFile = JSON.parse(JSON.stringify({ format: GOAL_FORMAT, ...tab }));
  const result = await call('import_workspace', { data: shared, mode: 'append_tab' });
  const added = (await read()).workspace.tabs.find(tab => tab.id === result.importedTabIds[0])!;
  assert.equal(added.tree.title, 'Goal A');
  assert.notEqual(added.tree.id, shared.tree.id);
  assert.ok(added.tree.children!.some(node => node.title === 'Shared task'));
});

test('links in an imported shared goal follow the copy, including old local numbers', async t => {
  const { read, update, call, a } = await setup(t);
  const { added } = await call('add_task', { tabId: a.tabId, title: 'Plan' });
  await update(({ tabs }) => { tabs.find(tab => tab.id === a.tabId)!.tree.sharedIds = true; });
  const original = (await read()).workspace.tabs.find(tab => tab.id === a.tabId)!.tree;
  const sharedId = original.children!.find(node => node.id === added.id)!.shortId!;
  original.notes = `[plan](#${sharedId}) [before](#${added.shortId}) [full](#${added.id})`;
  const result = await call('import_workspace', { data: original, mode: 'append_tab' });
  const copy = (await read()).workspace.tabs.find(tab => tab.id === result.importedTabIds[0])!.tree;
  const child = copy.children!.find(node => node.title === 'Plan')!;
  assert.notEqual(child.id, added.id);
  assert.match(child.shortId!, /^gl_[a-z]{3}\d+$/);
  assert.notEqual(child.shortId, added.shortId);
  assert.equal(copy.notes, `[plan](#${child.shortId}) [before](#${child.shortId}) [full](#${child.shortId})`);
});
