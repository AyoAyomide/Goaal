import type { RouteContext } from '../../types/_interface.ts';
import Echo from '../../helpers/@response.ts';
import { firebaseConfirmEmail, firebaseSendEmailVerification } from '../../models/providers/index.ts';

export default class ConfirmEmail {
  constructor(
    private readonly c: RouteContext,
    private readonly mode: 'send' | 'confirm',
  ) {}

  async execute(): Promise<Response> {
    if (this.mode === 'send') {
      const { firebaseIdToken } = this.c.body;
      if (typeof firebaseIdToken !== 'string' || !firebaseIdToken.trim()) {
        return Echo.Error(400, 'firebaseIdToken is required');
      }
      const result = await firebaseSendEmailVerification(this.c.locals.config, firebaseIdToken.trim());
      return Echo.Result(result);
    }

    const { oobCode } = this.c.body;
    if (typeof oobCode !== 'string' || !oobCode.trim()) {
      return Echo.Error(400, 'oobCode is required');
    }
    const result = await firebaseConfirmEmail(this.c.locals.config, oobCode.trim());
    return Echo.Result(result);
  }
}
