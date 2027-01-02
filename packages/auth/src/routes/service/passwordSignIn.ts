import type { Locals, RouteContext } from '../../types/_interface.ts';
import { authStoreOf } from '../../models/account/index.ts';
import { goaalSignIn } from '../../models/providers/index.ts';
import browserTokens from './browserTokens.ts';

export default class PasswordSignIn {
  constructor(private readonly c: RouteContext) {}

  async execute(): Promise<Response> {
    const { config, email, password } = this.c.locals as Required<Locals>;
    return browserTokens(config, await goaalSignIn(config, authStoreOf(this.c.env), email, password));
  }
}
