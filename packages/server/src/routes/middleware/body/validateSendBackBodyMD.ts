import type { GoalEnv, Middleware } from '../../../types/_interface.ts';
import Echo from '../../../helpers/@response.ts';
import { isSafeId } from '../../../helpers/@rules.ts';

const check: Middleware<GoalEnv> = async (c, next) => {
  const { goalId, sendBack } = c.var.body!;
  if (!isSafeId(goalId) || !isSafeId(sendBack)) return Echo.Error(400, 'Invalid ID.');
  c.set('goalId', goalId);
  c.set('taskId', sendBack);
  await next();
};

export default check;
