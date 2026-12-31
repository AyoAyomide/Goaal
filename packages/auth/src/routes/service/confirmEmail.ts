import type { Locals, RouteContext } from '../../types/_interface.ts';
import Echo from '../../helpers/@response.ts';
import { authStoreOf } from '../../models/account/index.ts';
import { firebaseConfirmEmail, firebaseLookupIdToken, firebaseSendEmailVerification } from '../../models/providers/index.ts';
import { EMAIL_KIND } from '../../types/_enums.ts';

export default class ConfirmEmail {
  constructor(
    private readonly c: RouteContext,
    private readonly mode: 'send' | 'confirm',
  ) {}

  async execute(): Promise<Response> {
    const { config, firebaseIdToken, oobCode } = this.c.locals as Required<Locals>;
    if (this.mode === 'send') {
      const found = await firebaseLookupIdToken(config, firebaseIdToken);
      if (!found.data?.email) return Echo.Error(found.data ? 401 : found.status, found.errors);
      if (!await authStoreOf(this.c.env).mayEmail(EMAIL_KIND.confirm, found.data.email)) return Echo.Error(429, 'this address got enough emails; try again in an hour');
      return Echo.Result(await firebaseSendEmailVerification(config, firebaseIdToken));
    }

    const result = await firebaseConfirmEmail(config, oobCode);
    if (result.status !== 200 || !result.data) return Echo.Result(result);
    // Now they can sign in. Only then does Goaal store something about them.
    return Echo.Passed({ confirmed: true, email: result.data.email });
  }
}
