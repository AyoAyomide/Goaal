import type { RouteContext } from '../../types/_interface.ts';
import {
  EMAIL_PATTERN,
  MAX_EMAIL_LENGTH,
  MAX_PASSWORD_LENGTH,
  MIN_PASSWORD_LENGTH,
} from '../../constants/index.ts';
import Echo from '../../helpers/@response.ts';
import { authStoreOf } from '../../models/account/index.ts';
import { firebaseSendEmailVerification, firebaseSignUp } from '../../models/providers/index.ts';

export default class PasswordSignUp {
  constructor(private readonly c: RouteContext) {}

  async execute(): Promise<Response> {
    const { email, password, displayName, sendVerification } = this.c.body;
    if (typeof email !== 'string' || email.length > MAX_EMAIL_LENGTH || !EMAIL_PATTERN.test(email.trim())) {
      return Echo.Error(400, 'valid email is required');
    }
    if (typeof password !== 'string' || password.length < MIN_PASSWORD_LENGTH || password.length > MAX_PASSWORD_LENGTH) {
      return Echo.Error(400, `password must be between ${MIN_PASSWORD_LENGTH} and ${MAX_PASSWORD_LENGTH} characters`);
    }
    const cleanName = typeof displayName === 'string' && displayName.trim() ? displayName.trim().slice(0, 80) : undefined;

    const created = await firebaseSignUp(this.c.locals.config, email.trim(), password, cleanName);
    if (created.status !== 200 || !created.data) {
      return Echo.Error(created.status, created.errors ?? 'sign-up failed');
    }

    if (sendVerification !== false) {
      await firebaseSendEmailVerification(this.c.locals.config, created.data.firebaseIdToken);
    }

    const signedIn = await authStoreOf(this.c.env).signInWithIdentity(created.data.identity);
    if (signedIn.status !== 200 || !signedIn.data) return Echo.Result(signedIn);

    return Echo.Passed({
      ...signedIn.data,
      firebaseIdToken: created.data.firebaseIdToken,
    });
  }
}
