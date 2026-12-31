import type { Locals, RouteContext } from '../../types/_interface.ts';
import { logger } from '../../helpers/@logger.ts';
import Echo from '../../helpers/@response.ts';
import { authStoreOf } from '../../models/account/index.ts';
import { firebaseSendEmailVerification, firebaseSendPasswordReset, firebaseSignUp } from '../../models/providers/index.ts';
import { EMAIL_KIND } from '../../types/_enums.ts';

// Signs nobody in: that takes a confirmed email. The answer is the same for an address that has an account, so nobody
// can find out here who has one. Its owner gets an email in both cases: to confirm the address, or to set a new password.
export default class PasswordSignUp {
  constructor(private readonly c: RouteContext) {}

  async execute(): Promise<Response> {
    const { config, email, password, displayName } = this.c.locals as Required<Locals>;
    const created = await firebaseSignUp(config, email, password, displayName);
    if (!created.data) return Echo.Error(created.status, created.errors);

    const { hasAccount, firebaseIdToken } = created.data;
    if (await authStoreOf(this.c.env).mayEmail(hasAccount ? EMAIL_KIND.reset : EMAIL_KIND.confirm, email)) {
      const sent = hasAccount
        ? await firebaseSendPasswordReset(config, email)
        : await firebaseSendEmailVerification(config, firebaseIdToken);
      // Not in the answer: only one of the two may have failed. Signing in offers the email again.
      if (sent.status !== 200) logger.error({ route: 'signup', error: `email not sent: ${sent.status}` });
    }
    return Echo.Passed({ checkEmail: true });
  }
}
