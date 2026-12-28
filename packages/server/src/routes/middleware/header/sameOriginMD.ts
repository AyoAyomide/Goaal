import type { GoalEnv, Middleware } from '../../../types/_interface.ts';
import Echo from '../../../helpers/@response.ts';

// Refuses requests from other sites, except the hosted Goaal site once it is paired. Vite's dev
// server has no other check, so this one also runs behind local/app-server.ts.
const check: Middleware<GoalEnv> = async (c, next) => {
  const origin = c.req.header('origin');
  if (c.env.caller.trusted || !origin) return next();
  let host: string | undefined;
  try { host = new URL(origin).host; } catch { /* Such as "null". */ }
  if (host !== c.req.header('host')) return Echo.Error(403, 'Origin not allowed.');
  await next();
};

export default check;
