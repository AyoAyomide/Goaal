import type { RouteContext } from '../types/_interface.ts';

// Whether the call comes from the Goaal server in the same Cloudflare account. Only its binding to this Worker
// (packages/server/wrangler.jsonc) can set these props, so nobody else can pretend to be it.
export const isServer = (c: RouteContext): boolean => (c.ctx as ExecutionContext<{ server?: boolean }>).props?.server === true;

// Who calls, used only as a rate-limit key. It is never stored or logged. The server asks for many people, and gives
// each of them a name.
export const addressOf = (c: RouteContext): string => isServer(c)
  ? `server:${c.request.headers.get('goaal-caller') ?? 'unknown'}`
  : c.request.headers.get('cf-connecting-ip') ?? 'unknown';
