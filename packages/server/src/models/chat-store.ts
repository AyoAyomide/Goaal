// The work and chats in goaal.db, on this computer. Other Goaal processes may use the same folder, so
// writers lock one goal at a time with a file.
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createChats } from './chat-repository.ts';
import { errorCode, lockGoalChats } from './files.ts';
import { createWorkspaceRepository } from './workspace-repository.ts';

// The goals that are shared now.
export async function sharedGoals(directory: string): Promise<Set<string>> {
  try {
    const { shares } = JSON.parse(await readFile(join(directory, 'shares.json'), 'utf8')) as { shares?: { tabId: string }[] };
    return new Set((shares ?? []).map(entry => entry.tabId));
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return new Set();
    throw error;
  }
}

export function createChatRepository(folder?: string, { now = Date.now }: { now?: () => number } = {}) {
  const workspace = createWorkspaceRepository(folder);
  const { directory } = workspace;
  return createChats({
    workspace, now, directory,
    // `sharedIds` stays set after sharing ends, and so do the tasks of others. Unreadable sharing
    // settings count as shared.
    mayHoldOthersTasks: async goal => goal.tree?.sharedIds === true || await sharedGoals(directory).then(goals => goals.has(goal.id), () => true),
    // Refused for a goal whose chats from Goaal 1.4 or older can't be read. Without `goalId` those goals
    // are left out, so they never get in the way of the others.
    async tables(goalId) {
      const broken = await workspace.moveOldData();
      if (goalId !== undefined && broken.has(goalId)) throw broken.get(goalId)!;
      return workspace.tables()?.chats ?? null;
    },
    unread: async () => (await workspace.moveOldData()).values().next().value,
    async inOrder(goalId, action) {
      const release = await lockGoalChats(directory, goalId);
      try { return await action(); } finally { await release(); }
    },
  });
}
