import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { writeOldGoals } from './old-goals.ts';
import { createWorkspaceRepository, MAX_BYTES } from '../src/models/workspace-repository.ts';
import { KEPT_VERSIONS } from '../src/models/goal-history.ts';
import { goalChanges } from '../../app/src/app/goal-history.ts';
import { resolveNodeId } from '../src/shared/short-ids.ts';
import type { GoalNode } from '../src/shared/types.ts';

async function setup(t: TestContext) {
  const directory = await mkdtemp(join(tmpdir(), 'goaal-versions-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const repository = createWorkspaceRepository(directory);
  await repository.update(ws => ws.tabs.push(
    { id: 'tab_one', tree: { id: 'node_a', title: 'First', shortId: 'id_1', notes: '[Details](#id_3)', children: [
      { id: 'node_x', title: 'Details', shortId: 'id_3', notes: 'Original notes', completed: true },
    ] } },
    { id: 'tab_two', tree: { id: 'node_b', title: 'Other', shortId: 'id_2' } },
  ));
  return repository;
}

test('versions survive restart, ignore no-op saves and protect reused short IDs and links', async t => {
  const repository = await setup(t);
  await repository.update(ws => {
    ws.tabs[0].tree.children = [];
    ws.tabs[0].tree.notes = '';
    ws.tabs[1].tree.children = [{ id: 'node_y', title: 'Reused ID' }];
  });
  await repository.update(() => {});
  const restarted = createWorkspaceRepository(repository.directory);
  const history = await restarted.goalHistory('tab_one');
  assert.equal(history?.versions?.length, 1);
  const item = history!.versions![0];
  assert.equal(item.tasks, 1);
  assert.ok(Date.parse(item.savedAt));
  assert.equal(await restarted.goalHistory('tab_one', '../tab_two'), null);
  assert.equal(await restarted.goalHistory('tab_two', item.id), null);
  const preview = await restarted.goalHistory('tab_one', item.id);
  assert.equal(preview?.tree?.children?.[0].notes, 'Original notes');
  const [first, second] = (await restarted.read()).workspace!.tabs.map(tab => tab.tree.shortId);
  assert.equal(preview?.tree?.shortId, first);
  assert.equal(preview?.tree?.children?.[0].shortId, `${first}1`);
  assert.equal((await restarted.read()).workspace!.tabs[1].tree.children![0].shortId, `${second}1`);
  assert.equal((await restarted.read()).workspace!.tabs[0].tree.notes, '');
  const { revision } = await restarted.read();
  const restores = await Promise.all([
    restarted.restoreGoal('tab_one', item.id, revision),
    repository.restoreGoal('tab_one', item.id, revision),
  ]);
  assert.equal(restores.filter(Boolean).length, 1, 'only the first restore can use the preview');
  const saved = (await restarted.read()).workspace!;
  assert.deepEqual(saved.tabs[0].tree, preview?.tree);
  assert.equal(saved.tabs[1].tree.children![0].shortId, `${second}1`);
  assert.equal(resolveNodeId(saved, 'id_3'), 'node_x', 'the ID from before still finds the task');
  const undo = (await restarted.goalHistory('tab_one'))!.versions![0];
  assert.notEqual(undo.id, item.id);
  assert.equal((await restarted.restoreGoal('tab_one', undo.id, revision + 1))!.workspace.tabs[0].tree.notes, '');
});

test('only the newest 100 saves remain, other goals do not get duplicate versions', async t => {
  const repository = await setup(t);
  for (let i = 0; i < KEPT_VERSIONS + 2; i++) {
    await repository.update(ws => { ws.tabs[0].tree.title = 'Edit ' + i; });
  }
  const entries = (await repository.goalHistory('tab_one'))!.versions!;
  assert.equal(entries.length, KEPT_VERSIONS);
  assert.equal(entries[0].title, 'Edit 100');
  assert.equal(entries.at(-1)!.title, 'Edit 1');
  assert.equal((await readdir(join(repository.goalsDirectory, 'tab_one', 'versions'))).length, KEPT_VERSIONS + 1);
  assert.deepEqual((await repository.goalHistory('tab_two'))!.versions, []);
});

test('the preview distinguishes moves, edits, deleted branches and inserted siblings', () => {
  const node = (id: string, children: GoalNode[] = []): GoalNode => ({ id, title: id, children });
  const now = node('root', [node('Added'), node('Keep'), node('A', [node('Moved')]), node('B')]);
  const old = node('root', [node('Keep'), node('A'), node('B', [node('Moved')]), node('Deleted', [node('Nested')])]);
  now.notes = 'New notes';
  old.deadline = '2027-01-15';
  const changes = goalChanges(now, old);
  assert.deepEqual(changes.map(c => [c.id, c.kind]), [
    ['root', 'Edit'], ['Moved', 'Move'], ['Deleted', 'Bring back'], ['Nested', 'Bring back'], ['Added', 'Remove'],
  ]);
  assert.deepEqual(changes[1].details[0], { label: 'Location', before: 'A · #1', after: 'B · #1' });
  assert.deepEqual(changes[0].details.map(c => c.label), ['Notes', 'Deadline']);
});

test('a damaged history index does not stop saves, and the versions come back', async t => {
  const repository = await setup(t);
  await repository.update(ws => { ws.tabs[0].tree.title = 'Second'; });
  const index = join(repository.goalsDirectory, 'tab_one', 'versions', 'index.json');
  for (const damaged of ['[{"id":"cut', '[null]', '{}']) {
    await writeFile(index, damaged);
    assert.ok((await repository.goalHistory('tab_one'))!.versions!.some(version => version.title === 'First'));
  }
  await repository.update(ws => { ws.tabs[0].tree.title = 'Third'; });
  assert.equal((await repository.read()).workspace!.tabs[0].tree.title, 'Third');
  assert.deepEqual((await repository.goalHistory('tab_one'))!.versions!.map(version => version.title).sort(), ['First', 'Second']);
  // Even a history folder that can't be written does not stop a save.
  await rm(index);
  await mkdir(index);
  t.mock.method(console, 'error', () => {});
  await repository.update(ws => { ws.tabs[0].tree.title = 'Fourth'; });
  assert.equal((await repository.read()).workspace!.tabs[0].tree.title, 'Fourth');
});

test('folding a branch is saved but adds no version', async t => {
  const repository = await setup(t);
  await repository.update(ws => { ws.tabs[0].tree.collapsed = true; });
  assert.equal((await repository.read()).workspace!.tabs[0].tree.collapsed, true);
  assert.deepEqual((await repository.goalHistory('tab_one'))!.versions, []);
  await repository.update(ws => { ws.tabs[0].tree.collapsed = false; ws.tabs[0].tree.title = 'Edited'; });
  assert.equal((await repository.goalHistory('tab_one'))!.versions!.length, 1);
});

test('a page that still sends IDs from before does not make new revisions', async t => {
  const repository = await setup(t);
  await repository.enableSharedIds('tab_one');
  const { revision, workspace } = await repository.read();
  const old = structuredClone(workspace!);
  const { code, formerIds, ...root } = old.tabs[0].tree;
  const { number, formerIds: before, ...child } = root.children![0];
  old.tabs[0].tree = { ...root, shortId: 'id_1', children: [{ ...child, shortId: 'id_3' }] };
  const result = await repository.compareAndSwap(revision, old, { goals: ['tab_one'], order: false });
  assert.equal(result.conflict, false);
  assert.equal(result.saved.revision, revision);
  assert.deepEqual(result.saved.workspace, workspace);
  assert.equal((await repository.read()).revision, revision);
});

test('a goal with no room for its IDs does not lock the other goals', async t => {
  const { directory } = await setup(t);
  const tree: GoalNode = { id: 'node_a', title: 'First', shortId: 'id_1', children: Array.from({ length: 300 }, (_, i) => ({ id: `node_f${i}`, title: 'Task', shortId: `id_${i + 10}`, notes: '' })) };
  const text = () => JSON.stringify({ format: 'goaal-goal', id: 'tab_one', tree }, null, 2) + '\n';
  let room = MAX_BYTES - text().length - 100;
  for (const node of tree.children!) { const size = Math.min(room, 20000); node.notes = 'x'.repeat(size); room -= size; }
  await writeOldGoals(directory, [{ id: 'tab_one', tree }, { id: 'tab_two', tree: { id: 'node_b', title: 'Second' } }]);
  await writeFile(join(directory, 'shares.json'), JSON.stringify({ shares: [{ tabId: 'tab_one' }, { tabId: 'tab_two' }] }));
  const errors = t.mock.method(console, 'error', () => {});
  const repository = createWorkspaceRepository(directory);
  const { workspace } = await repository.read();
  assert.match(workspace!.tabs[0].tree.shortId!, /^gl_[a-z]{3}$/);
  assert.equal(workspace!.tabs[1].tree.sharedIds, true, 'the other shared goal is upgraded');
  await repository.update(ws => { ws.tabs[1].tree.title = 'Still works'; });
  await repository.update(ws => { ws.tabs[0].tree.children!.splice(0, 5); });
  assert.equal((await repository.read()).workspace!.tabs[1].tree.title, 'Still works');
  assert.equal((await repository.read()).workspace!.tabs[0].tree.children!.length, 295, 'with room again, it can be saved');
  assert.equal(errors.mock.callCount(), 1, 'tried once');
});
