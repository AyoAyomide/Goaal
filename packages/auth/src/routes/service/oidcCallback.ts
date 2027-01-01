import type { Locals, RouteContext } from '../../types/_interface.ts';
import Echo from '../../helpers/@response.ts';
import { authStoreOf } from '../../models/account/index.ts';
import { exchangeOidcCode } from '../../models/providers/index.ts';
import { PROVIDER } from '../../types/_enums.ts';

export default class OidcCallback {
  constructor(private readonly c: RouteContext) {}

  async execute(): Promise<Response> {
    const { config, code, state, browserSecret } = this.c.locals as Required<Locals>;
    // Only there when someone is signed in.
    const { userId } = this.c.locals;

    const store = authStoreOf(this.c.env);
    const consumed = await store.consumeOidcState(state, browserSecret, userId);
    if (consumed.status !== 200 || !consumed.data) {
      return Echo.Error(consumed.status, consumed.errors ?? 'invalid state');
    }

    const identity = await exchangeOidcCode(config, {
      code,
      codeVerifier: consumed.data.codeVerifier,
      nonce: consumed.data.nonce,
      redirectUri: consumed.data.redirectUri,
    });
    if (identity.status !== 200 || !identity.data) {
      return Echo.Error(identity.status, identity.errors ?? 'openid sign-in failed');
    }

    // If this OIDC flow was started from /v1/account/link, attach the new identity to that Goaal user.
    // The store checked that this same person is signed in here.
    if (consumed.data.linkUserId) {
      const linked = await store.linkIdentity(consumed.data.linkUserId, identity.data);
      return Echo.Result(linked);
    }

    // The page asked for a new check, and would ask again and again.
    if (consumed.data.again && Date.now() - identity.data.checkedAt! > config.recentSignInMs) {
      return Echo.Error(403, identity.data.checkedAt ? 'the openid service did not ask who you are again' : 'the openid service does not say when it last asked who you are (auth_time)');
    }

    const signedIn = await store.signInWithIdentity(identity.data, config.provider === PROVIDER.oidc);
    return Echo.Result(signedIn);
  }
}
