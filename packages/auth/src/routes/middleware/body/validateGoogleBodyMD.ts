import type { RouteContext } from '../../../types/_interface.ts';
import Echo from '../../../helpers/@response.ts';
import { hasNonce } from '../../../helpers/@jwt.ts';
import { textOf } from '../../../helpers/@rules.ts';

// { idToken, nonce?, requestUri? } from Google, or { firebaseIdToken } from a sign-in with Google in the browser.
export default async (c: RouteContext) => {
  const googleIdToken = textOf(c.body.idToken);
  const firebaseIdToken = textOf(c.body.firebaseIdToken);
  if (!googleIdToken && !firebaseIdToken) return Echo.Error(400, 'idToken or firebaseIdToken is required');
  const nonce = textOf(c.body.nonce) || undefined;
  // The token was made for another browser, so it may be stolen.
  if (googleIdToken && !await hasNonce(googleIdToken, nonce)) return Echo.Error(401, 'this Google sign-in began somewhere else; try again');
  const { requestUri } = c.body;
  Object.assign(c.locals, { googleIdToken, firebaseIdToken, nonce, requestUri: typeof requestUri === 'string' ? requestUri.trim() : undefined });
};
