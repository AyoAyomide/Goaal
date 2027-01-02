import type { Locals, RouteContext } from '../../types/_interface.ts';
import Echo from '../../helpers/@response.ts';
import { authStoreOf } from '../../models/account/index.ts';

// Deletes the Goaal account, all its sessions/grants, and its goals on SERVER_URL.
export default class AccountDelete {
  constructor(private readonly c: RouteContext) {}

  async execute(): Promise<Response> {
    const { config, userId } = this.c.locals as Required<Locals>;
    if (!config.serverUrl) return Echo.Error(503, 'SERVER_URL is not set, so the goals can not be deleted');
    return Echo.Result(await authStoreOf(this.c.env).deleteAccount(userId));
  }
}
