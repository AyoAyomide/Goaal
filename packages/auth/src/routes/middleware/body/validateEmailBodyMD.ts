import type { RouteContext } from '../../../types/_interface.ts';
import Echo from '../../../helpers/@response.ts';
import { isEmail } from '../../../helpers/@rules.ts';

// { email }
export default (c: RouteContext) => {
  if (!isEmail(c.body.email)) return Echo.Error(400, 'valid email is required');
  c.locals.email = c.body.email.trim();
};
