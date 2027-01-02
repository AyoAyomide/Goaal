import type { GoalEnv, Middleware } from '../../../types/_interface.ts';
import Echo from '../../../helpers/@response.ts';
import { isSafeId } from '../../../helpers/@rules.ts';

// Either a task that goes back from Review, or a message that a person wrote.
const check: Middleware<GoalEnv> = async (c, next) => {
  const { goalId, sendBack, post } = c.var.body!;
  if (!isSafeId(goalId)) return Echo.Error(400, 'Invalid ID.');
  c.set('goalId', goalId);
  if (post === undefined) {
    if (!isSafeId(sendBack)) return Echo.Error(400, 'Invalid ID.');
    c.set('taskId', sendBack);
    return next();
  }
  const { id, body, replyTo = null } = (post ?? {}) as Record<string, unknown>;
  if (!isSafeId(id) || (replyTo !== null && !isSafeId(replyTo))) return Echo.Error(400, 'Invalid ID.');
  if (typeof body !== 'string' || !body.trim()) return Echo.Error(400, 'Write a message first.');
  c.set('post', { id, body: body.trim(), replyTo });
  await next();
};

export default check;
