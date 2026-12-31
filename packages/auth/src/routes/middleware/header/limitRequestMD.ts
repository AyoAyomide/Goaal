import type { RouteContext } from '../../../types/_interface.ts';
import Echo from '../../../helpers/@response.ts';
import { addressOf } from '../../../helpers/@address.ts';

const limitBy = (name: 'REQUEST_LIMITER' | 'START_LIMITER') => async (c: RouteContext): Promise<Response | void> => {
  const limiter = c.env[name];
  if (limiter && !(await limiter.limit({ key: addressOf(c) })).success) return Echo.Error(429, 'rate limit exceeded');
};

// Rate limits requests per address using REQUEST_LIMITER when configured.
export default limitBy('REQUEST_LIMITER');

// Each start of a sign-in is stored until it ends, so there can be far fewer of them.
export const limitStartMD = limitBy('START_LIMITER');
