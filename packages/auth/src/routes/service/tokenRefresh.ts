import type { Locals, RouteContext } from '../../types/_interface.ts';
import { endedCookie } from '../../helpers/@cookies.ts';
import Echo from '../../helpers/@response.ts';
import { authStoreOf } from '../../models/account/index.ts';
import type { TokenBundle } from '../../models/account/authStore.ts';
import { GRANT_KIND } from '../../types/_enums.ts';
import type { StoreResult } from '../../types/_interface.ts';
import browserTokens from './browserTokens.ts';

export default class TokenRefresh {
  constructor(private readonly c: RouteContext) {}

  async execute(): Promise<Response> {
    const { config, refreshToken, webSessionId } = this.c.locals as Locals;
    const store = authStoreOf(this.c.env);
    if (!webSessionId) return Echo.Result(await store.refreshSession(refreshToken, GRANT_KIND.cli));
    const result = await store.refreshSession(refreshToken, GRANT_KIND.web) as StoreResult<TokenBundle>;
    const response = browserTokens(config, result);
    if (result.status === 401) response.headers.append('Set-Cookie', endedCookie(config, webSessionId));
    return response;
  }
}
