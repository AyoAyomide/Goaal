import type { Locals, RouteContext } from '../../types/_interface.ts';
import Echo from '../../helpers/@response.ts';
import { authStoreOf } from '../../models/account/index.ts';
import { firebaseLookupIdToken, firebaseSignInWithGoogle } from '../../models/providers/index.ts';
import { PROVIDER } from '../../types/_enums.ts';

export default class GoogleSignIn {
  constructor(private readonly c: RouteContext) {}

  async execute(): Promise<Response> {
    const { config, googleIdToken, firebaseIdToken, requestUri, nonce } = this.c.locals as Required<Locals>;
    const mayCreate = config.provider === PROVIDER.firebase;

    // Supports either a Google OAuth ID token (exchanged via Firebase signInWithIdp)
    // or a Firebase ID token obtained from a client Google sign-in flow.
    if (googleIdToken) {
      const result = await firebaseSignInWithGoogle(config, googleIdToken, requestUri, nonce);
      if (result.status !== 200 || !result.data) {
        return Echo.Error(result.status, result.errors ?? 'google sign-in failed');
      }
      const signedIn = await authStoreOf(this.c.env).signInWithIdentity(result.data.identity, mayCreate);
      if (signedIn.status !== 200 || !signedIn.data) return Echo.Result(signedIn);
      return Echo.Passed({ ...signedIn.data, firebaseIdToken: result.data.firebaseIdToken });
    }

    const lookup = await firebaseLookupIdToken(config, firebaseIdToken);
    if (lookup.status !== 200 || !lookup.data) {
      return Echo.Error(lookup.status, lookup.errors ?? 'invalid firebase token');
    }
    const signedIn = await authStoreOf(this.c.env).signInWithIdentity(lookup.data, mayCreate);
    if (signedIn.status !== 200 || !signedIn.data) return Echo.Result(signedIn);
    return Echo.Passed({ ...signedIn.data, firebaseIdToken });
  }
}
