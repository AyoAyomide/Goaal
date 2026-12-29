// The first start after an update: what Goaal 2.0 or older saved moves into the control and shard databases. All of
// it is there afterwards, and a move that fails or stops changes nothing.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { folder, goaal } from './program.ts';
import type { Goaal } from './program.ts';
import { chatRows, readJson, writeGoaal20, writeOldChats, writeOldGoals } from './old-goals.ts';
import { snapshotOf } from './old-snapshot.ts';
import type { Tab } from '../src/shared/types.ts';

const oldFiles = ['goaal.db', 'goaal.db-wal', 'goaal.db-shm', 'goals', 'deleted', 'chats.json', 'attachments'];
const backupsOf = async (directory: string): Promise<string[]> => (await readdir(join(directory, 'backups')).catch(() => [])).filter(name => name.startsWith('before-shards-'));
const newFiles = (directory: string): string[] => ['control.db', 'shard_0.db'].filter(name => existsSync(join(directory, name)));

function checkClean(directory: string, name?: string): void {
  for (const file of oldFiles) assert.ok(!existsSync(join(directory, file)), `${file} is gone ${name ?? ''}`);
}

test('everything that Goaal 2.0 saved is there after the update', async t => {
  const directory = folder(t, 'old');
  const { answers } = await writeGoaal20(directory);
  const one = goaal(t, { directory });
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
