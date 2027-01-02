import type { RouteContext } from '../../../types/_interface.ts';
import Echo from '../../../helpers/@response.ts';
import { MAX_NAME_LENGTH } from '../../../constants/index.ts';
import { isNewPassword, NEW_PASSWORD_RULE, textOf } from '../../../helpers/@rules.ts';

// { password, displayName? }. Runs after validateEmailBodyMD.
export default (c: RouteContext) => {
  const { password, displayName } = c.body;
  if (!isNewPassword(password)) return Echo.Error(400, `password ${NEW_PASSWORD_RULE}`);
  Object.assign(c.locals, { password, displayName: textOf(displayName).slice(0, MAX_NAME_LENGTH) || undefined });
};
