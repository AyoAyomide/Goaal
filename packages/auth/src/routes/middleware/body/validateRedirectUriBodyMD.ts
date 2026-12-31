import type { RouteContext } from '../../../types/_interface.ts';
import Echo from '../../../helpers/@response.ts';
import { textOf } from '../../../helpers/@rules.ts';

const originOf = (address: string): string => (URL.canParse(address) ? new URL(address).origin : '');

// { redirectUri? }: the one in the settings, or a page of an allowed origin.
export default (c: RouteContext) => {
  const { oidc, allowedOrigins } = c.locals.config;
  const redirectUri = textOf(c.body.redirectUri) || oidc.redirectUri;
  if (redirectUri !== oidc.redirectUri && !allowedOrigins.includes(originOf(redirectUri))) return Echo.Error(400, 'redirectUri is not allowed');
  c.locals.redirectUri = redirectUri;
};
