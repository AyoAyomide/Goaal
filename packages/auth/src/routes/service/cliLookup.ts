import type { Locals, RouteContext } from '../../types/_interface.ts';
import Echo from '../../helpers/@response.ts';
import { authStoreOf } from '../../models/account/index.ts';

// What waits with this code, for the page that asks the person to approve it.
export default class CliLookup {
  constructor(private readonly c: RouteContext) {}

  async execute(): Promise<Response> {
    const { userCode } = this.c.locals as Required<Locals>;
    return Echo.Result(await authStoreOf(this.c.env).lookUpCliSession(userCode) as { status: number; data?: Record<string, unknown>; errors?: string });
  }
}
