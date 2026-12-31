import type { RouteContext } from '../../../types/_interface.ts';
import Echo from '../../../helpers/@response.ts';
import { textOf } from '../../../helpers/@rules.ts';

// { refreshToken }
export default (c: RouteContext) => {
  const refreshToken = textOf(c.body.refreshToken);
  if (!refreshToken) return Echo.Error(400, 'refreshToken is required');
  c.locals.refreshToken = refreshToken;
};
