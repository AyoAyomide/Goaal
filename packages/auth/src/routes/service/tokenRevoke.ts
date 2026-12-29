import type { RouteContext } from '../../types/_interface.ts';
import Echo from '../../helpers/@response.ts';
import { authStoreOf } from '../../models/account/index.ts';

export default class TokenRevoke {
  constructor(private readonly c: RouteContext) {}

  async execute(): Promise<Response> {
    const { refreshToken } = this.c.body;
    if (typeof refreshToken !== 'string' || !refreshToken.trim()) {
      return Echo.Error(400, 'refreshToken is required');
    }
    const result = await authStoreOf(this.c.env).revokeRefreshToken(refreshToken.trim());
    return Echo.Result(result);
  }
}
