import type { RouteContext } from '../../../types/_interface.ts';
import { WEB_SESSION_PATTERN } from '../../../constants/index.ts';
import { readRefreshCookie } from '../../../helpers/@cookies.ts';
import Echo from '../../../helpers/@response.ts';
import { textOf } from '../../../helpers/@rules.ts';

// { refreshToken } from the goaal command, or { sessionId } from a browser, which has the token in a cookie.
export default (c: RouteContext) => {
  const sessionId = textOf(c.body.sessionId);
  if (!sessionId) {
    const refreshToken = textOf(c.body.refreshToken);
    if (!refreshToken) return Echo.Error(400, 'sessionId or refreshToken is required');
    c.locals.refreshToken = refreshToken;
    return;
  }
  if (!WEB_SESSION_PATTERN.test(sessionId)) return Echo.Error(400, 'invalid sessionId');
  // The browser adds the cookie by itself, so it must say which page asks. corsMD refused every page that is not allowed.
  if (!c.request.headers.get('origin')) return Echo.Error(403, 'origin is required');
  Object.assign(c.locals, { webSessionId: sessionId, refreshToken: readRefreshCookie(c.locals.config, c.request, sessionId) ?? '' });
};
