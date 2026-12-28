// Work on tasks and task chats, wherever they are stored: on this computer (chat-store.ts) or in a
// shard (shard-chats.ts). Nothing here uses the disk. The tables are in sqlite/chat-tables.ts.
import type { GoalRepository } from './goal-rules.ts';
import { emptyTeam, tidyTeam } from './chat-team.ts';
import type { Team } from './chat-team.ts';
import type { ChatMessage, ChatThread } from './chat-schema.ts';
import { isSafeId, resolveNodeId } from '../shared/short-ids.ts';
import { withTaskHint } from '../tools/goal-tools.ts';
import { emptyShared } from './chat-shared.ts';
import type { SharedChats } from './chat-shared.ts';
import { searchWords } from './sqlite/chat-tables.ts';
import type { ChatTables, FoundMessage, GoalPage, MessagePage } from './sqlite/chat-tables.ts';

// Which goal holds the work or chat of a task.
export interface ChatPlace { goalId: string; taskId: string; deleted: boolean }

// A place that stores chats.
export interface ChatStorage {
  // The goals that the chats belong to.
  workspace: GoalRepository;
  now(): number;
  // The data folder, saved with new work. Only on a person's own computer.
  directory?: string;
  // Whether another member of a shared goal may have written or assigned its tasks, now or earlier.
  mayHoldOthersTasks(goal: { id: string; tree?: { sharedIds?: boolean } }): Promise<boolean>;
  // Null when nothing is saved yet. With a goal ID, throws when the chats of that goal can't be read.
  tables(goalId?: string): Promise<ChatTables | null>;
  // Why the chats of some goal can't be read.
  unread(): Promise<Error | undefined>;
  // Runs one action at a time for each goal, so agents working on different goals never wait for each other.
  inOrder<T>(goalId: string, action: () => Promise<T>): Promise<T>;
}

export interface ChatRepository extends Pick<ChatStorage, 'workspace' | 'now' | 'directory' | 'mayHoldOthersTasks'> {
  readGoal(goalId: string): Promise<ChatThread[]>;
  readGoalTeam(goalId: string): Promise<Team>;
  readGoalShared(goalId: string): Promise<SharedChats>;
  readPage(goalId: string, page: MessagePage): Promise<GoalPage | null>;
  // Changes whenever the goal's chats do.
  readSaves(goalId: string): Promise<number>;
  // The goals that still exist and have work or chats.
  goalIds(): Promise<string[]>;
  // All work and every chat, including those of deleted goals.
  readAll(): Promise<(ChatThread & { deleted: boolean; team: Team; shared: SharedChats })[]>;
  // Finds a chat by its ID, its task's ID, or the task's short ID.
  find(reference: string): Promise<ChatPlace>;
  readThread(place: ChatPlace): Promise<ChatThread>;
  // The newest messages with all of the words, in one goal or in every goal that is saved.
  search(text: string, limit: number, goalId?: string): Promise<FoundMessage[]>;
  // Runs `action` on the work and chats of one goal and saves what it changed, all of it or nothing.
  // `earlier` holds messages of tasks that have no chat yet (a chat whose creation was cut off).
  // `team` has skills, task needs and the on-call list, and `shared` what other members sent.
  change<Result>(goalId: string, action: (threads: ChatThread[], earlier: (taskId: string) => ChatMessage[], team: Team, shared: SharedChats) => Promise<Result>): Promise<Result>;
}

export function createChats<Storage extends ChatStorage>({ workspace, now, directory, mayHoldOthersTasks, tables: open, unread, inOrder }: Storage): ChatRepository & Pick<Storage, 'workspace' | 'directory'> {
  async function tables(goalId?: string): Promise<ChatTables | null> {
    if (goalId !== undefined && !isSafeId(goalId)) throw new Error(`Invalid goal ID: ${goalId}`);
    return open(goalId);
  }

  return {
    workspace, now, directory, mayHoldOthersTasks,
    readGoal: async goalId => (await tables(goalId))?.read(goalId).threads ?? [],
    readGoalTeam: async goalId => (await tables(goalId))?.team(goalId) ?? emptyTeam(goalId),
    readGoalShared: async goalId => (await tables(goalId))?.shared(goalId) ?? emptyShared(goalId),
    readPage: async (goalId, page) => (await tables(goalId))?.page(goalId, page) ?? null,
    readSaves: async goalId => (await tables(goalId))?.saves(goalId) ?? 0,
    goalIds: async () => ((await tables())?.goalIds() ?? []).filter(goal => !goal.deleted).map(goal => goal.goalId),

    async readAll() {
      // A list must not look complete when it is not.
      const error = await unread();
      if (error) throw error;
      const chats = await tables();
      return (chats?.goalIds() ?? []).flatMap(({ goalId, deleted }) => {
        const { threads, team, shared } = chats!.read(goalId);
        return threads.map(thread => ({ ...thread, deleted, team, shared }));
      });
    },

    async find(reference) {
      const chats = await tables();
      let place = chats?.find(reference);
      if (!place) {
        const { workspace: goals } = await workspace.read();
        place = chats?.find(withTaskHint(() => resolveNodeId(goals ?? { tabs: [] }, reference)));
      }
      // It may be in a goal whose chats can't be read: say that instead.
      const error = place ? undefined : await unread();
      if (error) throw error;
      if (!place) throw new Error(`Chat not found for ${reference}. Call goaal_chat_list_threads to see chats, or goaal_chat_create_thread to start one.`);
      return place;
    },

    async readThread({ goalId, taskId }) {
      const thread = (await tables(goalId))?.thread(goalId, taskId);
      if (!thread) throw new Error('The chat moved while it was being read. Try again.');
      return thread;
    },

    async search(text, limit, goalId) {
      const words = searchWords(text);
      if (!words.length) throw new Error('Enter words to search for.');
      return (await tables(goalId))?.search(words, limit, goalId) ?? [];
    },

    async change(goalId, action) {
      const chats = await tables(goalId);
      if (!chats) throw new Error('No goals are saved yet.');
      return inOrder(goalId, async () => {
        const saved = chats.read(goalId);
        const result = await action(saved.threads, taskId => [...saved.earlier.get(taskId) ?? []], saved.team, saved.shared);
        tidyTeam(saved.team, saved.threads, now());
        chats.save(saved);
        return result;
      });
    },
  };
}
