import type { RouteContext } from '../../types/_interface.ts';
import Echo from '../../helpers/@response.ts';
import { authStoreOf } from '../../models/account/index.ts';
import { buildOidcAuthorizeUrl, firebaseLookupIdToken } from '../../models/providers/index.ts';
import { PROVIDER } from '../../types/_enums.ts';

// Links a new sign-in provider to the signed-in Goaal user ID, so the person keeps
// the same Goaal user ID (and all their goals) when switching or adding providers.
export default class AccountLink {
  constructor(private readonly c: RouteContext) {}

  async execute(): Promise<Response> {
    const userId = this.c.locals.userId!;
    const { provider, firebaseIdToken, redirectUri } = this.c.body;

    if (provider === PROVIDER.firebase) {
      if (typeof firebaseIdToken !== 'string' || !firebaseIdToken.trim()) {
        return Echo.Error(400, 'firebaseIdToken is required');
      }
      const lookup = await firebaseLookupIdToken(this.c.locals.config, firebaseIdToken.trim());
      if (lookup.status !== 200 || !lookup.data) {
        return Echo.Error(lookup.status, lookup.errors ?? 'invalid firebase token');
      }
      const linked = await authStoreOf(this.c.env).linkIdentity(userId, lookup.data);
      return Echo.Result(linked);
    }

    if (provider === PROVIDER.oidc) {
      const cfg = this.c.locals.config;
      if (!cfg.oidc.configured) {
        return Echo.Error(503, 'openid provider is not configured');
      }
      const targetRedirect = typeof redirectUri === 'string' && redirectUri.trim()
        ? redirectUri.trim()
        : cfg.oidc.redirectUri;
      if (targetRedirect !== cfg.oidc.redirectUri) {
        let origin = '';
        try { origin = new URL(targetRedirect).origin; } catch { /* Invalid URL. */ }
        if (!origin || !cfg.allowedOrigins.includes(origin)) {
          return Echo.Error(400, 'redirectUri is not allowed');
        }
      }
      const stateRecord = await authStoreOf(this.c.env).createOidcState(targetRedirect, userId);
      const built = await buildOidcAuthorizeUrl(cfg, {
        state: stateRecord.state,
        codeVerifier: stateRecord.codeVerifier,
        nonce: stateRecord.nonce,
        redirectUri: targetRedirect,
      });
      return Echo.Result(built);
    }

    return Echo.Error(400, 'provider must be firebase or oidc');
  }
}
