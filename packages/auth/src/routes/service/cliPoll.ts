import type { RouteContext } from '../../types/_interface.ts';
import Echo from '../../helpers/@response.ts';
import { authStoreOf } from '../../models/account/index.ts';

export default class CliPoll {
  constructor(private readonly c: RouteContext) {}

  async execute(): Promise<Response> {
    const { sessionId, pollSecret } = this.c.body;
    if (typeof sessionId !== 'string' || !sessionId.trim() || typeof pollSecret !== 'string' || !pollSecret.trim()) {
      return Echo.Error(400, 'sessionId and pollSecret are required');
    }
    const result = await authStoreOf(this.c.env).pollCliSession(sessionId.trim(), pollSecret.trim());
    return Echo.Result(result);
  }
}
