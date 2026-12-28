// One shard, as the gateway uses it. The same on Node.js (node/databases.ts) and on Cloudflare
// (cloudflare/index.ts). Everything asked of it names a workspace and a role that the gateway has checked.
import type { Settings } from '../config.ts';
import RefusedError from '../errors/refusedError.ts';
import { privateLogger } from '../helpers/@logger.ts';
import { addGoalRoutes } from '../routes/goalRoutes.ts';
import { bindings, createRouter } from '../routes/router.ts';
import { callGoalTool } from '../tools/goal-tools.ts';
import type { GoalEnv } from '../types/_interface.ts';
import type { GoalRepository } from './goal-rules.ts';
import { createShardRepository } from './shard-repository.ts';
import type { Access } from './sqlite/control-tables.ts';
import type { SqlDatabase } from './sqlite/database.ts';
import { createMoveTables } from './sqlite/move-tables.ts';
import type { MoveTables } from './sqlite/move-tables.ts';
import { createShardTables } from './sqlite/shard-tables.ts';

// `result` is JSON.
export type ToolAnswer = { result: string; error?: undefined } | { result?: undefined; error: string };

export interface Shard extends MoveTables {
  addWorkspace(workspaceId: string): void;
  dropUnused(workspaceId: string): void;
  // Answers a goal route.
  answer(access: Access, request: Request): Promise<Response>;
  // The goal, task and note tools that agents use. An error is an answer too: Cloudflare logs one that
  // is thrown, and its text can hold a goal's title.
  callTool(access: Access, name: string, args?: Record<string, unknown>): Promise<ToolAnswer>;
  // To run once a day.
  cleanUp(now?: number): void;
}

function readOnly(repository: GoalRepository): GoalRepository {
  const refuse = async (): Promise<never> => { throw new RefusedError(403, 'You can look at these goals, but not change them.'); };
  return { ...repository, update: refuse, compareAndSwap: refuse, restoreGoal: refuse };
}

export function createShard(database: SqlDatabase, { limits, maxBodyBytes }: Settings): Shard {
  const tables = createShardTables(database);
  const routes = createRouter<GoalEnv>();
  addGoalRoutes(routes, { maxBodyBytes, logger: privateLogger });

  // Kept only while someone uses it. A repository does one change at a time, so everyone who uses a
  // workspace at the same moment must have the same one.
  const inUse = new Map<string, { repository: GoalRepository; users: number }>();

  async function use<T>({ workspaceId, role }: Access, action: (repository: GoalRepository) => Promise<T>): Promise<T> {
    const entry = inUse.get(workspaceId) ?? { repository: createShardRepository(tables.workspace(workspaceId), limits), users: 0 };
    inUse.set(workspaceId, entry);
    entry.users++;
    try { return await action(role === 'viewer' ? readOnly(entry.repository) : entry.repository); }
    finally { if (!--entry.users) inUse.delete(workspaceId); }
  }

  return {
    ...createMoveTables(database),
    addWorkspace: tables.addWorkspace,
    dropUnused: tables.dropUnused,
    answer: (access, request) => use(access, async repository =>
      routes.fetch(request, bindings<GoalEnv>({ repository, inOrder: action => action() }, { paired: true, trusted: true }))),
    callTool: (access, name, args = {}) => use(access, async repository => {
      try {
        if (name === 'set_task_state' && args.reason !== undefined) throw new Error('Task chats are not available in the cloud yet. Leave out reason.');
        return { result: JSON.stringify(await callGoalTool(repository, name, args)) };
      } catch (error) { return { error: (error as Error).message }; }
    }),
    cleanUp: (now = Date.now()) => tables.removeOldGoals(now),
  };
}
