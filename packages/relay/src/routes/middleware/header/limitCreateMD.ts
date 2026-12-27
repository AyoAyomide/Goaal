import type { RouteContext } from '../../../types/_interface.ts';
import Echo from '../../../helpers/@response.ts';
import { hashText } from '../../../helpers/@crypto.ts';
import { createLimiterOf } from '../../../models/room/index.ts';
import { addressOf } from '../../../helpers/@address.ts';

// New shares per address per hour. The limiter is named by a hash of the address.
export default async (c: RouteContext) => {
  const limiter = createLimiterOf(c.env, await hashText(`goaal-create:${addressOf(c.request)}`));
  if (!(await limiter.take(c.locals.config.createsPerHour))) return Echo.Error(429, 'too many new shares, try again later');
};
