import type { GoalEnv, Middleware } from '../../../types/_interface.ts';
import Echo from '../../../helpers/@response.ts';
import { isSafeId } from '../../../helpers/@rules.ts';

// ?goalId, and ?version for one version of it.
const check: Middleware<GoalEnv> = async (c, next) => {
  const goalId = c.req.query('goalId');
  const version = c.req.query('version');
  if (!isSafeId(goalId) || (version !== undefined && !isSafeId(version))) return Echo.Error(400, 'Invalid ID.');
  c.set('goalId', goalId);
  c.set('version', version);
  await next();
};

export default check;
