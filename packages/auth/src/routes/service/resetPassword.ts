import type { Locals, RouteContext } from '../../types/_interface.ts';
import Echo from '../../helpers/@response.ts';
import { authStoreOf } from '../../models/account/index.ts';
import { firebaseConfirmPasswordReset, firebaseSendPasswordReset } from '../../models/providers/index.ts';
import { EMAIL_KIND, PROVIDER } from '../../types/_enums.ts';

export default class ResetPassword {
  constructor(
    private readonly c: RouteContext,
    private readonly mode: 'send' | 'confirm',
  ) {}

  async execute(): Promise<Response> {
    const { config, email, oobCode, password } = this.c.locals as Required<Locals>;
    const store = authStoreOf(this.c.env);
    if (this.mode === 'send') {
      // The same answer as always: the limit is nobody's business but the owner's.
      if (!await store.mayEmail(EMAIL_KIND.reset, email)) return Echo.Passed({ sent: true });
      return Echo.Result(await firebaseSendPasswordReset(config, email));
    }

    const result = await firebaseConfirmPasswordReset(config, oobCode, password);
    if (result.status !== 200 || !result.data) return Echo.Result(result);
    await store.passwordChanged(PROVIDER.firebase, result.data.email);
    return Echo.Result(result);
  }
}
