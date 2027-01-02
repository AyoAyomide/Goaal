import type { RouteContext } from '../../../types/_interface.ts';
import Echo from '../../../helpers/@response.ts';
import { textOf } from '../../../helpers/@rules.ts';

// RFC 7636, section 4.1.
const VERIFIER = /^[A-Za-z0-9._~-]{43,128}$/;
const PAGE = '/auth/google';

// { code, codeVerifier, nonce, redirectUri }: `code` is from Google's redirect, and the page made the other two before it
// went there. Google checks that `redirectUri` is the one that the sign-in began with.
export default (c: RouteContext) => {
  const [code, codeVerifier, nonce, redirectUri] = [textOf(c.body.code), textOf(c.body.codeVerifier), textOf(c.body.nonce), textOf(c.body.redirectUri)];
  if (!code || !nonce || !redirectUri || !VERIFIER.test(codeVerifier)) return Echo.Error(400, 'code, codeVerifier, nonce and redirectUri are required');
  const url = URL.canParse(redirectUri) ? new URL(redirectUri) : null;
  if (!url || !c.locals.config.allowedOrigins.includes(url.origin) || !url.pathname.endsWith(PAGE) || url.search || url.hash) {
    return Echo.Error(400, 'invalid redirectUri');
  }
  c.locals.google = { code, codeVerifier, nonce, redirectUri };
};
