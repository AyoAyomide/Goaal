// Chats, stored in each goal's folder (see chat-files.ts). Writers lock one goal at a time, for
// as long as it takes to add a line or replace the small status file, so agents working on
// different goals never wait for each other.
import { mkdir, readdir } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { createWorkspaceRepository } from './workspace-repository.ts';
import { appendLines, messageLine, readGoalChats, readMessages, readStatus, statusJson, writeStatus } from './chat-files.ts';
import { exists, lockGoalChats } from './files.ts';
import { hasChat, validateThreads } from './chat-schema.ts';
import { readTeamOrEmpty, teamContent, tidyTeam, writeTeam } from './chat-team.ts';
import type { Team } from './chat-team.ts';
import type { ChatMessage, ChatThread } from './chat-schema.ts';
import { isSafeId, resolveNodeId } from '../shared/short-ids.ts';
import { withTaskHint } from '../tools/goal-tools.ts';
import { readShared, writeShared } from './chat-shared.ts';
import type { SharedChats } from './chat-shared.ts';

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

  // One goal's team file (skills, task needs, on-call list); empty when it has none or it
  // can't be read.
  async function readGoalTeam(goalId: string): Promise<Team> {
    await workspace.moveOldData();
    return (await readTeamOrEmpty(goalFolder(goalId), goalId)).team;
  }

  // The goals that still exist and have a folder.
  async function goalIds(): Promise<string[]> {
    return (await folders()).filter(place => !place.deleted).map(place => basename(place.folder)).filter(isSafeId);
  }

  // Every chat, including those of deleted goals.
  async function readAll(): Promise<(ChatThread & { deleted: boolean; team: Team; shared: SharedChats })[]> {
    const goals = await Promise.all((await folders()).map(async ({ folder, deleted }) => {
      const chats = await readGoalChats(folder);
      if (!chats) return [];
      const { team } = await readTeamOrEmpty(folder, chats.goalId);
      const shared = await readShared(folder, chats.goalId);
      return chats.threads.map(thread => ({ ...thread, deleted, team, shared }));
    }));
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
      const taskId = withTaskHint(() => resolveNodeId(goals ?? { tabs: [] }, reference));
      place = match(task => task.taskId === taskId);
    }
    if (!place) throw new Error(`Chat not found for ${reference}. Call goaal_chat_list_threads to see chats, or goaal_chat_create_thread to start one.`);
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
  // `team` is the goal's team.json and `shared` what other members sent (chat-shared.ts); each is
  // saved when the action changed it.
  async function change<Result>(goalId: string, action: (threads: ChatThread[], earlier: (taskId: string) => ChatMessage[], team: Team, shared: SharedChats) => Promise<Result>): Promise<Result> {
    await workspace.moveOldData();
    const folder = goalFolder(goalId);
    const release = await lockGoalChats(workspace.directory, goalId);
    try {
      if (!await exists(folder)) throw new Error('This goal was deleted. Its chats are kept in the deleted folder but can no longer be changed.');
      const { threads, messages } = await readGoalChats(folder) ?? { threads: [], messages: await readMessages(folder) };
      const before = statusJson(goalId, threads);
      // A team file that can't be read counts as empty, so posting, pausing and cancelling still
      // work. Only an action that would change it fails, and the file is left as it is.
      const { team, error: teamError } = await readTeamOrEmpty(folder, goalId);
      const teamBefore = teamContent(team);
      const shared = await readShared(folder, goalId);
      const sharedBefore = JSON.stringify(shared);
      const result = await action(threads, taskId => [...messages.get(taskId) ?? []], team, shared);
      validateThreads(threads);
      const after = statusJson(goalId, threads);
      tidyTeam(team, threads, now());
      const teamChanged = teamContent(team) !== teamBefore;
      if (teamChanged && teamError) throw new Error(`${teamError.message} Fix or delete team.json to change skills, task needs or the on-call list. Your other chat actions still work.`);
      const added = threads.flatMap(thread => (hasChat(thread) ? thread.messages.slice(messages.get(thread.taskId)?.length ?? 0) : []).map(message => messageLine(thread.taskId, message)));
      await mkdir(folder, { recursive: true, mode: 0o700 });
      // Before the messages, so a reader never sees a member's chat without its status.
      if (JSON.stringify(shared) !== sharedBefore) {
        shared.revision++;
        await writeShared(folder, shared);
      }
      // Messages first: the status refers to them.
      if (added.length) await appendLines(folder, added.join(''));
      if (after !== before) await writeStatus(folder, goalId, threads);
      if (teamChanged) {
        team.revision++;
        await writeTeam(folder, team);
      }
      return result;
    } finally { await release(); }
  }

  async function readPlaceTeam(place: ChatPlace): Promise<Team> {
    return (await readTeamOrEmpty(place.folder, place.goalId)).team;
  }

  const readGoalShared = (goalId: string): Promise<SharedChats> => readShared(goalFolder(goalId), goalId);
  const readPlaceShared = (place: ChatPlace): Promise<SharedChats> => readShared(place.folder, place.goalId);

  return { directory: workspace.directory, workspace, now, readGoal, readGoalTeam, readPlaceTeam, readGoalShared, readPlaceShared, goalFolder, goalIds, readAll, find, readThread, change };
}
