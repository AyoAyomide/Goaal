import type { RouteContext } from '../../../types/_interface.ts';
import Echo from '../../../helpers/@response.ts';
import { isSafeId } from '../../../helpers/@rules.ts';

// ?goalId&limit&post&search. A goal ID that no goal can have is answered like a goal without chats.
export default (c: RouteContext) => {
  const goalId = c.url.searchParams.get('goalId');
  if (!goalId) return Echo.Error(400, 'goalId is required.');
  c.locals.goalId = isSafeId(goalId) ? goalId : undefined;
  const text = (name: string): string | undefined => c.url.searchParams.get(name)?.trim().slice(0, 256) || undefined;
  const limit = text('limit');
  if (limit && !(/^\d+$/.test(limit) && Number(limit) >= 1 && Number(limit) <= 100_000)) return Echo.Error(400, 'limit must be a number from 1 to 100000.');
  c.locals.historyPage = { newest: limit ? Number(limit) : undefined, post: text('post'), search: text('search') };
};
