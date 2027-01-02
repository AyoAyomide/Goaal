import type { RouteContext } from '../../../types/_interface.ts';
import Echo from '../../../helpers/@response.ts';
import { textOf } from '../../../helpers/@rules.ts';

// { sessionId, pollSecret }
export default (c: RouteContext) => {
  const [sessionId, pollSecret] = [textOf(c.body.sessionId), textOf(c.body.pollSecret)];
  if (!sessionId || !pollSecret) return Echo.Error(400, 'sessionId and pollSecret are required');
  Object.assign(c.locals, { sessionId, pollSecret });
};
