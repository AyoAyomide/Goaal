import type { GoalEnv, Middleware } from '../../../types/_interface.ts';
import Echo from '../../../helpers/@response.ts';

const check: Middleware<GoalEnv> = async (c, next) => {
  if (!c.req.header('content-type')?.startsWith('application/json')) return Echo.Error(415, 'JSON required.');
  await next();
};

export default check;
