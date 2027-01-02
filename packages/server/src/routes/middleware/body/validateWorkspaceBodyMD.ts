import type { GoalEnv, Middleware } from '../../../types/_interface.ts';
import Echo from '../../../helpers/@response.ts';
import { isRevision, isSafeId } from '../../../helpers/@rules.ts';
import { validWorkspace } from '../../../models/goal-rules.ts';

// { revision, workspace, changes? } saves all goals; { revision, restore } brings one version back.
const check: Middleware<GoalEnv> = async (c, next) => {
  const { revision, workspace, restore } = c.var.body!;
  if (restore !== undefined) {
    const { goalId, version } = (restore ?? {}) as Record<string, unknown>;
    if (!isRevision(revision) || !isSafeId(goalId) || !isSafeId(version)) return Echo.Error(400, 'Invalid restore request.');
  } else if (!isRevision(revision) || !validWorkspace(workspace, c.env.maxFileBytes)) return Echo.Error(400, 'Invalid workspace.');
  await next();
};

export default check;
