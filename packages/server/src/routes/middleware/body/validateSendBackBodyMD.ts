import type { RouteContext } from '../../../types/_interface.ts';
import Echo from '../../../helpers/@response.ts';
import { isSafeId } from '../../../helpers/@rules.ts';

export default (c: RouteContext) => {
  const { goalId, sendBack } = c.body;
  if (!isSafeId(goalId) || !isSafeId(sendBack)) return Echo.Error(400, 'Invalid ID.');
  Object.assign(c.locals, { goalId, taskId: sendBack });
};
