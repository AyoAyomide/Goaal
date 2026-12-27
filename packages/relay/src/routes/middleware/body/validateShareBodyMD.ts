import type { RouteContext } from '../../../types/_interface.ts';
import Echo from '../../../helpers/@response.ts';
import { isId } from '../../../helpers/@rules.ts';

// { shareId }: host calls (members, stop, remove).
export default (c: RouteContext) => {
  if (!isId(c.body.shareId)) return Echo.Error(400, 'invalid share ID');
  c.locals.shareId = c.body.shareId;
};
