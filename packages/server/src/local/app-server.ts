// Serves the built app (dist/) and the /api routes (routes/) on the port the installed PWA
// uses, so goals changed through MCP reach the app without running Vite. Checks who may ask.
// Started by preview-worker.ts and mcp.ts. For mcp.ts, stdout belongs to MCP, so this file logs to stderr only.
import { Hono } from 'hono';
import type { Context, MiddlewareHandler } from 'hono';
import { createServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { extname, join, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createJsonEvents } from './json-events.ts';
import type { JsonEvents } from './json-events.ts';
import { createWorkspaceRepository } from '../models/workspace-repository.ts';
import { fromRoot } from './paths.ts';
import { createPairing } from './pairing.ts';
import { answerNode, createEnv } from './api.ts';
import readBytes from '../routes/middleware/body/readBytes.ts';
import { bindings } from '../routes/router.ts';
import createRoutes from '../routes/routes.ts';
import type { Caller } from '../types/_interface.ts';

// Not Vite's default 4173: other local Vite apps installed from that origin would share
// Goaal's app identity, so installing or opening Goaal could launch one of them instead.
export const DEFAULT_APP_PORT = 4317;
export const DIST_DIRECTORY = fromRoot('dist');
const LOOPBACK_HOSTS = ['127.0.0.1', '::1'];
const RETRY_MS = 5000;
// Other sites must not frame the app (clickjacking) or have files sniffed as another type.
const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  // Only the app's own files may run; workspace text can never become script.
  'Content-Security-Policy': [
    "default-src 'self'", "script-src 'self'", "style-src 'self' 'unsafe-inline'",
    "img-src 'self' blob: data:", "font-src 'self'", "connect-src 'self'", "worker-src 'self'",
    "object-src 'none'", "base-uri 'none'", "form-action 'self'", "frame-ancestors 'none'",
  ].join('; '),
};

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.txt': 'text/plain; charset=utf-8',
};

// What the app server works on: Node's own request and answer, and who asks.
type AppEnv = { Bindings: { req: IncomingMessage; res: ServerResponse }; Variables: { caller?: Caller } };
type AppContext = Context<AppEnv>;
type AppMiddleware = MiddlewareHandler<AppEnv>;

export type AppHandler = (req: IncomingMessage, res: ServerResponse) => void;

export interface AppHandlerOptions {
  directory?: string;
  distDirectory?: string;
  port?: number;
  // Serves /api/events when given; otherwise that route answers 503.
  events?: JsonEvents;
}

export interface AppServerOptions {
  port?: number;
  directory?: string;
}

export interface AppServer {
  ready: Promise<void>;
  readonly listening: boolean;
  close(): Promise<void>;
}

type ListenResult = { server: Server; error?: undefined } | { server?: undefined; error: NodeJS.ErrnoException };

