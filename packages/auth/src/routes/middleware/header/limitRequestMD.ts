import type { RouteContext } from '../../../types/_interface.ts';
import Echo from '../../../helpers/@response.ts';
import { addressOf } from '../../../helpers/@address.ts';

// Rate limits requests per address using REQUEST_LIMITER when configured.
export default async (c: RouteContext): Promise<Response | void> => {
  if (c.env.REQUEST_LIMITER && !(await c.env.REQUEST_LIMITER.limit({ key: addressOf(c) })).success) {
    return Echo.Error(429, 'rate limit exceeded');
  }
};
