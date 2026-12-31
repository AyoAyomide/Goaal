import type { RouteContext } from '../../../types/_interface.ts';
import Echo from '../../../helpers/@response.ts';
import { textOf } from '../../../helpers/@rules.ts';

// { oobCode }: the code in a link that Firebase sent by email.
export default (c: RouteContext) => {
  const oobCode = textOf(c.body.oobCode);
  if (!oobCode) return Echo.Error(400, 'oobCode is required');
  c.locals.oobCode = oobCode;
};
