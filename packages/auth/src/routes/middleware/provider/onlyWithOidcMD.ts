import type { RouteContext } from '../../../types/_interface.ts';
import Echo from '../../../helpers/@response.ts';

// Only when the OpenID settings are filled in.
export default (c: RouteContext) => {
  if (!c.locals.config.oidc.configured) return Echo.Error(503, 'openid provider is not configured');
};
