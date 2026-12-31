import type { RouteContext } from '../../../types/_interface.ts';
import Echo from '../../../helpers/@response.ts';
import { authStoreOf } from '../../../models/account/index.ts';
import { GRANT_KIND } from '../../../types/_enums.ts';

// Verifies the Goaal Bearer access token and populates c.locals.userId and c.locals.claims.
async function requireAuth(c: RouteContext): Promise<Response | void> {
  const match = /^Bearer (\S+)$/i.exec(c.request.headers.get('authorization') ?? '');
  if (!match) return Echo.Error(401, 'sign in first');

  const token = match[1]!;
  const verified = await authStoreOf(c.env).verifyAccessToken(token);
  if (verified.status !== 200 || !verified.data) {
    return Echo.Error(verified.status, verified.errors ?? 'invalid token');
  }

  c.locals.bearerToken = token;
  c.locals.userId = verified.data.user.id;
  c.locals.claims = verified.data.claims;
  c.locals.signedInAt = verified.data.signedInAt;
}

export default requireAuth;

// For everything that changes the account or gives access to it. The token of a command is on some computer, and must
// not be enough to keep that access after the person removed the command.
export const requireBrowserMD = async (c: RouteContext): Promise<Response | void> => {
  const refused = await requireAuth(c);
  if (refused) return refused;
  if (c.locals.claims?.kind !== GRANT_KIND.web) return Echo.Error(403, 'sign in with a browser to do this');
};

// Signed in or not. A token that is there must work.
export const optionalAuthMD = (c: RouteContext): Promise<Response | void> | void => {
  if (c.request.headers.has('authorization')) return requireBrowserMD(c);
};
