import type { RouteContext } from '../../types/_interface.ts';
import Echo from '../../helpers/@response.ts';
import { authStoreOf } from '../../models/account/index.ts';
import { buildOidcAuthorizeUrl } from '../../models/providers/index.ts';

export default class OidcStart {
  constructor(private readonly c: RouteContext) {}

  async execute(): Promise<Response> {
    const cfg = this.c.locals.config;
    if (!cfg.oidc.configured) {
      return Echo.Error(503, 'openid provider is not configured');
    }

    const requestedRedirect = typeof this.c.body.redirectUri === 'string' && this.c.body.redirectUri.trim()
      ? this.c.body.redirectUri.trim()
      : cfg.oidc.redirectUri;

    // Only allow redirecting back to a configured allowed origin or the configured OIDC_REDIRECT_URI.
    if (requestedRedirect !== cfg.oidc.redirectUri) {
      let origin = '';
      try { origin = new URL(requestedRedirect).origin; } catch { /* Invalid URL. */ }
      if (!origin || !cfg.allowedOrigins.includes(origin)) {
        return Echo.Error(400, 'redirectUri is not allowed');
      }
    }

    const stateRecord = await authStoreOf(this.c.env).createOidcState(requestedRedirect);
    const built = await buildOidcAuthorizeUrl(cfg, {
      state: stateRecord.state,
      codeVerifier: stateRecord.codeVerifier,
      nonce: stateRecord.nonce,
      redirectUri: requestedRedirect,
    });
    return Echo.Result(built);
  }
}
