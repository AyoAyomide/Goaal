// The routes for goals, tasks and notes. They are the same with and without sign-in.
import type { Logger } from '../helpers/@logger.ts';
import RefusedError from '../errors/refusedError.ts';
import Echo from '../helpers/@response.ts';
import type { GoalEnv } from '../types/_interface.ts';
import routeMD from './middleware/index.ts';
import { routePath } from './path.ts';
import { onError, wrongMethod } from './router.ts';
import type { Routes } from './router.ts';
import GoalHistory from './service/goalHistory.ts';
import WorkspaceRead from './service/workspaceRead.ts';
import WorkspaceRestore from './service/workspaceRestore.ts';
import WorkspaceSave from './service/workspaceSave.ts';

// `logger`: what the log may say about an error nobody expected.
export function addGoalRoutes(route: Routes<GoalEnv>, { maxBodyBytes, logger }: { maxBodyBytes: number; logger: Logger }): void {
  const failed = (message: string) => onError((error, path) => {
    if (error instanceof RefusedError) return Echo.Error(error.status, error.message);
    logger.error(path, error);
    return Echo.Error(500, message);
  });
  const workspaceFailed = failed('Could not read or save your goals.');

  route.get(routePath.workspace, workspaceFailed, ...routeMD.workspaceReadMD, c => new WorkspaceRead(c).execute());

  route.put(routePath.workspace, workspaceFailed, ...routeMD.workspaceSaveMD(maxBodyBytes), c => (c.var.body!.restore === undefined ? new WorkspaceSave(c) : new WorkspaceRestore(c)).execute());

  route.all(routePath.workspace, wrongMethod('Use GET or PUT.'));

  route.get(routePath.goalHistory, failed('Could not read this goal version.'), ...routeMD.goalHistoryMD, c => new GoalHistory(c).execute());

  route.all(routePath.goalHistory, wrongMethod('Use GET.'));
}
