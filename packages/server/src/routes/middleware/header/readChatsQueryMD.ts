import type { GoalEnv, Middleware } from '../../../types/_interface.ts';
import Echo from '../../../helpers/@response.ts';
import { isSafeId } from '../../../helpers/@rules.ts';
import { DEFAULT_CHAT_HISTORY_LIMIT, MAX_CHAT_HISTORY_LIMIT } from '../../../models/chat-history.ts';

// ?goalId&limit&post&search. A goal ID that no goal can have is answered like a goal without chats.
const check: Middleware<GoalEnv> = async (c, next) => {
  const goalId = c.req.query('goalId');
  if (!goalId) return Echo.Error(400, 'goalId is required.');
  c.set('goalId', isSafeId(goalId) ? goalId : undefined);
  const text = (name: string): string | undefined => c.req.query(name)?.trim().slice(0, 256) || undefined;
  const limit = text('limit');
  if (limit && !(/^\d+$/.test(limit) && Number(limit) >= 1 && Number(limit) <= MAX_CHAT_HISTORY_LIMIT)) {
    return Echo.Error(400, `limit must be a number from 1 to ${MAX_CHAT_HISTORY_LIMIT}.`);
  }
  c.set('historyPage', { newest: limit ? Number(limit) : DEFAULT_CHAT_HISTORY_LIMIT, post: text('post'), search: text('search') });
  await next();
};

export default check;
