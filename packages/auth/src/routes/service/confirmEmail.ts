import type { Locals, RouteContext } from '../../types/_interface.ts';
import { hashToken } from '../../helpers/@crypto.ts';
import Echo from '../../helpers/@response.ts';
import { authStoreOf } from '../../models/account/index.ts';
import { goaalConfirmEmail, goaalSendConfirm, goaalSendReset } from '../../models/providers/index.ts';
import { EMAIL_KIND } from '../../types/_enums.ts';

const TOO_MANY = 'this address got enough emails; try again in an hour';

export default class ConfirmEmail {
  constructor(
    private readonly c: RouteContext,
    private readonly mode: 'send' | 'confirm',
  ) {}

  async execute(): Promise<Response> {
    const { config, emailToken, oobCode } = this.c.locals as Required<Locals>;
    const store = authStoreOf(this.c.env);
    if (this.mode === 'send') {
      const asked = await store.resendOfToken(await hashToken(emailToken));
      if (!asked) return Echo.Error(401, 'sign up again to get this email');
      if (asked.kind === 'reset') {
        if (!await store.mayEmail(EMAIL_KIND.reset, asked.email)) return Echo.Error(429, TOO_MANY);
        return Echo.Result(await goaalSendReset(config, store, asked.email));
      }
      if (!await store.mayEmail(EMAIL_KIND.confirm, asked.email)) return Echo.Error(429, TOO_MANY);
      if (!asked.signUpId) return Echo.Error(429, TOO_MANY);
      return Echo.Result(await goaalSendConfirm(config, store, asked.signUpId));
    }

    const result = await goaalConfirmEmail(store, oobCode);
    if (result.status !== 200 || !result.data) return Echo.Result(result);
    return Echo.Passed({ confirmed: true, email: result.data.email });
  }
}
