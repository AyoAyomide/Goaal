import type { RouteContext } from '../../../types/_interface.ts';
import Echo from '../../../helpers/@response.ts';
import { CLI_CODE_PATTERN } from '../../../constants/index.ts';
import { textOf } from '../../../helpers/@rules.ts';

// { userCode }: the code that a command shows.
export default (c: RouteContext) => {
  const userCode = textOf(c.body.userCode).toUpperCase();
  if (!CLI_CODE_PATTERN.test(userCode)) return Echo.Error(400, 'valid userCode is required');
  c.locals.userCode = userCode;
};
