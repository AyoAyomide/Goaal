// Data the way Goaal 1.4 or older saved it, and a look into the database of this version.
import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { ChatMessage, ChatThread } from '../src/models/chat-schema.ts';
import type { snapshotOf } from './old-snapshot.ts';
import { sql } from './program.ts';
import type { GoalNode, Tab } from '../src/shared/types.ts';

// Only what a task in a file of Goaal 1.4 may hold.
const OLD_FIELDS = ['id', 'taskId', 'title', 'status', 'createdAt', 'request', 'context', 'lease', 'checkpoint', 'revision', 'statusAt', 'agents'];

// Goaal 1.1 to 1.4: an index in workspace.json and one goal.json per goal. Replaces databases that
// are there.
export async function writeOldGoals(directory: string, tabs: { id: string; tree: Partial<GoalNode> }[] | Tab[], revision = 5): Promise<void> {
  for (const name of ['goaal', 'control', 'shard_0']) for (const end of ['', '-wal', '-shm']) await rm(join(directory, `${name}.db${end}`), { force: true });
  for (const { id, tree } of tabs) {
    await mkdir(join(directory, 'goals', id), { recursive: true });
    await writeFile(join(directory, 'goals', id, 'goal.json'), JSON.stringify({ format: 'goaal-goal', id, tree }));
  }
  await writeFile(join(directory, 'workspace.json'), JSON.stringify({
    format: 'goaal-workspace-index', version: 2, revision, orderChanged: 1, deleted: {},
    goals: tabs.map(({ id }) => ({ id, changed: 3, created: 1 })),
  }));
}

// task-status.json and messages.jsonl of one goal.
export async function writeOldChats(folder: string, goalId: string, threads: ChatThread[]): Promise<void> {
  await mkdir(folder, { recursive: true });
  const line = (taskId: string, message: ChatMessage): string => JSON.stringify({ taskId, ...message }) + '\n';
  await writeFile(join(folder, 'messages.jsonl'), threads.flatMap(thread => thread.messages.map(message => line(thread.taskId, message))).join(''));
  await writeFile(join(folder, 'task-status.json'), JSON.stringify({
    format: 'goaal-task-status', version: 1, goalId,
    tasks: threads.map(thread => Object.fromEntries(Object.entries(thread).filter(([field]) => OLD_FIELDS.includes(field)))),
  }));
}

// Everything saved about work and chats, as text, to see whether anything changed.
export const chatRows = (directory: string): string =>
  JSON.stringify(['work', 'claims', 'messages', 'goal_chats'].map(table => sql(directory, `SELECT * FROM ${table} ORDER BY rowid`)));

export { sql };
export const readJson = async <T>(path: string): Promise<T> => JSON.parse(await readFile(path, 'utf8')) as T;

// A data folder that Goaal 2.0 saved, with goals, files, history, chats, claims and a deleted goal.
// `answers` is what that version said about it (see old-snapshot.ts).
const SAVED = join(import.meta.dirname, 'fixtures', 'goaal-2.0');
export async function writeGoaal20(directory: string): Promise<{ answers: Awaited<ReturnType<typeof snapshotOf>> }> {
  for (const name of ['workspace.json', 'deleted', 'attachments']) await cp(join(SAVED, name), join(directory, name), { recursive: true });
  const database = new DatabaseSync(join(directory, 'goaal.db'));
  try { database.exec(await readFile(join(SAVED, 'goaal.db.sql'), 'utf8')); } finally { database.close(); }
  return { answers: await readJson(join(SAVED, 'answers.json')) };
}
