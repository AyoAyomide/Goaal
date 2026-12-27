import type { RouteContext } from '../../../types/_interface.ts';
import Echo from '../../../helpers/@response.ts';
import { isId, isPayload, isVersion, pickPayload } from '../../../helpers/@rules.ts';

// { shareId, memberId, baseVersion, payload }. baseVersion is the version the edit starts from.
export default (c: RouteContext) => {
  const { shareId, memberId, baseVersion, payload } = c.body;
  if (!isId(shareId) || !isId(memberId) || !isPayload(payload) || !isVersion(baseVersion, 1)) return Echo.Error(400, 'invalid update');
  Object.assign(c.locals, { shareId, memberId, baseVersion, payload: pickPayload(payload) });
};
