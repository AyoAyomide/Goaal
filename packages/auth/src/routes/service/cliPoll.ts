import type { Locals, RouteContext } from '../../types/_interface.ts';
import Echo from '../../helpers/@response.ts';
import { authStoreOf } from '../../models/account/index.ts';

export default class CliPoll {
  constructor(private readonly c: RouteContext) {}

  async execute(): Promise<Response> {
    const { sessionId, pollSecret } = this.c.locals as Required<Locals>;
    return Echo.Result(await authStoreOf(this.c.env).pollCliSession(sessionId, pollSecret));
  }
}
