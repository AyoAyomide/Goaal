import type { RouteContext } from '../../../types/_interface.ts';
import Echo from '../../../helpers/@response.ts';
import { MAX_PASSWORD_LENGTH } from '../../../constants/index.ts';

// { password }. Runs after validateEmailBodyMD.
export default (c: RouteContext) => {
  const { password } = c.body;
  if (typeof password !== 'string' || !password || password.length > MAX_PASSWORD_LENGTH) return Echo.Error(400, 'password is required');
  c.locals.password = password;
};
