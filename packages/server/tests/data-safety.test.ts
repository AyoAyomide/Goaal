// Nothing the user made may disappear without a copy: restored backups, an unreadable folder, and
// the move from Goaal 1.4 or older.
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { folder, goaal } from './program.ts';
import type { ChatThread } from '../src/models/chat-schema.ts';
import { cp, mkdir, readdir, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { sql } from './old-goals.ts';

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
  const [kept] = f.sql('SELECT data FROM goals WHERE id = ? AND deleted_at IS NOT NULL', newer.tabId);
  assert.equal(JSON.parse(kept.data as string).title, 'Newer still');
  assert.equal(f.messages(newer.tabId), 1);
  assert.equal(versions(), 1);
});

test('the first save of a day copies the databases, and only the newest seven copies stay', async t => {
  const f = await fixture(t);
  const { tabId, rootId } = await f.goal('Before');
  await f.chat(rootId);
  const backups = join(f.directory, 'backups');
  await mkdir(backups, { recursive: true });
  for (let day = 1; day <= 8; day++) for (const name of ['control', 'shard_0']) await writeFile(join(backups, `${name}-2020-01-0${day}.db`), 'old');
  await f.tool('rename_goal', { tabId, title: 'After' });
  await f.tool('rename_goal', { tabId, title: 'Later' });
  const copies = (await readdir(backups)).filter(name => name.endsWith('.db')).sort();
  assert.equal(copies.length, 2 * 7);
  const newest = ['control', 'shard_0'].map(name => copies.findLast(copy => copy.startsWith(`${name}-`))!);
  assert.ok(!(await readdir(backups)).some(name => name.endsWith('.tmp')));
  // The copies open on their own, with the goals and chats from before the save.
  const restored = folder(t, 'restored');
  for (const [index, name] of ['control', 'shard_0'].entries()) await cp(join(backups, newest[index]!), join(restored, `${name}.db`));
  const copy = goaal(t, { directory: restored });
  assert.equal((await copy.read()).workspace.tabs[0].tree.title, 'Before');
  assert.equal((await copy.tool<{ thread: ChatThread }>('goaal_chat_get_thread', { taskId: rootId })).thread.messages.length, 1);
  if (process.platform !== 'win32') for (const name of newest) assert.equal((await stat(join(backups, name))).mode & 0o077, 0);
});
