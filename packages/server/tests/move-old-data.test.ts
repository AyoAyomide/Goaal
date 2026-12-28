// The first start after an update: what Goaal 2.0 or older saved moves into the control and shard databases. All of
// it is there afterwards, and a move that fails or stops changes nothing.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { cp, mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { folder, goaal, sql } from './program.ts';
import type { Goaal } from './program.ts';
import { chatRows, readJson, writeGoaal20, writeOldChats, writeOldGoals } from './old-goals.ts';
import { snapshotOf } from './old-snapshot.ts';
import type { GoalNode, Tab } from '../src/shared/types.ts';

const oldFiles = ['goaal.db', 'goaal.db-wal', 'goaal.db-shm', 'goals', 'deleted', 'chats.json', 'attachments'];
const backupsOf = async (directory: string): Promise<string[]> => (await readdir(join(directory, 'backups')).catch(() => [])).filter(name => name.startsWith('before-shards-'));
const newFiles = (directory: string): string[] => ['control.db', 'shard_0.db'].filter(name => existsSync(join(directory, name)));

function checkClean(directory: string, name?: string): void {
  for (const file of oldFiles) assert.ok(!existsSync(join(directory, file)), `${file} is gone ${name ?? ''}`);
}

for (const shards of ['1', '2']) {
  test(`everything that Goaal 2.0 saved is there after the update, with ${shards} shard${shards === '1' ? '' : 's'}`, async t => {
    const directory = folder(t, 'old');
    const { answers } = await writeGoaal20(directory);
    const one = goaal(t, { directory, env: { GOAAL_SHARDS: shards } });
    const after = await snapshotOf(one);
    // As text: the web app compares goals as text.
    assert.equal(JSON.stringify(after.workspace), JSON.stringify(answers.workspace));
    assert.deepEqual(after, answers);
    checkClean(directory);
    assert.deepEqual(newFiles(directory), ['control.db', 'shard_0.db']);

    // Nothing is left to do the next time.
    const rows = chatRows(directory);
    await one.stop();
    assert.deepEqual(await snapshotOf(one), answers);
    assert.equal(chatRows(directory), rows);
    assert.equal((await backupsOf(directory)).length, 1);

    // And everything can go on from there.
    const [goal] = after.workspace.tabs;
    await one.tool('add_task', { tabId: goal!.id, title: 'After the update' });
    assert.equal((await one.read()).workspace.tabs[0]!.tree.children!.at(-1)!.title, 'After the update');
  });
}

test('the backup is the old data folder, and copying it back lets Goaal move it again', async t => {
  const directory = folder(t, 'old');
  const { answers } = await writeGoaal20(directory);
  const one = goaal(t, { directory });
  await one.tool('list_goals');
  await one.stop();
  const backup = join(directory, 'backups', (await backupsOf(directory))[0]!);
  assert.deepEqual((await readdir(backup)).sort(), ['attachments', 'deleted', 'goaal.db', 'workspace.json']);

  const again = folder(t, 'again');
  await cp(backup, again, { recursive: true });
  assert.deepEqual(await snapshotOf(goaal(t, { directory: again })), answers);
});

test('a deleted goal keeps its chats, and they are kept for 30 days from the move', async t => {
  const directory = folder(t, 'old');
  await writeGoaal20(directory);
  const one = goaal(t, { directory });
  const { threads } = await one.tool<{ threads: { deleted?: boolean; taskId: string }[] }>('goaal_chat_list_threads');
  const gone = threads.filter(thread => thread.deleted);
  assert.equal(gone.length, 1);
  assert.ok((await one.tool('goaal_chat_get_thread', { taskId: gone[0]!.taskId })).thread.messages.length > 0);
  const [{ deleted_at: at }] = one.sql('SELECT deleted_at FROM goals WHERE deleted_at IS NOT NULL') as { deleted_at: number }[];
  assert.ok(Math.abs(Date.now() - at!) < 60_000);
});

