import type { Locals, RouteContext } from '../../types/_interface.ts';
import Echo from '../../helpers/@response.ts';
import { authStoreOf } from '../../models/account/index.ts';
import { goaalConfirmReset, goaalSendReset } from '../../models/providers/index.ts';
import { EMAIL_KIND } from '../../types/_enums.ts';

export default class ResetPassword {
  constructor(
    private readonly c: RouteContext,
    private readonly mode: 'send' | 'confirm',
  ) {}

  async execute(): Promise<Response> {
    const { config, email, oobCode, password } = this.c.locals as Required<Locals>;
    const store = authStoreOf(this.c.env);
    if (this.mode === 'send') {
      if (await store.mayEmail(EMAIL_KIND.reset, email)) {
        this.c.ctx.waitUntil(goaalSendReset(config, store, email));
      }
      return Echo.Passed({ sent: true });
    }

    return Echo.Result(await goaalConfirmReset(config, store, oobCode, password));
  }
}
