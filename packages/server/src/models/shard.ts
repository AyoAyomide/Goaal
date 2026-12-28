// One shard, as the gateway uses it. The same on Node.js (node/databases.ts) and on Cloudflare
// (cloudflare/index.ts). Everything asked of it names a workspace and a role that the gateway has checked.
import type { GoalLimits, Settings } from '../config.ts';
import RefusedError from '../errors/refusedError.ts';
import { privateLogger } from '../helpers/@logger.ts';
import { addChatRoutes } from '../routes/chatRoutes.ts';
import { addFileRoutes } from '../routes/fileRoutes.ts';
import { addGoalRoutes } from '../routes/goalRoutes.ts';
import { bindings, createRouter } from '../routes/router.ts';
import type { Routes } from '../routes/router.ts';
import { runTool } from '../tools/run-tool.ts';
import type { ChatEnv, GoalEnv } from '../types/_interface.ts';
import type { ChatRepository } from './chat-repository.ts';
import type { GoalRepository } from './goal-rules.ts';
import { createShardChats } from './shard-chats.ts';
import { createHistory } from './history.ts';
import { createShardRepository } from './shard-repository.ts';
import type { Hooks, ShardRepository } from './shard-repository.ts';
import type { ChatTables } from './sqlite/chat-tables.ts';
import type { Access } from './sqlite/control-tables.ts';
import type { SqlDatabase } from './sqlite/database.ts';
import { createMoveTables } from './sqlite/move-tables.ts';
import type { MoveTables } from './sqlite/move-tables.ts';
import { createShardTables } from './sqlite/shard-tables.ts';
import { createWorkspaceFiles } from './workspace-files.ts';
import type { FileContents } from './workspace-files.ts';

// `result` is JSON.
export type ToolAnswer = { result: string; error?: undefined } | { result?: undefined; error: string };

export interface Shard extends MoveTables {
  addWorkspace(workspaceId: string): void;
  dropUnused(workspaceId: string): boolean;
  hasGoals(workspaceId: string): boolean;
  // Removes everything of a workspace, files too. It can stop anywhere, and be run again.
  deleteWorkspace(workspaceId: string): Promise<void>;
  // Answers a goal, file or chat route.
  answer(access: Access, request: Request): Promise<Response>;
  // The tools that agents use. An error is an answer too: Cloudflare logs one that
  // is thrown, and its text can hold a goal's title.
  callTool(access: Access, name: string, args?: Record<string, unknown>): Promise<ToolAnswer>;
  // To run once a day. Removes goals that were deleted long ago, and then the files that nothing uses.
  cleanUp(now?: number): Promise<void>;
  // Moves earlier versions to files, some time after they were made. True: there is more to do.
  storeHistory(): Promise<boolean>;
}

// What only a server that has the database itself can use: a function can't travel to another one.
export interface LocalShard extends Shard {
  use<T>(access: Access, action: (place: Place) => Promise<T>): Promise<T>;
}

// What a request works on.
export interface Place {
  repository: GoalRepository;
  chats: ChatRepository;
  // Numbers that rise with every save, for whoever waits for changes.
  changes(): { revision: number; chats: ReturnType<ChatTables['changes']> };
}
interface ShardPlace extends Place { repository: ShardRepository }

function readOnly({ repository, chats, changes }: Place): Place {
  const refuse = async (): Promise<never> => { throw new RefusedError(403, 'You can look at these goals, but not change them.'); };
  const workspace = { ...repository, update: refuse, compareAndSwap: refuse, restoreGoal: refuse, attachments: { ...repository.attachments, save: refuse } };
  return { repository: workspace, chats: { ...chats, workspace, change: refuse }, changes };
}

export function createShard(database: SqlDatabase, { limits, guests, kept, maxBodyBytes }: Settings, contents: FileContents, copies: Hooks = {}): LocalShard {
  const tables = createShardTables(database, kept);
  const history = createHistory(tables.history, contents, copies.oldestBackup);
  const routes = createRouter<ChatEnv>();
  addGoalRoutes(routes as unknown as Routes<GoalEnv>, { maxBodyBytes, logger: privateLogger });
  addFileRoutes(routes as unknown as Routes<GoalEnv>, { logger: privateLogger });
  addChatRoutes(routes, { logger: privateLogger });

  // Kept only while someone uses it. These do one change at a time, so everyone who uses a workspace at
  // the same moment must have the same ones.
  const inUse = new Map<string, { place: ShardPlace; users: number; limits: GoalLimits }>();

  function open(workspaceId: string, limits: GoalLimits): ShardPlace {
    const { files, chats, ...goals } = tables.workspace(workspaceId, limits);
    const repository = createShardRepository(goals, createWorkspaceFiles(workspaceId, files, contents, limits), { limits, kept }, copies);
    return { repository, chats: createShardChats(repository, chats), changes: () => ({ revision: goals.goals.revision(), chats: chats.changes() }) };
  }

  async function hold<T>(workspaceId: string, action: (place: ShardPlace) => Promise<T>, most?: GoalLimits): Promise<T> {
    let entry = inUse.get(workspaceId);
    if (!entry) {
      const own = { ...limits };
      inUse.set(workspaceId, entry = { place: open(workspaceId, own), users: 0, limits: own });
    }
    // Of the last request: the clean-up does not know whose workspace it is, and a guest can sign in.
    if (most) Object.assign(entry.limits, most);
    entry.users++;
    try { return await action(entry.place); }
    finally { if (!--entry.users) inUse.delete(workspaceId); }
  }
  const use = <T>({ workspaceId, role, guest }: Access, action: (place: Place) => Promise<T>): Promise<T> =>
    hold(workspaceId, place => action(role === 'viewer' ? readOnly(place) : place), guest ? guests.limits : limits);
  const moves = createMoveTables(database);

  return {
    ...moves,
    use,
    addWorkspace: tables.addWorkspace,
    dropUnused: tables.dropUnused,
    hasGoals: tables.hasGoals,
    async deleteWorkspace(workspaceId) {
      // After what is being saved now, so that no file is stored behind it.
      await hold(workspaceId, ({ repository }) => repository.inOrder(() => tables.closeWorkspace(workspaceId)));
      await history.settled();
      await contents.deleteAll(workspaceId);
      moves.dropWorkspace(workspaceId, Number.MAX_SAFE_INTEGER);
    },
    answer: (access, request) => use(access, async ({ repository, chats }) =>
      routes.fetch(request, bindings<ChatEnv>({ repository, chats, inOrder: action => action() }, { paired: true, trusted: true }))),
    callTool: (access, name, args = {}) => use(access, async place => {
      try {
        return { result: JSON.stringify(await runTool(place, name, args)) };
      } catch (error) { return { error: (error as Error).message }; }
    }),
    storeHistory: history.store,
    async cleanUp(now = Date.now()) {
      tables.removeOldGoals(now);
      let failed: unknown;
      for (const workspaceId of tables.withFiles()) await hold(workspaceId, ({ repository }) => repository.removeUnusedFiles(now)).catch(error => { failed ??= error; });
      if (failed) throw failed;
    },
  };
}
