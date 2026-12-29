import type { RouteContext } from '../../types/_interface.ts';
import Echo from '../../helpers/@response.ts';
import { authStoreOf } from '../../models/account/index.ts';

export default class TokenMe {
  constructor(private readonly c: RouteContext) {}

  async execute(): Promise<Response> {
    const result = await authStoreOf(this.c.env).verifyAccessToken(this.c.locals.bearerToken!);
    return Echo.Result(result);
  }
}
