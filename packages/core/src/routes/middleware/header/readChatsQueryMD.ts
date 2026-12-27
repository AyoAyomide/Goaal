import type { RouteContext } from '../../../types/_interface.ts';
import Echo from '../../../helpers/@response.ts';
import { isSafeId } from '../../../helpers/@rules.ts';

// ?goalId. One that no goal can have is answered like a goal without chats.
export default (c: RouteContext) => {
  const goalId = c.url.searchParams.get('goalId');
  if (!goalId) return Echo.Error(400, 'goalId is required.');
  c.locals.goalId = isSafeId(goalId) ? goalId : undefined;
};