export function createAppHandler({ directory, distDirectory = DIST_DIRECTORY, port = DEFAULT_APP_PORT, events }: AppHandlerOptions = {}): AppHandler {
  const env = createEnv(directory);
  const routes = createRoutes();
  const { settings } = env;
  const pairing = createPairing(env.repository.directory);
  const root = normalize(distDirectory.endsWith(sep) ? distDirectory : distDirectory + sep);
  const allowedHosts = new Set<string | undefined>(['localhost', '127.0.0.1', '[::1]'].map(host => `${host}:${port}`));

  async function file(path: string): Promise<Response> {
    const body = await readFile(path);
    // The service worker and page must revalidate so app updates are found; hashed assets can cache.
    const cache = path.slice(root.length).startsWith(`assets${sep}`) ? 'public, max-age=31536000, immutable' : 'no-cache';
    return new Response(new Uint8Array(body), {
      headers: { 'Content-Type': TYPES[extname(path)] || 'application/octet-stream', 'Cache-Control': cache, ...SECURITY_HEADERS },
    });
  }

  // The web app. Hono drops the body of an answer to HEAD.
  async function webApp(c: AppContext): Promise<Response> {
    if (c.req.method !== 'GET' && c.req.method !== 'HEAD') return new Response(null, { status: 405, headers: { Allow: 'GET, HEAD' } });
    let pathname: string;
    try { pathname = decodeURIComponent(new URL(c.req.url).pathname); }
    catch { return new Response(null, { status: 400 }); }
    const path = normalize(join(root, pathname));
    if (!path.startsWith(root)) return new Response(null, { status: 404 });
    try {
      if ((await stat(path)).isFile()) return await file(path);
    } catch { /* fall through to the app shell */ }
    // Unknown routes without a file extension get the app shell, like `vite preview`.
    if (extname(pathname)) return new Response(null, { status: 404 });
    try { return await file(join(root, 'index.html')); }
    catch { return text(503, 'Goaal app is not built. Run `npm run build` in the Goaal folder.'); }
  }

  const text = (status: number, message: string): Response => new Response(message, { status, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
  const json = (status: number, value: unknown): Response => new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });

  // Only answer loopback host names, so other sites cannot reach the workspace via DNS rebinding.
  const hostMD: AppMiddleware = async (c, next) => {
    if (!allowedHosts.has(c.env.req.headers.host)) return text(421, 'Host not allowed.');
    await next();
  };

  // Requests from another site. Only the hosted Goaal site may call the API, and only
  // with a pairing token, apart from /api/info (is Goaal running?) and /api/pair.
  const originMD: AppMiddleware = async (c, next) => {
    const { req: { path, method }, env: { res } } = c;
    const origin = c.req.header('origin');
    // Browsers send Origin on cross-site requests (and same-site writes); this computer's own pages pass.
    if (!origin || allowedHosts.has(origin.replace(/^http:\/\//, ''))) return next();
    if (origin !== await settings.hostedOrigin() || !path.startsWith('/api/')) return json(403, { error: 'This site may not use Goaal on this computer.' });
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

  async function pair(c: AppContext, origin: string): Promise<Response> {
    if (c.req.method !== 'POST') return json(405, { error: 'Use POST.' });
    const bytes = await readBytes(c.req.raw, 4096);
    if (!bytes) throw new Error('Request too large.');
    const { code } = (JSON.parse(new TextDecoder().decode(bytes) || '{}') ?? {}) as { code?: unknown };
    const token = typeof code === 'string' ? await pairing.redeem(code, origin) : null;
    return token ? json(200, { token }) : json(403, { error: 'That pairing code is wrong or has expired. Run goaal pair for a new one.' });
  }

  const app = new Hono<AppEnv>();

  app.use(hostMD, originMD);

  app.all('/api/events', ({ env: { req, res } }) => {
    if (!events) return new Response('Event stream unavailable.', { status: 503 });
    // Writes to Node's answer until the listener leaves, so this one is not sent.
    events.handle(req, res);
    return new Response(null);
  });

  // The local API, for this computer's own pages and (once paired) the hosted site.
  app.all('/api/*', c => routes.fetch(c.req.raw, bindings(env, c.get('caller') ?? { paired: true, trusted: false })));

  app.all('*', webApp);

  app.onError(error => {
    console.error('Goaal app server failed:', error.message);
    return error instanceof SyntaxError ? json(400, { error: 'Invalid JSON.' }) : json(500, { error: 'Goaal could not answer.' });
  });

  return (req, res) => { void answerNode(req, res, request => app.fetch(request, { req, res })); };
}

// Listens on loopback only. Several MCP processes may run at once: the first one
// binds the port, the others keep retrying so one takes over if the owner exits.
// Timers and sockets are unref'd so they never keep the MCP process alive.
export function startAppServer({ port = Number(process.env.GOAAL_APP_PORT) || DEFAULT_APP_PORT, directory }: AppServerOptions = {}): AppServer | null {
  if (process.env.GOAAL_APP_SERVER === '0') return null;
  directory = createWorkspaceRepository(directory).directory;
  let events: JsonEvents | undefined;
  let handler: AppHandler | undefined;
  const servers: Server[] = [];
  let timer: NodeJS.Timeout | undefined;
  let stopped = false;

  function listen(host: string): Promise<ListenResult> {
    return new Promise(resolve => {
      const server = createServer(handler);
      server.once('error', (error: NodeJS.ErrnoException) => resolve({ error }));
      server.listen({ port, host, exclusive: true }, () => {
        server.unref();
        resolve({ server });
      });
    });
  }

  async function attempt(): Promise<void> {
    if (stopped) return;
    if (!events) {
      // Set to the resolved data folder above, before attempt() first runs.
      events = await createJsonEvents(directory!);
      if (stopped) { events.close(); return; }
      handler = createAppHandler({ directory, port, events });
    }
    const first = await listen(LOOPBACK_HOSTS[0]);
    if (first.server) {
      servers.push(first.server);
      // IPv6 loopback is optional: some systems resolve localhost to ::1, others do not have it.
      const second = await listen(LOOPBACK_HOSTS[1]);
      if (second.server) servers.push(second.server);
      console.error(`Goaal app served at http://localhost:${port}/`);
      return;
    }
    if (first.error.code !== 'EADDRINUSE') {
      console.error(`Goaal app server could not start: ${first.error.message}`);
      return;
    }
    timer = setTimeout(attempt, RETRY_MS);
    timer.unref();
  }

  const ready = attempt().catch(error => console.error('Goaal app server failed:', (error as Error).message));
  return {
    ready,
    get listening() { return servers.length > 0; },
    async close() {
      stopped = true;
      clearTimeout(timer);
      events?.close();
      await Promise.all(servers.map(server => new Promise(resolve => server.close(resolve))));
    },
  };
}
