import type { RouteContext } from '../../../types/_interface.ts';
import Echo from '../../../helpers/@response.ts';
import { isId } from '../../../helpers/@rules.ts';

// { memberId }: the member the host removes. Runs after validateShareBodyMD.
export default (c: RouteContext) => {
  if (!isId(c.body.memberId)) return Echo.Error(400, 'invalid member');
  c.locals.memberId = c.body.memberId;
};