test('a move that fails leaves goaal.db as it was, and fills no disk with backups', async t => {
  const directory = folder(t, 'old');
  const { answers } = await writeGoaal20(directory);
  const path = join(directory, 'goaal.db');
  // A goal without its own task.
  const change = (text: string) => { const database = new DatabaseSync(path); try { database.exec(text); } finally { database.close(); } };
  change("PRAGMA foreign_keys = OFF; CREATE TABLE kept AS SELECT * FROM tasks; DELETE FROM tasks WHERE parent_id IS NULL");
  const one = goaal(t, { directory });
  for (let attempt = 0; attempt < 2; attempt++) await assert.rejects(one.tool('list_goals'), /Could not move your goals.*Nothing was changed/s);
  assert.deepEqual(await backupsOf(directory), []);
  assert.ok(existsSync(path));
  assert.equal((await readJson<{ version: number }>(join(directory, 'workspace.json'))).version, 3);
  assert.deepEqual(await readdir(join(directory, 'files')).catch(() => []), []);

  // Once it is repaired, the next start moves it.
  await one.stop();
  change('PRAGMA foreign_keys = OFF; DELETE FROM tasks; INSERT INTO tasks SELECT * FROM kept; DROP TABLE kept');
  assert.deepEqual(await snapshotOf(one), answers);
});

test('the move finishes when several commands start at once, or after stopping at any point', async t => {
  const pristine = folder(t, 'pristine');
  const { answers } = await writeGoaal20(pristine);
  const moved = folder(t, 'moved');
  await cp(pristine, moved, { recursive: true });
  const first = goaal(t, { directory: moved });
  await Promise.all(Array.from({ length: 5 }, () => first.cli('chat', 'list')));
  assert.deepEqual(await snapshotOf(first), answers);
  await first.stop();

  const copy = (directory: string, ...names: string[]) => Promise.all(names.map(name => cp(join(moved, name), join(directory, name), { recursive: true })));
  const change = (directory: string, name: string, text: string) => { const database = new DatabaseSync(join(directory, name)); try { database.exec(text); } finally { database.close(); } };
  // What a move writes down before it copies anything.
  const noted = async (directory: string) => writeFile(join(directory, 'moving.json'), JSON.stringify({ workspaceId: (await readdir(join(directory, 'files')))[0], shardId: 'shard_0' }));
  // Each case is a state the folder can be in if the computer stops part-way.
  const cases: Record<string, (directory: string) => Promise<unknown>> = {
    'a backup half made': directory => mkdir(join(directory, 'backups', 'before-shards-2026.partial'), { recursive: true }),
    'images copied, and nothing else': async directory => { await copy(directory, 'files'); await noted(directory); },
    'in the shard, not switched to': async directory => {
      await copy(directory, 'files', 'control.db', 'shard_0.db');
      change(directory, 'control.db', 'PRAGMA foreign_keys = ON; DELETE FROM members; DELETE FROM workspaces; DELETE FROM sign_ins; DELETE FROM users');
      await noted(directory);
    },
    'switched to, old files left': async directory => { await copy(directory, 'files', 'control.db', 'shard_0.db'); await noted(directory); },
    'marked, old files left': directory => copy(directory, 'files', 'control.db', 'shard_0.db', 'workspace.json'),
  };
  for (const [name, prepare] of Object.entries(cases)) {
    const directory = folder(t, 'case');
    await cp(pristine, directory, { recursive: true });
    await prepare(directory);
    assert.deepEqual(await snapshotOf(goaal(t, { directory })), answers, name);
    checkClean(directory, name);
    assert.deepEqual(sql(directory, 'SELECT count(*) AS count FROM shard_workspaces'), [{ count: 1 }], name);
    assert.equal((await readdir(join(directory, 'files'))).length, 1, name);
    assert.ok(!existsSync(join(directory, 'moving.json')), name);
  }
});

