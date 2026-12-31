import type { RouteContext } from '../../types/_interface.ts';
import Echo from '../../helpers/@response.ts';
import { placeOf } from '../../helpers/@address.ts';
import { authStoreOf } from '../../models/account/index.ts';

export default class CliStart {
  constructor(private readonly c: RouteContext) {}

  async execute(): Promise<Response> {
    const result = await authStoreOf(this.c.env).startCliSession(this.c.locals.label ?? 'Goaal CLI', placeOf(this.c));
    return Echo.Result(result);
  }
}
