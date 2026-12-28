// The work and chats of one workspace in a shard.
import { createChats } from './chat-repository.ts';
import type { ChatRepository } from './chat-repository.ts';
import type { GoalRepository } from './goal-rules.ts';
import type { ChatTables } from './sqlite/chat-tables.ts';

// Everyone who uses a workspace at the same moment must have the same one: it does one change at a time
// for each goal.
export function createShardChats(workspace: GoalRepository, tables: ChatTables): ChatRepository {
  const last = new Map<string, Promise<unknown>>();
  return createChats({
    workspace, now: Date.now,
    // Goals are not shared by code here, but one that was shared before it came may hold tasks of others.
    mayHoldOthersTasks: async ({ tree }) => tree?.sharedIds === true,
    tables: async () => tables,
    unread: async () => undefined,
    inOrder(goalId, action) {
      const result = (last.get(goalId) ?? Promise.resolve()).then(action);
      const done = result.catch(() => {}).then(() => { if (last.get(goalId) === done) last.delete(goalId); });
      last.set(goalId, done);
      return result;
    },
  });
}
