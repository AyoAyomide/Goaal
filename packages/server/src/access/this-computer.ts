// The server without sign-in: answers only this computer's own pages, and the hosted web app once
// someone has paired it (node/pairing.ts).
import type { Context, Hono, MiddlewareHandler } from 'hono';
import type { IncomingMessage, ServerResponse } from 'node:http';
import readBytes from '../routes/middleware/body/readBytes.ts';
import type { Identity } from '../models/sqlite/control-tables.ts';
import type { Caller } from '../types/_interface.ts';

// Node's own request and answer, and who asks: a page (without sign-in) or a person (with it).
export interface AppEnv { Bindings: { req: IncomingMessage; res: ServerResponse }; Variables: { caller?: Caller; identity?: Identity } }
type AppMiddleware = MiddlewareHandler<AppEnv>;

export interface Computer {
  port: number;
  // The only other site that may ask, with a token from pairing.
  hostedOrigin(): Promise<string>;
  pairing: { verify(token: string | undefined): Promise<boolean>; redeem(code: string, origin: string): Promise<string | null> };
  // Serves /api/events when given; otherwise that route answers 503.
  events?: { handle(req: IncomingMessage, res: ServerResponse): void };
  answer(request: Request, caller: Caller): Response | Promise<Response>;
}

export function thisComputer(app: Hono<AppEnv>, { port, hostedOrigin, pairing, events, answer }: Computer): void {
  const allowedHosts = new Set<string | undefined>(['localhost', '127.0.0.1', '[::1]'].map(host => `${host}:${port}`));
  const json = (status: number, value: unknown): Response => new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });

  // Only answer loopback host names, so other sites cannot reach the workspace via DNS rebinding.
  const hostMD: AppMiddleware = async (c, next) => {
    if (!allowedHosts.has(c.env.req.headers.host)) return new Response('Host not allowed.', { status: 421, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
    await next();
  };

  // Requests from another site. Only the hosted Goaal site may call the API, and only
  // with a pairing token, apart from /api/info (is Goaal running?) and /api/pair.
  const originMD: AppMiddleware = async (c, next) => {
    const { req: { path, method }, env: { res } } = c;
    const origin = c.req.header('origin');
    // Browsers send Origin on cross-site requests (and same-site writes); this computer's own pages pass.
    if (!origin || allowedHosts.has(origin.replace(/^http:\/\//, ''))) return next();
    if (origin !== await hostedOrigin() || !path.startsWith('/api/')) return json(403, { error: 'This site may not use Goaal on this computer.' });
    // On Node's own answer, so that every answer gets them, also the event stream.
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    if (method === 'OPTIONS') {
      return new Response(null, {
        status: 204,
        headers: {
          'Access-Control-Allow-Methods': 'GET, HEAD, POST, PUT',
          'Access-Control-Allow-Headers': 'Authorization, Content-Type',
          'Access-Control-Max-Age': '600',
          // Chrome asks before a public site may reach this computer (Private Network Access).
          ...(c.req.header('access-control-request-private-network') === 'true' ? { 'Access-Control-Allow-Private-Network': 'true' } : {}),
        },
      });
    }
    if (path === '/api/pair') return pair(c, origin);
    const paired = await pairing.verify(/^Bearer (\S+)$/.exec(c.req.header('authorization') ?? '')?.[1]);
    if (!paired && path !== '/api/info') return json(401, { error: 'not-paired' });
    c.set('caller', { paired, trusted: paired && path !== '/api/info' });
    await next();
  };

  async function pair(c: Context<AppEnv>, origin: string): Promise<Response> {
    if (c.req.method !== 'POST') return json(405, { error: 'Use POST.' });
    const bytes = await readBytes(c.req.raw, 4096);
    if (!bytes) throw new Error('Request too large.');
    const { code } = (JSON.parse(new TextDecoder().decode(bytes) || '{}') ?? {}) as { code?: unknown };
    const token = typeof code === 'string' ? await pairing.redeem(code, origin) : null;
    return token ? json(200, { token }) : json(403, { error: 'That pairing code is wrong or has expired. Run goaal pair for a new one.' });
  }

  app.use(hostMD, originMD);

  app.all('/api/events', ({ env: { req, res } }) => {
    if (!events) return new Response('Event stream unavailable.', { status: 503 });
    // Writes to Node's answer until the listener leaves, so this one is not sent.
    events.handle(req, res);
    return new Response(null);
  });

  // The local API, for this computer's own pages and (once paired) the hosted site.
  app.all('/api/*', c => answer(c.req.raw, c.get('caller') ?? { paired: true, trusted: false }));

  app.onError(error => {
    console.error('Goaal app server failed:', error.message);
    return error instanceof SyntaxError ? json(400, { error: 'Invalid JSON.' }) : json(500, { error: 'Goaal could not answer.' });
  });
}
