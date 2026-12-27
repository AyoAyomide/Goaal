// The chat files of Goaal 1.4 or older, in each goal's folder. Only read, to move them into the database
// (see layout-move.ts):
//   task-status.json    who is working on each task, its progress and next step
//   messages.jsonl      everything that was said, one JSON message per line
//   team.json           skills and the on-call list
//   shared-chats.json   what other members of a shared goal sent
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { errorCode } from './files.ts';
import { messageLineSchema, statusFileSchema, validateThreads } from './chat-schema.ts';
import type { ChatMessage, ChatThread, MessageLine, StatusFile } from './chat-schema.ts';

export const STATUS_FILE = 'task-status.json';
export const MESSAGES_FILE = 'messages.jsonl';
export const TEAM_FILE = 'team.json';
export const SHARED_FILE = 'shared-chats.json';
export const CHAT_FILES = [STATUS_FILE, MESSAGES_FILE, TEAM_FILE, SHARED_FILE];

const errorMessage = (error: unknown): string => error instanceof Error ? error.message : String(error);

export async function readText(path: string): Promise<string | null> {
  try { return await readFile(path, 'utf8'); }
  catch (error) { if (errorCode(error) === 'ENOENT') return null; throw error; }
}

async function readStatus(folder: string): Promise<StatusFile | null> {
  const path = join(folder, STATUS_FILE);
  try {
    const text = await readText(path);
    return text === null ? null : statusFileSchema.parse(JSON.parse(text));
  } catch (error) { throw new Error(`Could not read ${path}: ${errorMessage(error)}. The file was not changed.`); }
}

// Messages by task. A last line without its line break is a write that was cut off before it
// was confirmed, so it is skipped.
async function readMessages(folder: string): Promise<Map<string, ChatMessage[]>> {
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

// `messages` also has those of tasks without a chat, from one whose creation was cut off.
export async function readOldChats(folder: string, goalId: string): Promise<{ goalId: string; threads: ChatThread[]; messages: Map<string, ChatMessage[]> }> {
  const status = await readStatus(folder);
  const messages = await readMessages(folder);
  const threads = (status?.tasks ?? []).map((task): ChatThread => {
    const list = messages.get(task.taskId) ?? [];
    return { ...task, goalId: status!.goalId, updatedAt: list.at(-1)?.createdAt ?? task.checkpoint.updatedAt, messages: list };
  });
  try { validateThreads(threads); }
  catch (error) { throw new Error(`Invalid chat files in ${folder}: ${errorMessage(error)} The files were not changed.`); }
  return { goalId: status?.goalId ?? goalId, threads, messages };
}
