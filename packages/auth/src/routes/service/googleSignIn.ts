import type { RouteContext } from '../../types/_interface.ts';
import Echo from '../../helpers/@response.ts';
import { authStoreOf } from '../../models/account/index.ts';
import { firebaseLookupIdToken, firebaseSignInWithGoogle } from '../../models/providers/index.ts';

export default class GoogleSignIn {
  constructor(private readonly c: RouteContext) {}

  async execute(): Promise<Response> {
    const { idToken, firebaseIdToken, requestUri } = this.c.body;

    // Supports either a Google OAuth ID token (exchanged via Firebase signInWithIdp)
    // or a Firebase ID token obtained from a client Google sign-in flow.
    if (typeof idToken === 'string' && idToken.trim()) {
      const result = await firebaseSignInWithGoogle(
        this.c.locals.config,
        idToken.trim(),
        typeof requestUri === 'string' ? requestUri.trim() : undefined,
      );
      if (result.status !== 200 || !result.data) {
        return Echo.Error(result.status, result.errors ?? 'google sign-in failed');
      }
      const signedIn = await authStoreOf(this.c.env).signInWithIdentity(result.data.identity);
      if (signedIn.status !== 200 || !signedIn.data) return Echo.Result(signedIn);
      return Echo.Passed({ ...signedIn.data, firebaseIdToken: result.data.firebaseIdToken });
    }

    if (typeof firebaseIdToken === 'string' && firebaseIdToken.trim()) {
      const lookup = await firebaseLookupIdToken(this.c.locals.config, firebaseIdToken.trim());
      if (lookup.status !== 200 || !lookup.data) {
        return Echo.Error(lookup.status, lookup.errors ?? 'invalid firebase token');
      }
      const signedIn = await authStoreOf(this.c.env).signInWithIdentity(lookup.data);
      if (signedIn.status !== 200 || !signedIn.data) return Echo.Result(signedIn);
      return Echo.Passed({ ...signedIn.data, firebaseIdToken: firebaseIdToken.trim() });
    }

    return Echo.Error(400, 'idToken or firebaseIdToken is required');
  }
}
