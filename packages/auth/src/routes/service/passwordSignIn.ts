import type { Locals, RouteContext } from '../../types/_interface.ts';
import Echo from '../../helpers/@response.ts';
import { isConfirmed } from '../../helpers/@rules.ts';
import { authStoreOf } from '../../models/account/index.ts';
import { firebaseSignInWithPassword } from '../../models/providers/index.ts';
import { PROVIDER } from '../../types/_enums.ts';

export default class PasswordSignIn {
  constructor(private readonly c: RouteContext) {}

  async execute(): Promise<Response> {
    const { config, email, password } = this.c.locals as Required<Locals>;

    const store = authStoreOf(this.c.env);
    const result = await firebaseSignInWithPassword(config, email, password);
    if (result.status !== 401) await store.endPasswordTry(email, result.status === 200);
    if (result.status !== 200 || !result.data) {
      return Echo.Error(result.status, result.errors ?? 'sign-in failed');
    }

    const { identity, firebaseIdToken } = result.data;
    const signedIn = await store.signInWithIdentity(identity, config.provider === PROVIDER.firebase);
    if (signedIn.status !== 200 || !signedIn.data) {
      // With this token of Firebase, the page can ask for the email again.
      return Echo.Error(signedIn.status, signedIn.errors, isConfirmed(identity) ? {} : { firebaseIdToken });
    }

    return Echo.Passed({ ...signedIn.data, firebaseIdToken });
  }
}