test('a goal that is too big now still opens, and can only be made smaller', async t => {
  const directory = folder(t, 'old');
  const children = Array.from({ length: 200 }, (_, index) => ({ id: `node_${index}`, title: 'x'.repeat(10000) }));
  await writeOldGoals(directory, [{ id: 'tab_big', tree: { id: 'node_big', title: 'Big goal', children } as unknown as GoalNode }]);
  const one = goaal(t, { directory });
  const { out, err } = await one.run(['start', '--no-open']);
  assert.match(out + err + await readFile(join(directory, 'preview.log'), 'utf8'), /"Big goal" is 1\.9 MB\. The most is 1\.5 MB now/);
  assert.equal((await one.read()).workspace.tabs[0]!.tree.children!.length, 200);
  await assert.rejects(one.tool('add_task', { tabId: 'tab_big', title: 'One more' }), /exceeds 1\.5 MB/);
  // Still too big, but smaller than it was.
  await one.tool('delete_node', { nodeId: 'node_0' });
  await one.update(workspace => { workspace.tabs[0]!.tree.children!.splice(0, 100); });
  await one.tool('add_task', { tabId: 'tab_big', title: 'One more' });
});

test('more goals and images than a signed-in person may have are no problem without sign-in', async t => {
  const directory = folder(t, 'old');
  await writeOldGoals(directory, Array.from({ length: 120 }, (_, index) => ({ id: `tab_${index}`, tree: { id: `node_${index}`, title: `Goal ${index}`, children: [] } as unknown as GoalNode })));
  const one = goaal(t, { directory });
  await one.tool('create_goal', { title: 'One more' });
  assert.equal((await one.read()).workspace.tabs.length, 121);
});

test('chats, skills, history and deleted goals of Goaal 1.4 move over, and nothing is missing', async t => {
  const from = goaal(t, { name: 'from' });
  const kept = await from.tool('create_goal', { title: 'Kept' });
  const gone = await from.tool('create_goal', { title: 'Gone' });
  for (const { rootId } of [kept, gone]) await from.tool('goaal_chat_create_thread', { taskId: rootId, userId: 'sam', request: 'Work together.', acceptanceCriteria: ['Done'] });
  await from.tool('goaal_chat_claim_task', { taskId: kept.rootId, expectedRevision: 1, providerHandle: 'claude', agentName: 'max', skills: ['code'] });
  const threadOf = async (one: Goaal, taskId: string) => (await one.tool('goaal_chat_get_thread', { taskId, limit: 100 })).thread;
  const threads = { kept: await threadOf(from, kept.rootId), gone: await threadOf(from, gone.rootId) };
  const { tabs } = (await from.read()).workspace;
  const team = { format: 'goaal-team', version: 1, goalId: kept.tabId, revision: 4, agents: [], tasks: [{ taskId: kept.rootId, needs: ['code'], nextAgent: null, updatedAt: '2026-12-01T10:00:00.000Z' }], onCall: [] };
  const shared = { format: 'goaal-shared-chats', version: 1, goalId: kept.tabId, revision: 3, members: [{ id: 'ben', name: 'Ben' }], tasks: [] };

  const directory = folder(t, 'old');
  await writeOldGoals(directory, tabs.filter((tab: Tab) => tab.id === kept.tabId));
  const place = join(directory, 'goals', kept.tabId);
  await writeOldChats(place, kept.tabId, [threads.kept]);
  await writeFile(join(place, 'team.json'), JSON.stringify(team));
  await writeFile(join(place, 'shared-chats.json'), JSON.stringify(shared));
  await writeOldChats(join(directory, 'deleted', gone.tabId), gone.tabId, [threads.gone]);
  await writeFile(join(directory, 'deleted', gone.tabId, 'goal.json'), JSON.stringify({ format: 'goaal-goal', ...tabs.find((tab: Tab) => tab.id === gone.tabId) }));

  const one = goaal(t, { directory });
  assert.deepEqual(await threadOf(one, kept.rootId), threads.kept);
  assert.deepEqual(await threadOf(one, gone.rootId), threads.gone);
  const [row] = one.sql('SELECT team, shared FROM goal_chats WHERE goal_id = ?', kept.tabId);
  assert.deepEqual(JSON.parse(row!.team as string).tasks, team.tasks);
  assert.deepEqual(JSON.parse(row!.shared as string).members, shared.members);
  checkClean(directory);
});
