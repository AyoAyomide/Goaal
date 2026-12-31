import type { RouteContext } from '../../../types/_interface.ts';
import Echo from '../../../helpers/@response.ts';
import { textOf } from '../../../helpers/@rules.ts';

// { identityId } or { providerKey }
export default (c: RouteContext) => {
  const linked = textOf(c.body.identityId ?? c.body.providerKey);
  if (!linked) return Echo.Error(400, 'identityId or providerKey is required');
  c.locals.linked = linked;
};
