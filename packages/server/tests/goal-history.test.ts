import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { goaal, sql } from './program.ts';
import { existsSync } from 'node:fs';
import { mkdir, readdir, utimes, writeFile } from 'node:fs/promises';
import { gzipSync } from 'node:zlib';
import { join } from 'node:path';
import { writeOldGoals } from './old-goals.ts';
import { goalChanges } from '../../app/src/app/goal-history.ts';
import { resolveNodeId } from '../src/shared/short-ids.ts';
import type { GoalNode, Workspace } from '../src/shared/types.ts';

const KEPT_VERSIONS = 20;
const MAX_BYTES = 5 * 1024 * 1024;
interface History { versions?: { id: string; title: string; savedAt: string; tasks: number }[]; tree?: GoalNode }

function computer(t: TestContext, env: Record<string, string> = {}) {
  const one = goaal(t, { name: 'versions', env });
  return {
    ...one,
    async goalHistory(goalId: string, version?: string): Promise<History | null> {
      const { status, body } = await one.api<History>('GET', `goal-history?${new URLSearchParams({ goalId, ...(version ? { version } : {}) })}`);
      return status === 200 ? body : null;
    },
    async restoreGoal(goalId: string, version: string, revision: number): Promise<{ workspace: Workspace } | null> {
      const { status, body } = await one.api<{ workspace: Workspace }>('PUT', 'workspace', { revision, restore: { goalId, version } });
      return status === 200 ? body : null;
    },
  };
}

async function setup(t: TestContext) {
  const repository = computer(t);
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
  await repository.stop();
  const restarted = repository;
  const history = await restarted.goalHistory('tab_one');
  assert.equal(history?.versions?.length, 1);
  const item = history!.versions![0];
  assert.equal(item.tasks, 1);
  assert.ok(Date.parse(item.savedAt));
  assert.equal(await restarted.goalHistory('tab_one', '../tab_two'), null);
  assert.equal(await restarted.goalHistory('tab_two', item.id), null);
  const preview = await restarted.goalHistory('tab_one', item.id);
  assert.equal(preview?.tree?.children?.[0].notes, 'Original notes');
  const [first, second] = (await restarted.saved()).workspace.tabs.map(tab => tab.tree.shortId);
  assert.equal(preview?.tree?.shortId, first);
  assert.equal(preview?.tree?.children?.[0].shortId, `${first}1`);
  assert.equal((await restarted.saved()).workspace.tabs[1].tree.children![0].shortId, `${second}1`);
  assert.equal((await restarted.saved()).workspace.tabs[0].tree.notes, '');
  const { revision } = await restarted.saved();
  const restores = await Promise.all([
    restarted.restoreGoal('tab_one', item.id, revision),
    repository.restoreGoal('tab_one', item.id, revision),
  ]);
  assert.equal(restores.filter(Boolean).length, 1, 'only the first restore can use the preview');
  const saved = (await restarted.saved()).workspace;
  assert.deepEqual(saved.tabs[0].tree, preview?.tree);
  assert.equal(saved.tabs[1].tree.children![0].shortId, `${second}1`);
  assert.equal(resolveNodeId(saved, 'id_3'), 'node_x', 'the ID from before still finds the task');
  const undo = (await restarted.goalHistory('tab_one'))!.versions![0];
  assert.notEqual(undo.id, item.id);
  assert.equal((await restarted.restoreGoal('tab_one', undo.id, revision + 1))!.workspace.tabs[0].tree.notes, '');
});

