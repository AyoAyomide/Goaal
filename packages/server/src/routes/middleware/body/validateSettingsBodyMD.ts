import type { RouteContext } from '../../../types/_interface.ts';
import Echo from '../../../helpers/@response.ts';

export default ({ body: { open } }: RouteContext) => {
  if (open !== 'local' && open !== 'hosted') return Echo.Error(400, 'open must be local or hosted.');
};
