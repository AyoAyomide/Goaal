// The routes of the hosted Goaal for signed-in users: the same addresses and answers as on a
// computer (see routes/path.ts), for goals, tasks and notes only.
import parseJsonBodyMD from '../routes/middleware/body/parseJsonBodyMD.ts';
import validateWorkspaceBodyMD from '../routes/middleware/body/validateWorkspaceBodyMD.ts';
import readHistoryQueryMD from '../routes/middleware/header/readHistoryQueryMD.ts';
import requireJsonMD from '../routes/middleware/header/requireJsonMD.ts';
import { ROUTE_PREFIX, routePath } from '../routes/path.ts';
import { Router } from '../routes/router.ts';
import GoalHistory from '../routes/service/goalHistory.ts';
import WorkspaceRead from '../routes/service/workspaceRead.ts';
import WorkspaceRestore from '../routes/service/workspaceRestore.ts';
import WorkspaceSave from '../routes/service/workspaceSave.ts';
import type { GoalEnv } from '../types/_interface.ts';
import { failed } from './failed.ts';

export function hostedRoutes(maxBodyBytes: number): Router<GoalEnv> {
  const route = new Router<GoalEnv>(ROUTE_PREFIX);
  const tooLarge = `Your goals exceed ${maxBodyBytes / 1024 / 1024} MB.`;

  route.get(routePath.workspace, [], c => new WorkspaceRead(c).execute(), failed('Could not read your goals.'));

  route.put(routePath.workspace, [requireJsonMD, parseJsonBodyMD(maxBodyBytes, tooLarge), validateWorkspaceBodyMD],
    c => (c.body.restore === undefined ? new WorkspaceSave(c) : new WorkspaceRestore(c)).execute(),
    failed('Could not save your goals.'));

  route.other(routePath.workspace, 'Use GET or PUT.');

  route.get(routePath.goalHistory, [readHistoryQueryMD], c => new GoalHistory(c).execute(), failed('Could not read this goal version.'));

  route.other(routePath.goalHistory, 'Use GET.');

  return route;
}
