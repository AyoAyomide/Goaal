import type { GoalEnv, RouteContext } from '../../../types/_interface.ts';
import Echo from '../../../helpers/@response.ts';

// Refuses requests from other sites, except the hosted Goaal site once it is paired. Vite's dev
// server has no other check, so this one also runs behind local/app-server.ts.
export default ({ request, caller }: RouteContext<GoalEnv>) => {
  const origin = request.headers.get('origin');
  if (caller.trusted || !origin) return;
  let host: string | undefined;
  try { host = new URL(origin).host; } catch { /* Such as "null". */ }
  if (host !== request.headers.get('host')) return Echo.Error(403, 'Origin not allowed.');
};
