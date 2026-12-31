import type { RouteContext } from '../../../types/_interface.ts';
import Echo from '../../../helpers/@response.ts';
import { FOLLOW_CODE } from '../../../constants/index.ts';
import { isId, isName, isVersion, pickPayload } from '../../../helpers/@rules.ts';

// { shareId, memberId, knownVersion, name?, follow? }. knownVersion 0 means none yet. name is the
// member's encrypted display name: missing keeps the stored one, null removes it.
// follow: the code to send to the server when others change the share; null when nobody looks anymore.
export default (c: RouteContext) => {
  const { shareId, memberId, knownVersion, name, follow } = c.body;
  if (!isId(shareId) || !isId(memberId) || !isVersion(knownVersion, 0)) return Echo.Error(400, 'invalid read');
  if (name !== undefined && name !== null && !isName(name)) return Echo.Error(400, 'invalid name');
  if (follow !== undefined && follow !== null && !(typeof follow === 'string' && FOLLOW_CODE.test(follow))) return Echo.Error(400, 'invalid code');
  Object.assign(c.locals, { shareId, memberId, knownVersion, name: name ? pickPayload(name) : name, follow });
};
