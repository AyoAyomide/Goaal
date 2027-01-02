import type { RouteContext } from '../types/_interface.ts';

// Whether the call comes from the Goaal server in the same Cloudflare account. Only its binding to this Worker
// (packages/server/wrangler.jsonc) can set these props, so nobody else can pretend to be it.
export const isServer = (c: RouteContext): boolean => (c.ctx as ExecutionContext<{ server?: boolean }>).props?.server === true;

// Who calls, used only as a rate-limit key. It is never stored or logged. The server asks for many people, and gives
// each of them a name. On Cloudflare (where REQUEST_LIMITER is bound), `cf-connecting-ip` is set by Cloudflare itself;
// self-hosted relays only trust a header when ADDRESS_HEADER is configured (e.g. by a trusted reverse proxy), so
// spoofed headers cannot bypass the create limit.
export const addressOf = (c: RouteContext): string => {
  if (isServer(c)) return `server:${c.request.headers.get('goaal-caller') ?? 'unknown'}`;
  const header = c.env.ADDRESS_HEADER?.trim() || (c.env.REQUEST_LIMITER ? 'cf-connecting-ip' : '');
  return (header ? c.request.headers.get(header)?.trim() : null) || 'unknown';
};
