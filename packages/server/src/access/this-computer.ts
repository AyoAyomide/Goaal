// The server without sign-in: answers only this computer's own pages.
import type { Hono, MiddlewareHandler } from 'hono';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Who } from '../models/sqlite/control-tables.ts';
import { isSocket, ROUTE_PREFIX, routePath } from '../routes/path.ts';

// Node's own request and answer, and who asks (with sign-in).
// `fromRelay`: Cloudflare says that this is the relay of the same account.
// `RELAY`: set on Cloudflare when the server uses a Service Binding to reach the relay.
export interface AppEnv { Bindings: { req: IncomingMessage; res: ServerResponse; fromRelay?: boolean; RELAY?: unknown }; Variables: { who?: Who; maxBytes?: number } }
type AppMiddleware = MiddlewareHandler<AppEnv>;

export interface Computer {
  port: number;
  // Serves /api/events when given; otherwise that route answers 503.
  events?: { handle(req: IncomingMessage, res: ServerResponse): void };
  answer(request: Request): Response | Promise<Response>;
  // Opens a socket that tells the page about changes: models/news.ts.
  listen?(): Promise<Response>;
}

export function thisComputer(app: Hono<AppEnv>, { port, events, answer, listen }: Computer): void {
  const allowedHosts = new Set<string | undefined>(['localhost', '127.0.0.1', '[::1]'].map(host => `${host}:${port}`));
  const json = (status: number, value: unknown): Response => new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });

  // Only answer loopback host names, so other sites cannot reach the workspace via DNS rebinding.
  const hostMD: AppMiddleware = async (c, next) => {
    if (!allowedHosts.has(c.env.req.headers.host)) return new Response('Host not allowed.', { status: 421, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
    await next();
  };

  // Browsers send Origin on cross-site requests (and same-site writes). No other site may ask anything, goaal.app too.
  const originMD: AppMiddleware = async (c, next) => {
    const origin = c.req.header('origin');
    if (origin && !allowedHosts.has(origin.replace(/^http:\/\//, ''))) return json(403, { error: 'This site may not use Goaal on this computer.' });
    await next();
  };

  app.use(hostMD, originMD);

  app.all('/api/events', ({ env: { req, res } }) => {
    if (!events) return new Response('Event stream unavailable.', { status: 503 });
    // Writes to Node's answer until the listener leaves, so this one is not sent.
    events.handle(req, res);
    return new Response(null);
  });

  app.get(ROUTE_PREFIX + routePath.news, c => listen && isSocket(c.req.raw) ? listen() : json(404, { error: 'Not found.' }));

  app.all('/api/*', c => answer(c.req.raw));

  app.onError(error => {
    console.error('Goaal app server failed:', error.message);
    return error instanceof SyntaxError ? json(400, { error: 'Invalid JSON.' }) : json(500, { error: 'Goaal could not answer.' });
  });
}
