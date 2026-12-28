// The routes of the hosted Goaal for signed-in users: the same addresses and answers as on a
// computer (see routes/path.ts), for goals, tasks and notes only.
import parseJsonBodyMD from '../routes/middleware/body/parseJsonBodyMD.ts';
import validateWorkspaceBodyMD from '../routes/middleware/body/validateWorkspaceBodyMD.ts';
import readHistoryQueryMD from '../routes/middleware/header/readHistoryQueryMD.ts';
import requireJsonMD from '../routes/middleware/header/requireJsonMD.ts';
import { routePath } from '../routes/path.ts';
import { createRouter, wrongMethod } from '../routes/router.ts';
import type { Routes } from '../routes/router.ts';
import GoalHistory from '../routes/service/goalHistory.ts';
import WorkspaceRead from '../routes/service/workspaceRead.ts';
import WorkspaceRestore from '../routes/service/workspaceRestore.ts';
import WorkspaceSave from '../routes/service/workspaceSave.ts';
import type { GoalEnv } from '../types/_interface.ts';
import { failed } from './failed.ts';

export function hostedRoutes(maxBodyBytes: number): Routes<GoalEnv> {
  const route = createRouter<GoalEnv>();
  const tooLarge = `Your goals exceed ${maxBodyBytes / 1024 / 1024} MB.`;

  route.get(routePath.workspace, failed('Could not read your goals.'), c => new WorkspaceRead(c).execute());

  route.put(routePath.workspace, failed('Could not save your goals.'), requireJsonMD, parseJsonBodyMD(maxBodyBytes, tooLarge), validateWorkspaceBodyMD,
    c => (c.var.body!.restore === undefined ? new WorkspaceSave(c) : new WorkspaceRestore(c)).execute());

  route.all(routePath.workspace, wrongMethod('Use GET or PUT.'));

  route.get(routePath.goalHistory, failed('Could not read this goal version.'), readHistoryQueryMD, c => new GoalHistory(c).execute());

  route.all(routePath.goalHistory, wrongMethod('Use GET.'));

  return route;
}
