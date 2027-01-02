import type { Locals, RouteContext } from '../../types/_interface.ts';
import { hashToken, randomToken } from '../../helpers/@crypto.ts';
import { logger } from '../../helpers/@logger.ts';
import { hashPassword } from '../../helpers/@password.ts';
import Echo from '../../helpers/@response.ts';
import { authStoreOf } from '../../models/account/index.ts';
import { goaalSendConfirm, goaalSendReset } from '../../models/providers/index.ts';
import { EMAIL_KIND } from '../../types/_enums.ts';

// Signs nobody in: that requires confirming the email address first.
// Always returns { checkEmail: true, emailToken } with constant hashing time so nobody can enumerate accounts.
export default class PasswordSignUp {
  constructor(private readonly c: RouteContext) {}

  async execute(): Promise<Response> {
    const { config, email, password, displayName } = this.c.locals as Required<Locals>;
    const store = authStoreOf(this.c.env);
    const hash = await hashPassword(password, config.passwords);
    const emailToken = randomToken();
    const emailTokenHash = await hashToken(emailToken);
    const againExpiresAt = Date.now() + config.resetLinkMs;

    if (await store.hasAccount(email)) {
      await store.saveResetAgainCode(emailTokenHash, email, againExpiresAt);
      if (await store.mayEmail(EMAIL_KIND.reset, email)) {
        this.c.ctx.waitUntil(goaalSendReset(config, store, email));
      }
    } else if (await store.mayEmail(EMAIL_KIND.confirm, email)) {
      const signUpId = await store.signUpHere(email, hash, displayName, Date.now() + config.confirmLinkMs);
      if (signUpId) {
        await store.saveSignUpCode(emailTokenHash, 'again', signUpId, againExpiresAt);
        this.c.ctx.waitUntil(goaalSendConfirm(config, store, signUpId).then(sent => {
          if (sent.status !== 200) logger.error({ route: 'signup', error: `email not sent: ${sent.errors}` });
        }));
      } else {
        await store.saveResetAgainCode(emailTokenHash, email, againExpiresAt);
      }
    } else {
      await store.saveAgainCode(emailTokenHash, email, againExpiresAt);
    }
    return Echo.Passed({ checkEmail: true, emailToken });
  }
}
