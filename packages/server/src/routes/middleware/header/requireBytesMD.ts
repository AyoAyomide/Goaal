import type { GoalEnv, Middleware } from '../../../types/_interface.ts';
import Echo from '../../../helpers/@response.ts';

const check: Middleware<GoalEnv> = async (c, next) => {
  if (c.req.header('content-type') !== 'application/octet-stream') return Echo.Error(415, 'Send image bytes as application/octet-stream.');
  await next();
};

export default check;
