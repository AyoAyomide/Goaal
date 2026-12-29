import type { RouteContext } from '../../types/_interface.ts';
import Echo from '../../helpers/@response.ts';
import { authStoreOf } from '../../models/account/index.ts';

export default class CliGrants {
  constructor(private readonly c: RouteContext) {}

  async execute(): Promise<Response> {
    const result = await authStoreOf(this.c.env).listCliGrants(this.c.locals.userId!);
    return Echo.Result(result);
  }
}
