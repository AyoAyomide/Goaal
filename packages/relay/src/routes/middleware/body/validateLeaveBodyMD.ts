import type { RouteContext } from '../../../types/_interface.ts';
import Echo from '../../../helpers/@response.ts';
import { isId } from '../../../helpers/@rules.ts';

// { shareId, memberId }
export default (c: RouteContext) => {
  const { shareId, memberId } = c.body;
  if (!isId(shareId) || !isId(memberId)) return Echo.Error(400, 'invalid leave');
  Object.assign(c.locals, { shareId, memberId });
};
