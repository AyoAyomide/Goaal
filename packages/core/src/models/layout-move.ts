// Moves data saved by Goaal 1.0 into one folder per goal. Runs once, with the workspace lock held.
//   goals/<id>.json  ->  goals/<id>/goal.json
//   chats.json       ->  goals/<id>/task-status.json + messages.jsonl
//                        (deleted/<id>/ when the goal no longer exists)
// The whole data folder is copied to backups/ first. Each part writes the new files, then switches
// over in one step, so stopping half-way leaves data the next start can finish moving.
import { cp, mkdir, readdir, readFile, rename, rm } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import { exists, lockFile, lockGoalChats, writeAtomic } from './files.ts';
import { MESSAGES_FILE, messageLine, readGoalChats, readMessages, writeStatus } from './chat-files.ts';
import { parseOldDatabase, validateThreads } from './chat-schema.ts';
import type { ChatMessage, ChatThread } from './chat-schema.ts';

export const OLD_CHATS_FILE = 'chats.json';
const NOT_BACKED_UP = new Set(['backups', 'locks', 'preview.json', 'preview.log']);

export async function backupDataFolder(dataDirectory: string): Promise<string> {
  const backups = join(dataDirectory, 'backups');
  await mkdir(backups, { recursive: true, mode: 0o700 });
  const target = join(backups, `before-goal-folders-${new Date().toISOString().replace(/[:.]/g, '-')}`);
  const partial = `${target}.partial`;
  await mkdir(partial, { mode: 0o700 });
  try {
    // Copied entry by entry: cp refuses to copy a folder into itself.
    for (const name of await readdir(dataDirectory)) {
      if (NOT_BACKED_UP.has(name) || name.endsWith('.lock') || name.endsWith('.tmp')) continue;
      await cp(join(dataDirectory, name), join(partial, name), {
        recursive: true, preserveTimestamps: true,
        filter: source => !relative(dataDirectory, source).split(sep).some(part => part.endsWith('.tmp')),
      });
    }
    await rename(partial, target);
  } catch (error) {
    await rm(partial, { recursive: true, force: true });
    throw new Error(`Could not back up ${dataDirectory} before moving it to the new layout: ${(error as Error).message}. Nothing was changed.`);
  }
  return target;
}

export interface GoalFolders {
  dataDirectory: string;
  // The folder that holds a goal's chats: in goals/ for saved goals, in deleted/ for the rest.
  folder(goalId: string): string;
}

// Callers hold the workspace lock. `backup` is called only when there is something to move.
export async function moveOldChats({ dataDirectory, folder }: GoalFolders, backup: () => Promise<string>): Promise<void> {
  const file = join(dataDirectory, OLD_CHATS_FILE);
  if (!await exists(file)) return;
  // The same lock Goaal 1.0 takes, so a write it has started finishes first.
  const release = await lockFile(file);
  try {
    if (!await exists(file)) return;
    let old: ReturnType<typeof parseOldDatabase>;
    try { old = parseOldDatabase(await readFile(file, 'utf8')); }
    catch (error) { throw new Error(`Could not read ${file}: ${(error as Error).message}. The file was not changed.`); }
    const saved = await backup();
    for (const goalId of new Set(old.map(thread => thread.goalId))) {
      const threads = old.filter(thread => thread.goalId === goalId);
      const target = folder(goalId);
      await mkdir(target, { recursive: true, mode: 0o700 });
      const releaseGoal = await lockGoalChats(dataDirectory, goalId);
      try { await addThreads(target, goalId, threads.map(thread => ({
        ...thread, revision: 1, agents: thread.lease ? [{ id: thread.lease.agentId, joinedAt: thread.lease.heartbeatAt }] : [],
      }))); }
      finally { await releaseGoal(); }
    }
    // From here on the goal folders are the only copy in use. The backup gets the final version.
    await rename(file, join(saved, OLD_CHATS_FILE));
  } finally { await release(); }
}

// Chats already in the folder are kept as they are, so running this twice changes nothing.
async function addThreads(target: string, goalId: string, old: ChatThread[]): Promise<void> {
  const current = (await readGoalChats(target))?.threads ?? [];
  const added = old.filter(thread => !current.some(item => item.taskId === thread.taskId));
  if (!added.length) return;
  const messages = new Map<string, ChatMessage[]>(await readMessages(target));
  for (const thread of added) messages.set(thread.taskId, thread.messages);
  const threads = [...current, ...added];
  validateThreads(threads);
  const lines = [...messages].flatMap(([taskId, list]) => list.map(message => ({ taskId, message })))
    .sort((a, b) => Date.parse(a.message.createdAt) - Date.parse(b.message.createdAt) || (a.taskId === b.taskId ? a.message.sequence - b.message.sequence : 0));
  await writeAtomic(join(target, MESSAGES_FILE), lines.map(({ taskId, message }) => messageLine(taskId, message)).join(''));
  await writeStatus(target, goalId, threads);
}
