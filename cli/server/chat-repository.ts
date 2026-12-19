// Chats, stored in each goal's folder (see chat-files.ts). Writers lock one goal at a time, for
// as long as it takes to add a line or replace the small status file, so agents working on
// different goals never wait for each other.
import { mkdir, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { createWorkspaceRepository } from './workspace-repository.ts';
import { appendLines, messageLine, readGoalChats, readStatus, statusJson, writeStatus } from './chat-files.ts';
import { exists, lockGoalChats } from './files.ts';
import { validateThreads } from './chat-schema.ts';
import type { ChatMessage, ChatThread } from './chat-schema.ts';
import { isSafeId, resolveNodeId } from '../../app/src/short-ids.ts';

export type ChatRepository = ReturnType<typeof createChatRepository>;

// Which goal folder holds a chat.
export interface ChatPlace { folder: string; goalId: string; taskId: string; deleted: boolean }

export function createChatRepository(directory?: string, { now = Date.now }: { now?: () => number } = {}) {
  const workspace = createWorkspaceRepository(directory);
  const goalFolder = (goalId: string): string => {
    if (!isSafeId(goalId)) throw new Error(`Invalid goal ID: ${goalId}`);
    return join(workspace.goalsDirectory, goalId);
  };

  async function folders(): Promise<{ folder: string; deleted: boolean }[]> {
    await workspace.moveOldData();
    const list = async (parent: string, deleted: boolean) => (await readdir(parent, { withFileTypes: true }).catch(() => []))
      .filter(entry => entry.isDirectory()).map(entry => ({ folder: join(parent, entry.name), deleted }));
    return [...await list(workspace.goalsDirectory, false), ...await list(workspace.deletedDirectory, true)];
  }

  // One goal's chats; empty when it has none.
  async function readGoal(goalId: string): Promise<ChatThread[]> {
    await workspace.moveOldData();
    return (await readGoalChats(goalFolder(goalId)))?.threads ?? [];
  }

  // Every chat, including those of deleted goals.
  async function readAll(): Promise<(ChatThread & { deleted: boolean })[]> {
    const goals = await Promise.all((await folders()).map(async ({ folder, deleted }) =>
      ((await readGoalChats(folder))?.threads ?? []).map(thread => ({ ...thread, deleted }))));
    return goals.flat();
  }

  // Finds a chat by its ID, its task's ID, or the task's short ID.
  async function find(reference: string): Promise<ChatPlace> {
    const statuses = (await Promise.all((await folders()).map(async place => ({ ...place, status: await readStatus(place.folder) }))));
    const match = (accept: (task: { id: string; taskId: string }) => boolean): ChatPlace | undefined => {
      for (const { folder, deleted, status } of statuses) {
        const task = status?.tasks.find(accept);
        if (status && task) return { folder, deleted, goalId: status.goalId, taskId: task.taskId };
      }
    };
    let place = match(task => task.id === reference || task.taskId === reference);
    if (!place) {
      const { workspace: goals } = await workspace.read();
      const taskId = resolveNodeId(goals ?? { tabs: [] }, reference);
      place = match(task => task.taskId === taskId);
    }
    if (!place) throw new Error(`Chat not found for ${reference}. Create a chat for the task first.`);
    return place;
  }

  async function readThread(place: ChatPlace): Promise<ChatThread> {
    const thread = (await readGoalChats(place.folder))?.threads.find(item => item.taskId === place.taskId);
    if (!thread) throw new Error('The chat moved while it was being read. Try again.');
    return thread;
  }

  // Runs `action` on one goal's chats and saves what it changed: new messages are added to
  // messages.jsonl, and task-status.json is replaced only when a task's state changed.
  // `earlier` holds messages of tasks that have no chat yet (a chat whose creation was cut off).
  async function change<Result>(goalId: string, action: (threads: ChatThread[], earlier: (taskId: string) => ChatMessage[]) => Promise<Result>): Promise<Result> {
    await workspace.moveOldData();
    const folder = goalFolder(goalId);
    const release = await lockGoalChats(workspace.directory, goalId);
    try {
      if (!await exists(folder)) throw new Error('This goal was deleted. Its chats are kept in the deleted folder but can no longer be changed.');
      const { threads, messages } = await readGoalChats(folder) ?? { threads: [], messages: new Map<string, ChatMessage[]>() };
      const before = statusJson(goalId, threads);
      const result = await action(threads, taskId => [...messages.get(taskId) ?? []]);
      validateThreads(threads);
      const after = statusJson(goalId, threads);
      const added = threads.flatMap(thread => thread.messages.slice(messages.get(thread.taskId)?.length ?? 0).map(message => messageLine(thread.taskId, message)));
      await mkdir(folder, { recursive: true, mode: 0o700 });
      // Messages first: the status refers to them.
      if (added.length) await appendLines(folder, added.join(''));
      if (after !== before) await writeStatus(folder, goalId, threads);
      return result;
    } finally { await release(); }
  }

  return { directory: workspace.directory, workspace, now, readGoal, readAll, find, readThread, change };
}
