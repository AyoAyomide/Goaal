// The refresh token of a browser. It is in a cookie that no script can read, so a script that gets into the page can't
// take the session along. The page only knows the ID of its session, which is no secret.
//
// Each session has a cookie of its own. So a sign-in as someone else, which the page then refuses, never replaces the
// session that was there. SameSite=Strict: only pages of the same site send it, such as app.example.com to
// auth.example.com.
import type { ServiceConfigShape } from '../constants/config.ts';

// A browser only takes a `__Host-` cookie over HTTPS, for exactly this host.
const nameOf = (config: ServiceConfigShape, sessionId: string): string => `${config.isSecure ? '__Host-' : ''}goaal-refresh-${sessionId}`;

const cookieOf = (config: ServiceConfigShape, sessionId: string, value: string, seconds: number): string =>
  `${nameOf(config, sessionId)}=${value}; Path=/; Max-Age=${seconds}; HttpOnly; SameSite=Strict${config.isSecure ? '; Secure' : ''}`;

export const refreshCookie = (config: ServiceConfigShape, sessionId: string, token: string): string =>
  cookieOf(config, sessionId, token, Math.floor(config.refreshTokenMs / 1000));
export const endedCookie = (config: ServiceConfigShape, sessionId: string): string => cookieOf(config, sessionId, '', 0);

export function readRefreshCookie(config: ServiceConfigShape, request: Request, sessionId: string): string | undefined {
  const start = `${nameOf(config, sessionId)}=`;
  return request.headers.get('cookie')?.split(';').map(item => item.trim()).find(item => item.startsWith(start))?.slice(start.length) || undefined;
}
