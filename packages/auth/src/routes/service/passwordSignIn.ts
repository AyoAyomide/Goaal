import type { RouteContext } from '../../types/_interface.ts';
import { EMAIL_PATTERN, MAX_EMAIL_LENGTH, MAX_PASSWORD_LENGTH } from '../../constants/index.ts';
import Echo from '../../helpers/@response.ts';
import { authStoreOf } from '../../models/account/index.ts';
import { firebaseSignInWithPassword } from '../../models/providers/index.ts';

export default class PasswordSignIn {
  constructor(private readonly c: RouteContext) {}

  async execute(): Promise<Response> {
    const { email, password } = this.c.body;
    if (typeof email !== 'string' || email.length > MAX_EMAIL_LENGTH || !EMAIL_PATTERN.test(email.trim())) {
      return Echo.Error(400, 'valid email is required');
    }
    if (typeof password !== 'string' || !password || password.length > MAX_PASSWORD_LENGTH) {
      return Echo.Error(400, 'password is required');
    }

    const result = await firebaseSignInWithPassword(this.c.locals.config, email.trim(), password);
    if (result.status !== 200 || !result.data) {
      return Echo.Error(result.status, result.errors ?? 'sign-in failed');
    }

    const signedIn = await authStoreOf(this.c.env).signInWithIdentity(result.data.identity);
    if (signedIn.status !== 200 || !signedIn.data) return Echo.Result(signedIn);

    return Echo.Passed({
      ...signedIn.data,
      firebaseIdToken: result.data.firebaseIdToken,
    });
  }
}
