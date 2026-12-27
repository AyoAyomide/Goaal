// The two chat files in a goal's folder:
//   task-status.json   who is working on each task, its progress and next step; replaced on change
//   messages.jsonl     everything that was said, one JSON message per line; only ever added to
import { open, readFile, truncate } from 'node:fs/promises';
import { join } from 'node:path';
import { errorCode, writeAtomic } from './files.ts';
import { messageLineSchema, statusFileSchema, TASK_STATUS_FORMAT, validateThreads } from './chat-schema.ts';
import type { ChatMessage, ChatThread, MessageLine, StatusFile, TaskStatus } from './chat-schema.ts';

export const STATUS_FILE = 'task-status.json';
export const MESSAGES_FILE = 'messages.jsonl';
export const MAX_MESSAGES_BYTES = 64 * 1024 * 1024;

const errorMessage = (error: unknown): string => error instanceof Error ? error.message : String(error);

async function readText(path: string): Promise<string | null> {
  try { return await readFile(path, 'utf8'); }
  catch (error) { if (errorCode(error) === 'ENOENT') return null; throw error; }
}

export async function readStatus(folder: string): Promise<StatusFile | null> {
  const path = join(folder, STATUS_FILE);
  try {
    const text = await readText(path);
    return text === null ? null : statusFileSchema.parse(JSON.parse(text));
  } catch (error) { throw new Error(`Could not read ${path}: ${errorMessage(error)}. The file was not changed.`); }
}

// Messages by task. A last line without its line break is a write that was cut off before it
// was confirmed (or is still under way), so it is skipped.
export async function readMessages(folder: string): Promise<Map<string, ChatMessage[]>> {
  const path = join(folder, MESSAGES_FILE);
  const messages = new Map<string, ChatMessage[]>();
  const lines = (await readText(path) ?? '').split('\n');
  lines.pop();
  for (const [index, line] of lines.entries()) {
    let parsed: MessageLine;
    try { parsed = messageLineSchema.parse(JSON.parse(line)); }
    catch (error) { throw new Error(`Could not read ${path} line ${index + 1}: ${errorMessage(error)}. The file was not changed.`); }
    const { taskId, ...message } = parsed;
    const list = messages.get(taskId);
    if (list) list.push(message);
    else messages.set(taskId, [message]);
  }
  return messages;
}

export interface GoalChats {
  goalId: string;
  threads: ChatThread[];
  messages: Map<string, ChatMessage[]>;
}

// Null when the goal has no chats. The status is read first: a message is always written before
// the status that refers to it, so a reader without the lock still sees a matching pair.
export async function readGoalChats(folder: string): Promise<GoalChats | null> {
  const status = await readStatus(folder);
  if (!status) return null;
  const messages = await readMessages(folder);
  const threads = status.tasks.map((task): ChatThread => {
    // Messages without a chat are from one whose creation was cut off.
    const list = task.request.messageId === null ? [] : messages.get(task.taskId) ?? [];
    return { ...task, goalId: status.goalId, updatedAt: list.at(-1)?.createdAt ?? task.checkpoint.updatedAt, messages: [...list] };
  });
  try { validateThreads(threads); }
  catch (error) { throw new Error(`Invalid chat files in ${folder}: ${errorMessage(error)} The files were not changed.`); }
  return { goalId: status.goalId, threads, messages };
}

// The part of a chat kept in task-status.json.
export function taskStatus({ goalId: _goalId, updatedAt: _updatedAt, messages: _messages, ...task }: ChatThread): TaskStatus {
  return task;
}

export const statusJson = (goalId: string, threads: ChatThread[]): string =>
  JSON.stringify(statusFileSchema.parse({ format: TASK_STATUS_FORMAT, version: 1, goalId, tasks: threads.map(taskStatus) }), null, 2) + '\n';

export const messageLine = (taskId: string, message: ChatMessage): string =>
  JSON.stringify(messageLineSchema.parse({ taskId, ...message })) + '\n';

// Adds lines at the end; nothing already in the file is rewritten. Needs the goal's chat lock.
export async function appendLines(folder: string, lines: string): Promise<void> {
  const path = join(folder, MESSAGES_FILE);
  const handle = await open(path, 'a+', 0o600);
  let size: number;
  try { size = (await handle.stat()).size; }
  finally { await handle.close(); }
  if (size + Buffer.byteLength(lines) > MAX_MESSAGES_BYTES) throw new Error('This goal has more than 64 MB of chat messages. Archive messages.jsonl before adding more.');
  if (size) await dropCutOffLine(path, size);
  const writer = await open(path, 'a', 0o600);
  try {
    await writer.writeFile(lines);
    await writer.sync();
  } finally { await writer.close(); }
}

async function dropCutOffLine(path: string, size: number): Promise<void> {
  const handle = await open(path, 'r');
  try {
    const last = Buffer.alloc(1);
    await handle.read(last, 0, 1, size - 1);
    if (last[0] === 0x0a) return;
  } finally { await handle.close(); }
  const bytes = await readFile(path);
  await truncate(path, bytes.lastIndexOf(0x0a) + 1);
}

export async function writeStatus(folder: string, goalId: string, threads: ChatThread[]): Promise<void> {
  await writeAtomic(join(folder, STATUS_FILE), statusJson(goalId, threads));
}
