import type { RouteContext } from '../../types/_interface.ts';
import Echo from '../../helpers/@response.ts';
import { authStoreOf } from '../../models/account/index.ts';

export default class AccountUnlink {
  constructor(private readonly c: RouteContext) {}

  async execute(): Promise<Response> {
    const { providerKey } = this.c.body;
    if (typeof providerKey !== 'string' || !providerKey.trim()) {
      return Echo.Error(400, 'providerKey is required');
    }
    const result = await authStoreOf(this.c.env).unlinkIdentity(this.c.locals.userId!, providerKey.trim());
    return Echo.Result(result);
  }
}
