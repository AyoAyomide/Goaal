import type { RouteContext } from '../../../types/_interface.ts';
import Echo from '../../../helpers/@response.ts';
import { PROVIDER } from '../../../types/_enums.ts';
import onlyWithOidcMD from '../provider/onlyWithOidcMD.ts';
import validateFirebaseTokenBodyMD from './validateFirebaseTokenBodyMD.ts';
import validateRedirectUriBodyMD from './validateRedirectUriBodyMD.ts';

// { provider: firebase, firebaseIdToken } or { provider: oidc, redirectUri? }
export default (c: RouteContext) => {
  const { provider } = c.body;
  if (provider !== PROVIDER.firebase && provider !== PROVIDER.oidc) return Echo.Error(400, 'provider must be firebase or oidc');
  c.locals.provider = provider;
  return provider === PROVIDER.firebase ? validateFirebaseTokenBodyMD(c) : onlyWithOidcMD(c) ?? validateRedirectUriBodyMD(c);
};
