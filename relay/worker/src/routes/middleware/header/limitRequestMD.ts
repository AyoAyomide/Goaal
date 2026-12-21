import type { RouteContext } from '../../../types/_interface.ts';
import Echo from '../../../helpers/@response.ts';
import { addressOf } from '../../../helpers/@address.ts';

// 600 requests per 5 minutes per address (REQUEST_LIMITER in wrangler.jsonc). Runs before
// every /v2 route.
export default async (c: RouteContext) => {
  if (c.env.REQUEST_LIMITER && !(await c.env.REQUEST_LIMITER.limit({ key: addressOf(c.request) })).success) {
    return Echo.Error(429, 'rate limit exceeded');
  }
};
