import type { RouteContext } from '../../types/_interface.ts';
import Echo from '../../helpers/@response.ts';
import { authStoreOf } from '../../models/account/index.ts';
import { exchangeOidcCode } from '../../models/providers/index.ts';

export default class OidcCallback {
  constructor(private readonly c: RouteContext) {}

  async execute(): Promise<Response> {
    const { code, state } = this.c.body;
    if (typeof code !== 'string' || !code.trim() || typeof state !== 'string' || !state.trim()) {
      return Echo.Error(400, 'code and state are required');
    }

    const store = authStoreOf(this.c.env);
    const consumed = await store.consumeOidcState(state.trim());
    if (consumed.status !== 200 || !consumed.data) {
      return Echo.Error(consumed.status, consumed.errors ?? 'invalid state');
    }

    const identity = await exchangeOidcCode(this.c.locals.config, {
      code: code.trim(),
      codeVerifier: consumed.data.codeVerifier,
      nonce: consumed.data.nonce,
      redirectUri: consumed.data.redirectUri,
    });
    if (identity.status !== 200 || !identity.data) {
      return Echo.Error(identity.status, identity.errors ?? 'openid sign-in failed');
    }

    // If this OIDC flow was started from /v1/account/link, attach the new identity to that Goaal user.
    if (consumed.data.linkUserId) {
      const linked = await store.linkIdentity(consumed.data.linkUserId, identity.data);
      return Echo.Result(linked);
    }

    const signedIn = await store.signInWithIdentity(identity.data);
    return Echo.Result(signedIn);
  }
}
