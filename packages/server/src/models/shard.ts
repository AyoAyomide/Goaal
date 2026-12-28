// One shard, as the gateway uses it. The same on Node.js (node/databases.ts) and on Cloudflare
// (cloudflare/index.ts). Everything asked of it names a workspace and a role that the gateway has checked.
import type { Settings } from '../config.ts';
import RefusedError from '../errors/refusedError.ts';
import { privateLogger } from '../helpers/@logger.ts';
import { addFileRoutes } from '../routes/fileRoutes.ts';
import { addGoalRoutes } from '../routes/goalRoutes.ts';
import { bindings, createRouter } from '../routes/router.ts';
import { callAttachmentTool, isAttachmentToolName } from '../tools/attachment-tools.ts';
import { callGoalTool } from '../tools/goal-tools.ts';
import type { GoalEnv } from '../types/_interface.ts';
import type { GoalRepository } from './goal-rules.ts';
import { createShardRepository } from './shard-repository.ts';
import type { ShardRepository } from './shard-repository.ts';
import type { Access } from './sqlite/control-tables.ts';
import type { SqlDatabase } from './sqlite/database.ts';
import { createShardTables } from './sqlite/shard-tables.ts';
import { createWorkspaceFiles } from './workspace-files.ts';
import type { FileContents } from './workspace-files.ts';

// `result` is JSON.
export type ToolAnswer = { result: string; error?: undefined } | { result?: undefined; error: string };

export interface Shard {
  addWorkspace(workspaceId: string): void;
  dropUnused(workspaceId: string): void;
  // Answers a goal or file route.
  answer(access: Access, request: Request): Promise<Response>;
  // The goal, task, note and file tools that agents use. An error is an answer too: Cloudflare logs one that
  // is thrown, and its text can hold a goal's title.
  callTool(access: Access, name: string, args?: Record<string, unknown>): Promise<ToolAnswer>;
  // To run once a day. Removes goals that were deleted long ago, and then the files that nothing uses.
  cleanUp(now?: number): Promise<void>;
}

function readOnly(repository: GoalRepository): GoalRepository {
  const refuse = async (): Promise<never> => { throw new RefusedError(403, 'You can look at these goals, but not change them.'); };
  return { ...repository, update: refuse, compareAndSwap: refuse, restoreGoal: refuse, attachments: { ...repository.attachments, save: refuse } };
}

export function createShard(database: SqlDatabase, { limits, maxBodyBytes }: Settings, contents: FileContents): Shard {
  const tables = createShardTables(database);
  const routes = createRouter<GoalEnv>();
  addGoalRoutes(routes, { maxBodyBytes, logger: privateLogger });
  addFileRoutes(routes, { logger: privateLogger });

  // Kept only while someone uses it. A repository does one change at a time, so everyone who uses a
  // workspace at the same moment must have the same one.
  const inUse = new Map<string, { repository: ShardRepository; users: number }>();

  function open(workspaceId: string): ShardRepository {
    const { files, ...goals } = tables.workspace(workspaceId);
    return createShardRepository(goals, createWorkspaceFiles(workspaceId, files, contents, limits.fileBytes), limits);
  }

  async function hold<T>(workspaceId: string, action: (repository: ShardRepository) => Promise<T>): Promise<T> {
    const entry = inUse.get(workspaceId) ?? { repository: open(workspaceId), users: 0 };
    inUse.set(workspaceId, entry);
    entry.users++;
    try { return await action(entry.repository); }
    finally { if (!--entry.users) inUse.delete(workspaceId); }
  }
  const use = <T>({ workspaceId, role }: Access, action: (repository: GoalRepository) => Promise<T>): Promise<T> =>
    hold(workspaceId, repository => action(role === 'viewer' ? readOnly(repository) : repository));

  return {
    addWorkspace: tables.addWorkspace,
    dropUnused: tables.dropUnused,
    answer: (access, request) => use(access, async repository =>
      routes.fetch(request, bindings<GoalEnv>({ repository, inOrder: action => action() }, { paired: true, trusted: true }))),
    callTool: (access, name, args = {}) => use(access, async repository => {
      try {
        if (name === 'set_task_state' && args.reason !== undefined) throw new Error('Task chats are not available in the cloud yet. Leave out reason.');
        return { result: JSON.stringify(await (isAttachmentToolName(name) ? callAttachmentTool : callGoalTool)(repository, name, args)) };
      } catch (error) { return { error: (error as Error).message }; }
    }),
    async cleanUp(now = Date.now()) {
      tables.removeOldGoals(now);
      let failed: unknown;
      for (const workspaceId of tables.withFiles()) await hold(workspaceId, repository => repository.removeUnusedFiles(now)).catch(error => { failed ??= error; });
      if (failed) throw failed;
    },
  };
}
