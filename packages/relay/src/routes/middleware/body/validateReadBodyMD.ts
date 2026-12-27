import type { RouteContext } from '../../../types/_interface.ts';
import Echo from '../../../helpers/@response.ts';
import { isId, isName, isVersion, pickPayload } from '../../../helpers/@rules.ts';

// { shareId, memberId, knownVersion, name? }. knownVersion 0 means none yet. name is the
// member's encrypted display name: missing keeps the stored one, null removes it.
export default (c: RouteContext) => {
  const { shareId, memberId, knownVersion, name } = c.body;
  if (!isId(shareId) || !isId(memberId) || !isVersion(knownVersion, 0)) return Echo.Error(400, 'invalid read');
  if (name !== undefined && name !== null && !isName(name)) return Echo.Error(400, 'invalid name');
  Object.assign(c.locals, { shareId, memberId, knownVersion, name: name ? pickPayload(name) : name });
};
