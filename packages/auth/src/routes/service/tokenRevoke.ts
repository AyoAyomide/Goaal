import type { Locals, RouteContext } from '../../types/_interface.ts';
import { endedCookie } from '../../helpers/@cookies.ts';
import Echo from '../../helpers/@response.ts';
import { authStoreOf } from '../../models/account/index.ts';

export default class TokenRevoke {
  constructor(private readonly c: RouteContext) {}

  async execute(): Promise<Response> {
    const { config, refreshToken, webSessionId } = this.c.locals as Locals;
    const response = Echo.Result(await authStoreOf(this.c.env).revokeRefreshToken(refreshToken));
    if (webSessionId) response.headers.append('Set-Cookie', endedCookie(config, webSessionId));
    return response;
  }
}
