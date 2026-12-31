import type { RouteContext } from '../../../types/_interface.ts';
import Echo from '../../../helpers/@response.ts';
import { isNewPassword, NEW_PASSWORD_RULE } from '../../../helpers/@rules.ts';

// { newPassword }. Runs after validateOobCodeBodyMD.
export default (c: RouteContext) => {
  if (!isNewPassword(c.body.newPassword)) return Echo.Error(400, `newPassword ${NEW_PASSWORD_RULE}`);
  c.locals.password = c.body.newPassword;
};
