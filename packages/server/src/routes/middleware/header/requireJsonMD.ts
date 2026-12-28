import type { GoalEnv, RouteContext } from '../../../types/_interface.ts';
import Echo from '../../../helpers/@response.ts';

export default ({ request }: RouteContext<GoalEnv>) => {
  if (!request.headers.get('content-type')?.startsWith('application/json')) return Echo.Error(415, 'JSON required.');
};
