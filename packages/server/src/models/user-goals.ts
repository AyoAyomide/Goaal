// The goals of one user on a server with sign-in, in a database of their own. The same on Node.js
// (node/users.ts) and on Cloudflare (cloudflare/index.ts).
import type { Settings } from '../config.ts';
import { privateLogger } from '../helpers/@logger.ts';
import { addGoalRoutes } from '../routes/goalRoutes.ts';
import { bindings, createRouter } from '../routes/router.ts';
import { callGoalTool } from '../tools/goal-tools.ts';
import type { GoalEnv } from '../types/_interface.ts';
import type { SqlDatabase } from './sqlite/database.ts';
import { prepareUserDatabase } from './sqlite/user-database.ts';
import { createUserRepository } from './user-repository.ts';

// `result` is JSON.
export type ToolAnswer = { result: string; error?: undefined } | { result?: undefined; error: string };

export interface UserGoals {
  // Only for requests that are known to come from this user: see access/signed-in.ts.
  fetch(request: Request): Promise<Response>;
  // The goal, task and note tools that agents use. An error is an answer too: Cloudflare logs one that
  // is thrown, and its text can hold a goal's title.
  callTool(name: string, args?: Record<string, unknown>): Promise<ToolAnswer>;
}

export function createUserGoals(database: SqlDatabase, { limits, maxBodyBytes }: Settings): UserGoals {
  prepareUserDatabase(database);
  const repository = createUserRepository(database, limits);
  const routes = createRouter<GoalEnv>();
  addGoalRoutes(routes, { maxBodyBytes, logger: privateLogger });
  // The repository does one thing at a time by itself.
  const env: GoalEnv = { repository, inOrder: action => action() };
  return {
    fetch: async request => routes.fetch(request, bindings(env, { paired: true, trusted: true })),
    async callTool(name, args = {}) {
      try {
        if (name === 'set_task_state' && args.reason !== undefined) throw new Error('Task chats are not available in the cloud yet. Leave out reason.');
        return { result: JSON.stringify(await callGoalTool(repository, name, args)) };
      } catch (error) { return { error: (error as Error).message }; }
    },
  };
}
