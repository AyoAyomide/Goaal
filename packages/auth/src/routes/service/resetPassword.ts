import type { RouteContext } from '../../types/_interface.ts';
import {
  EMAIL_PATTERN,
  MAX_EMAIL_LENGTH,
  MAX_PASSWORD_LENGTH,
  MIN_PASSWORD_LENGTH,
} from '../../constants/index.ts';
import Echo from '../../helpers/@response.ts';
import { firebaseConfirmPasswordReset, firebaseSendPasswordReset } from '../../models/providers/index.ts';

export default class ResetPassword {
  constructor(
    private readonly c: RouteContext,
    private readonly mode: 'send' | 'confirm',
  ) {}

  async execute(): Promise<Response> {
    if (this.mode === 'send') {
      const { email } = this.c.body;
      if (typeof email !== 'string' || email.length > MAX_EMAIL_LENGTH || !EMAIL_PATTERN.test(email.trim())) {
        return Echo.Error(400, 'valid email is required');
      }
      const result = await firebaseSendPasswordReset(this.c.locals.config, email.trim());
      return Echo.Result(result);
    }

    const { oobCode, newPassword } = this.c.body;
    if (typeof oobCode !== 'string' || !oobCode.trim()) {
      return Echo.Error(400, 'oobCode is required');
    }
    if (typeof newPassword !== 'string' || newPassword.length < MIN_PASSWORD_LENGTH || newPassword.length > MAX_PASSWORD_LENGTH) {
      return Echo.Error(400, `newPassword must be between ${MIN_PASSWORD_LENGTH} and ${MAX_PASSWORD_LENGTH} characters`);
    }
    const result = await firebaseConfirmPasswordReset(this.c.locals.config, oobCode.trim(), newPassword);
    return Echo.Result(result);
  }
}
