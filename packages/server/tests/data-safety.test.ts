// Nothing the user made may disappear without a copy: restored backups, an unreadable folder, and
// the move from Goaal 1.4 or older.
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { folder, goaal } from './program.ts';
import type { ChatThread } from '../src/models/chat-schema.ts';
import { chmod, cp, mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { sql, writeOldChats, writeOldGoals } from './old-goals.ts';

async function fixture(t: TestContext) {
  const one = goaal(t, { name: 'safety' });
  const { directory, tool } = one;
  const goal = (title: string) => tool<{ tabId: string; rootId: string }>('create_goal', { title });
  const chat = (taskId: string) => tool('goaal_chat_create_thread', { taskId, userId: 'sam', request: `Work on ${taskId}`, acceptanceCriteria: ['Done'] });
  const thread = async (taskId: string) => (await tool<{ thread: ChatThread }>('goaal_chat_get_thread', { taskId })).thread;
  const messages = (goalId: string) => sql(directory, 'SELECT body FROM messages WHERE goal_id = ?', goalId).length;
  return { ...one, goal, chat, thread, messages };
}

test('restoring an older backup keeps the goals, chats and history that are not in it', async t => {
  const f = await fixture(t);
  await f.goal('Old');
  const saved = await f.read();
  const newer = await f.goal('Newer');
  await f.chat(newer.rootId);
  await f.tool('rename_goal', { tabId: newer.tabId, title: 'Newer still' });
  const versions = () => sql(f.directory, 'SELECT id FROM versions WHERE goal_id = ?', newer.tabId).length;
  assert.equal(versions(), 1);

  await writeFile(join(f.directory, 'workspace.json'), JSON.stringify(saved));
  await f.goal('After the restore');
  assert.equal((await f.read()).workspace.tabs.length, 2);
  const kept = JSON.parse(await readFile(join(f.directory, 'deleted', newer.tabId, 'goal.json'), 'utf8'));
  assert.equal(kept.tree.title, 'Newer still');
  assert.equal(f.messages(newer.tabId), 1);
  assert.equal(versions(), 1);
});

test('the first save of a day copies the whole database, and only the newest seven copies stay', async t => {
  const f = await fixture(t);
  const { tabId, rootId } = await f.goal('Before');
  await f.chat(rootId);
  const backups = join(f.directory, 'backups');
  await mkdir(backups, { recursive: true });
  for (let day = 1; day <= 8; day++) await writeFile(join(backups, `goaal-2020-01-0${day}.db`), 'old');
  await f.tool('rename_goal', { tabId, title: 'After' });
  await f.tool('rename_goal', { tabId, title: 'Later' });
  const copies = (await readdir(backups)).filter(name => name.endsWith('.db')).sort();
  assert.equal(copies.length, 7);
  assert.ok(!(await readdir(backups)).some(name => name.endsWith('.tmp')));
  // The copy opens on its own, with the goals and chats from before the save.
  const restored = folder(t, 'restored');
  await cp(join(backups, copies.at(-1)!), join(restored, 'goaal.db'));
  const copy = goaal(t, { directory: restored });
  assert.equal((await copy.read()).workspace.tabs[0].tree.title, 'Before');
  assert.equal((await copy.tool<{ thread: ChatThread }>('goaal_chat_get_thread', { taskId: rootId })).thread.messages.length, 1);
  if (process.platform !== 'win32') assert.equal((await stat(join(backups, copies.at(-1)!))).mode & 0o077, 0);
});

test('a folder that cannot be read is not taken for an empty one', { skip: process.platform === 'win32' || process.getuid?.() === 0 }, async t => {
  const f = await fixture(t);
  const { tabId, rootId } = await f.goal('Deleted');
  await f.goal('Kept');
  await f.chat(rootId);
  await f.tool('close_goal', { tabId });
  await chmod(join(f.directory, 'deleted'), 0o000);
  await f.goal('Another');
  await chmod(join(f.directory, 'deleted'), 0o700);
  assert.equal(f.messages(tabId), 1);
});

test('goal files of Goaal 1.4 or older are backed up before they go, also after a restored backup', async t => {
  const f = await fixture(t);
  const tab = (title: string) => ({ id: 'tab_a', tree: { id: 'id_a', title, children: [] } });
  await writeOldGoals(f.directory, [tab('Newest text')]);
  await writeFile(join(f.directory, 'workspace.json'), JSON.stringify({ revision: 2, workspace: { tabs: [tab('Older text')] } }));
  await f.tool('rename_goal', { tabId: 'tab_a', title: 'Restored' });
  await f.tool('goaal_chat_list_threads');
  assert.ok(!existsSync(join(f.directory, 'goals')));
  const folders = (await readdir(join(f.directory, 'backups'))).filter(name => name.startsWith('before-database-'));
  assert.equal(folders.length, 1);
  assert.match(await readFile(join(f.directory, 'backups', folders[0], 'goals', 'tab_a', 'goal.json'), 'utf8'), /Newest text/);
});

// Two goals of Goaal 1.4, each with a chat.
async function oldGoals(t: TestContext) {
  const from = await fixture(t);
  const goals = [await from.goal('Good'), await from.goal('Bad')];
  for (const { rootId } of goals) await from.chat(rootId);
  const { tabs } = (await from.read()).workspace;
  const f = await fixture(t);
  await writeOldGoals(f.directory, tabs);
  for (const { tabId, rootId } of goals) await writeOldChats(join(f.directory, 'goals', tabId), tabId, [await from.thread(rootId)]);
  return { ...f, goals, tabs };
}

test('a damaged old chat file only stops the chat of its own goal', async t => {
  const f = await oldGoals(t);
  const [good, bad] = f.goals;
  const file = join(f.directory, 'goals', bad.tabId, 'messages.jsonl');
  await writeFile(file, '{broken\n{}\n');
  const read = (taskId: string) => f.tool('goaal_chat_get_thread', { taskId });
  await read(good.rootId);
  assert.equal((await f.tool<{ messages: unknown[] }>('goaal_chat_search', { query: 'work' })).messages.length, 1);
  assert.deepEqual(f.sql('SELECT goal_id FROM goal_chats'), [{ goal_id: good.tabId }]);
  await assert.rejects(read(bad.rootId), /messages\.jsonl/);
  assert.match(await readFile(file, 'utf8'), /broken/);
});

test('a move that keeps failing does not fill the disk with backups', async t => {
  const f = await oldGoals(t);
  await mkdir(join(f.directory, 'goaal.db', 'in-the-way'), { recursive: true });
  for (let attempt = 0; attempt < 3; attempt++) await assert.rejects(f.read());
  assert.deepEqual((await readdir(join(f.directory, 'backups'))).filter(name => name.startsWith('before-database-')), []);
  await rm(join(f.directory, 'goaal.db'), { recursive: true });
  assert.equal((await f.read()).workspace.tabs.length, 2);
  assert.equal(f.messages(f.goals[0].tabId), 1);
});

test('chats show at once when a backup was restored just before the update', async t => {
  const f = await oldGoals(t);
  await writeFile(join(f.directory, 'workspace.json'), JSON.stringify({ revision: 3, workspace: { tabs: f.tabs } }));
  await f.tool('goaal_chat_get_thread', { taskId: f.goals[0].rootId });
  assert.equal((await f.read()).workspace.tabs.length, 2);
  await f.tool('rename_goal', { tabId: f.goals[0].tabId, title: 'Edited' });
  const { tabs } = (await f.read()).workspace;
  assert.deepEqual(tabs.map(tab => tab.tree.title), ['Edited', 'Bad']);
  assert.equal(f.messages(f.goals[0].tabId), 1);
  assert.equal(f.messages(f.goals[1].tabId), 1);
});
