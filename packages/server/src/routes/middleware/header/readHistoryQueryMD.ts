import type { GoalEnv, RouteContext } from '../../../types/_interface.ts';
import Echo from '../../../helpers/@response.ts';
import { isSafeId } from '../../../helpers/@rules.ts';

// ?goalId, and ?version for one version of it.
export default (c: RouteContext<GoalEnv>) => {
  const goalId = c.url.searchParams.get('goalId');
  const version = c.url.searchParams.get('version');
  if (!isSafeId(goalId) || (version !== null && !isSafeId(version))) return Echo.Error(400, 'Invalid ID.');
  Object.assign(c.locals, { goalId, version: version ?? undefined });
};
