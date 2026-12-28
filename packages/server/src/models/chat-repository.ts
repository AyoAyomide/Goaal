// Work on tasks and task chats, saved in the database (see sqlite/chat-tables.ts). Writers lock one
// goal at a time, so agents working on different goals never wait for each other.
import { createWorkspaceRepository } from './workspace-repository.ts';
import { lockGoalChats } from './files.ts';
import { emptyTeam, tidyTeam } from './chat-team.ts';
import type { Team } from './chat-team.ts';
import type { ChatMessage, ChatThread } from './chat-schema.ts';
import { isSafeId, resolveNodeId } from '../shared/short-ids.ts';
import { withTaskHint } from '../tools/goal-tools.ts';
import { emptyShared } from './chat-shared.ts';
import type { SharedChats } from './chat-shared.ts';
import { searchWords } from './sqlite/chat-tables.ts';
import type { ChatTables, FoundMessage, GoalPage, MessagePage } from './sqlite/chat-tables.ts';

export type ChatRepository = ReturnType<typeof createChatRepository>;

// Which goal holds the work or chat of a task.
export interface ChatPlace { goalId: string; taskId: string; deleted: boolean }

export function createChatRepository(directory?: string, { now = Date.now }: { now?: () => number } = {}) {
  const workspace = createWorkspaceRepository(directory);

  // Null when nothing is saved yet. Refused for a goal whose chats from Goaal 1.4 or older can't be read.
  // Without `goalId` those goals are left out, so they never get in the way of the others.
  async function tables(goalId?: string): Promise<ChatTables | null> {
    if (goalId !== undefined && !isSafeId(goalId)) throw new Error(`Invalid goal ID: ${goalId}`);
    const broken = await workspace.moveOldData();
    if (goalId !== undefined && broken.has(goalId)) throw broken.get(goalId)!;
    return workspace.tables()?.chats ?? null;
  }

  const readGoal = async (goalId: string): Promise<ChatThread[]> => (await tables(goalId))?.read(goalId).threads ?? [];
  const readGoalTeam = async (goalId: string): Promise<Team> => (await tables(goalId))?.team(goalId) ?? emptyTeam(goalId);
  const readGoalShared = async (goalId: string): Promise<SharedChats> => (await tables(goalId))?.shared(goalId) ?? emptyShared(goalId);
  const readPage = async (goalId: string, page: MessagePage): Promise<GoalPage | null> => (await tables(goalId))?.page(goalId, page) ?? null;
  // Changes whenever the goal's chats do.
  const readSaves = async (goalId: string): Promise<number> => (await tables(goalId))?.saves(goalId) ?? 0;

  // The goals that still exist and have work or chats.
  const goalIds = async (): Promise<string[]> => ((await tables())?.goalIds() ?? []).filter(goal => !goal.deleted).map(goal => goal.goalId);

  // All work and every chat, including those of deleted goals.
  async function readAll(): Promise<(ChatThread & { deleted: boolean; team: Team; shared: SharedChats })[]> {
    // A list must not look complete when it is not.
    const unread = (await workspace.moveOldData()).values().next().value;
    if (unread) throw unread;
    const chats = await tables();
    return (chats?.goalIds() ?? []).flatMap(({ goalId, deleted }) => {
      const { threads, team, shared } = chats!.read(goalId);
      return threads.map(thread => ({ ...thread, deleted, team, shared }));
    });
  }

  // Finds a chat by its ID, its task's ID, or the task's short ID.
  async function find(reference: string): Promise<ChatPlace> {
    const chats = await tables();
    let place = chats?.find(reference);
    if (!place) {
      const { workspace: goals } = await workspace.read();
      place = chats?.find(withTaskHint(() => resolveNodeId(goals ?? { tabs: [] }, reference)));
    }
    // It may be in a goal whose chats can't be read: say that instead.
    const unread = place ? undefined : (await workspace.moveOldData()).values().next().value;
    if (unread) throw unread;
    if (!place) throw new Error(`Chat not found for ${reference}. Call goaal_chat_list_threads to see chats, or goaal_chat_create_thread to start one.`);
    return place;
  }

  async function readThread({ goalId, taskId }: ChatPlace): Promise<ChatThread> {
    const thread = (await tables(goalId))?.thread(goalId, taskId);
    if (!thread) throw new Error('The chat moved while it was being read. Try again.');
    return thread;
  }

  // The newest messages with all of the words, in one goal or in every goal that is saved.
  async function search(text: string, limit: number, goalId?: string): Promise<FoundMessage[]> {
    const words = searchWords(text);
    if (!words.length) throw new Error('Enter words to search for.');
    return (await tables(goalId))?.search(words, limit, goalId) ?? [];
  }

  // Runs `action` on the work and chats of one goal and saves what it changed, all of it or nothing.
  // `earlier` holds messages of tasks that have no chat yet (a chat whose creation was cut off).
  // `team` has skills, task needs and the on-call list, and `shared` what other members sent.
  async function change<Result>(goalId: string, action: (threads: ChatThread[], earlier: (taskId: string) => ChatMessage[], team: Team, shared: SharedChats) => Promise<Result>): Promise<Result> {
    const chats = await tables(goalId);
    if (!chats) throw new Error('No goals are saved yet.');
    const release = await lockGoalChats(workspace.directory, goalId);
    try {
      const saved = chats.read(goalId);
      const result = await action(saved.threads, taskId => [...saved.earlier.get(taskId) ?? []], saved.team, saved.shared);
      tidyTeam(saved.team, saved.threads, now());
      chats.save(saved);
      return result;
    } finally { await release(); }
  }

  return { directory: workspace.directory, workspace, now, readGoal, readGoalTeam, readGoalShared, readPage, readSaves, goalIds, readAll, find, readThread, search, change };
}