test('only the newest 20 saves remain, other goals do not get duplicate versions', async t => {
  const repository = await setup(t);
  for (let i = 0; i < KEPT_VERSIONS + 2; i++) {
    await repository.update(ws => { ws.tabs[0].tree.title = 'Edit ' + i; });
  }
  const entries = (await repository.goalHistory('tab_one'))!.versions!;
  assert.equal(entries.length, KEPT_VERSIONS);
  assert.equal(entries[0].title, `Edit ${KEPT_VERSIONS}`);
  assert.equal(entries.at(-1)!.title, 'Edit 1');
  assert.deepEqual(sql(repository.directory, 'SELECT count(*) AS count FROM versions'), [{ count: KEPT_VERSIONS }], 'older ones are gone');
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

test('versions from Goaal 1.4 or older move over, also with a damaged list or a damaged version, up to the number to keep', async t => {
  const expected = { none: ['Third', 'Second', 'First'], list: ['Third', 'Second', 'First'], version: ['Third', 'First'], 'too many': ['Third', 'Second'] };
  for (const [damage, left] of Object.entries(expected)) {
    const repository = computer(t, damage === 'too many' ? { GOAAL_MAX_VERSIONS: '2' } : {});
    const { directory } = repository;
    const goal = (title: string) => ({ id: 'tab_one', tree: { id: 'node_a', title, children: [{ id: 'node_x', title: 'Task' }] } });
    await writeOldGoals(directory, [goal('Now')]);
    const folder = join(directory, 'goals', 'tab_one', 'versions');
    await mkdir(folder);
    const titles = ['First', 'Second', 'Third'];
    for (const [index, title] of titles.entries()) {
      const file = join(folder, `version_${index}.json.gz`);
      await writeFile(file, gzipSync(JSON.stringify(goal(title))));
      await utimes(file, new Date(2026, 0, index + 1), new Date(2026, 0, index + 1));
    }
    const list = titles.map((title, index) => ({ id: `version_${index}`, title, savedAt: '2026-01-01T00:00:00.000Z', tasks: 1, images: [] })).reverse();
    await writeFile(join(folder, 'index.json'), damage === 'list' ? '[{"id":"cut' : JSON.stringify(list));
    if (damage === 'version') await writeFile(join(folder, 'version_1.json.gz'), 'broken');
    const { err } = await repository.run(['list']);
    const { versions } = (await repository.goalHistory('tab_one'))!;
    assert.deepEqual(versions!.map(version => version.title), left, damage);
    assert.equal(err.trim() ? err.trim().split('\n').length : 0, damage === 'version' ? 1 : 0, err);
    assert.equal((await repository.goalHistory('tab_one', 'version_0'))?.tree?.title, left.includes('First') ? 'First' : undefined);
    const [backup] = (await readdir(join(directory, 'backups'))).filter(name => name.startsWith('before-'));
    assert.equal((await readdir(join(directory, 'backups', backup, 'goals', 'tab_one', 'versions'))).length, 4, 'all files are in the backup');
    assert.ok(!existsSync(join(directory, 'goals')));
  }
});

test('folding a branch is saved but adds no version', async t => {
  const repository = await setup(t);
  await repository.update(ws => { ws.tabs[0].tree.collapsed = true; });
  assert.equal((await repository.saved()).workspace.tabs[0].tree.collapsed, true);
  assert.deepEqual((await repository.goalHistory('tab_one'))!.versions, []);
  await repository.update(ws => { ws.tabs[0].tree.collapsed = false; ws.tabs[0].tree.title = 'Edited'; });
  assert.equal((await repository.goalHistory('tab_one'))!.versions!.length, 1);
});

test('a page that still sends IDs from before does not make new revisions', async t => {
  const repository = await setup(t);
  await repository.update(ws => { ws.tabs[0].tree.sharedIds = true; });
  const { revision, workspace } = await repository.saved();
  const old = structuredClone(workspace);
  const { code, formerIds, ...root } = old.tabs[0].tree;
  const { number, formerIds: before, ...child } = root.children![0];
  old.tabs[0].tree = { ...root, shortId: 'id_1', children: [{ ...child, shortId: 'id_3' }] };
  const result = await repository.api('PUT', 'workspace', { revision, workspace: old, changes: { goals: ['tab_one'], order: false } });
  assert.equal(result.status, 200);
  assert.equal(result.body.revision, revision);
  assert.deepEqual(result.body.workspace, workspace);
  assert.equal((await repository.saved()).revision, revision);
});

test('a goal with no room for its IDs does not lock the other goals', async t => {
  const repository = await setup(t);
  const { directory } = repository;
  await repository.stop();
  const tree: GoalNode = { id: 'node_a', title: 'First', shortId: 'id_1', children: Array.from({ length: 300 }, (_, i) => ({ id: `node_f${i}`, title: 'Task', shortId: `id_${i + 10}`, notes: '' })) };
  const text = () => JSON.stringify({ format: 'goaal-goal', id: 'tab_one', tree }, null, 2) + '\n';
  let room = MAX_BYTES - text().length - 100;
  for (const node of tree.children!) { const size = Math.min(room, 20000); node.notes = 'x'.repeat(size); room -= size; }
  await writeOldGoals(directory, [{ id: 'tab_one', tree }, { id: 'tab_two', tree: { id: 'node_b', title: 'Second' } }]);
  await writeFile(join(directory, 'shares.json'), JSON.stringify({ shares: [{ tabId: 'tab_one' }, { tabId: 'tab_two' }] }));
  const { err } = await repository.run(['list']);
  const { workspace } = await repository.saved();
  assert.match(workspace.tabs[0].tree.shortId!, /^gl_[a-z]{3}$/);
  assert.equal(workspace.tabs[1].tree.sharedIds, true, 'the other shared goal is upgraded');
  await repository.update(ws => { ws.tabs[1].tree.title = 'Still works'; });
  await repository.update(ws => { ws.tabs[0].tree.children!.splice(0, 5); });
  assert.equal((await repository.saved()).workspace.tabs[1].tree.title, 'Still works');
  assert.equal((await repository.saved()).workspace.tabs[0].tree.children!.length, 295, 'with room again, it can be saved');
  assert.equal(err.trim().split('\n').length, 1, err);
});
