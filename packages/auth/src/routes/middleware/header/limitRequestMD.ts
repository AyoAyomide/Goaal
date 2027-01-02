import type { RouteContext } from '../../../types/_interface.ts';
import { addressOf } from '../../../helpers/@address.ts';
import Echo from '../../../helpers/@response.ts';

const limitBy = (binding: 'REQUEST_LIMITER' | 'START_LIMITER') => async (c: RouteContext): Promise<Response | void> => {
  const limiter = c.env[binding];
  if (limiter && !(await limiter.limit({ key: addressOf(c) })).success) {
    return Echo.Error(429, 'too many requests; try again in a minute');
  }
};

export default limitBy('REQUEST_LIMITER');

// Sign-ups and CLI starts allocate expiring records, so they have a tighter limit.
export const limitStartMD = limitBy('START_LIMITER');
