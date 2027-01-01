// The shared goals of one workspace in a shard.
import type { ChatRepository } from './chat-repository.ts';
import type { GoalRepository } from './goal-rules.ts';
import { createShares } from './shares.ts';
import type { ShareOptions, Shares } from './shares.ts';
import type { ShareTables } from './sqlite/share-tables.ts';

// Everyone who uses a workspace at the same moment must have the same one: it does one change at a time.
export function createShardShares(repository: GoalRepository, chats: ChatRepository, tables: ShareTables, options: Pick<ShareOptions, 'relay' | 'maxBytes' | 'fetch' | 'follow'>): Shares {
  let queue: Promise<unknown> = Promise.resolve();
  return createShares({
    ...options, repository, chats, onlyRelay: true,
    store: {
      read: async () => tables.read(),
      change(action) {
        const result = queue.then(async () => {
          const [before, state] = [tables.read(), tables.read()];
          const answer = await action(state);
          tables.write(before, state);
          return answer;
        });
        queue = result.catch(() => {});
        return result;
      },
    },
  });
}
