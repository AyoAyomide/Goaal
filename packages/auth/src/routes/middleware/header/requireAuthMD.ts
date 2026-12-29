import type { RouteContext } from '../../../types/_interface.ts';
import Echo from '../../../helpers/@response.ts';
import { authStoreOf } from '../../../models/account/index.ts';

// Verifies the Goaal Bearer access token and populates c.locals.userId and c.locals.claims.
export default async (c: RouteContext): Promise<Response | void> => {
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
};
