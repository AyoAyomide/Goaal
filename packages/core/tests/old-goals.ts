// Data the way Goaal 1.4 or older saved it, and a look into the database of this version.
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { ChatMessage, ChatThread } from '../src/models/chat-schema.ts';
import { taskStatusSchema } from '../src/models/chat-schema.ts';
import { openDatabase } from '../src/models/sqlite/database.ts';
import type { SqlRow, SqlValue } from '../src/models/sqlite/database.ts';
import type { GoalNode, Tab } from '../src/shared/types.ts';

// Goaal 1.1 to 1.4: an index in workspace.json and one goal.json per goal. Replaces a database that
// is there.
export async function writeOldGoals(directory: string, tabs: { id: string; tree: Partial<GoalNode> }[] | Tab[], revision = 5): Promise<void> {
  for (const end of ['', '-wal', '-shm']) await rm(join(directory, `goaal.db${end}`), { force: true });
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
    // Only what a file of Goaal 1.4 may hold.
    tasks: threads.map(({ goalId: _goalId, updatedAt: _updatedAt, messages: _messages, ...task }) => taskStatusSchema.strip().parse(task)),
  }));
}

export function sql(directory: string, query: string, ...values: SqlValue[]): SqlRow[] {
  const database = openDatabase(join(directory, 'goaal.db'));
  try { return database.all(query, ...values).map(row => ({ ...row })); }
  finally { database.close(); }
}

// Everything saved about work and chats, as text, to see whether anything changed.
export const chatRows = (directory: string): string =>
  JSON.stringify(['work', 'claims', 'messages', 'goal_chats'].map(table => sql(directory, `SELECT * FROM ${table} ORDER BY rowid`)));

export const readJson = async <T>(path: string): Promise<T> => JSON.parse(await readFile(path, 'utf8')) as T;
