// Serves the built app (dist/) and /api/workspace on the port the installed PWA
// uses, so goals changed through MCP reach the app without running Vite.
// Started by packages/cli/bin/mcp.ts. stdout belongs to MCP, so this file logs to stderr only.
import { createServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { extname, join, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createWorkspaceMiddleware } from './workspace-store.ts';
import { createJsonEvents } from './json-events.ts';
import type { JsonEvents } from './json-events.ts';
import { createWorkspaceRepository } from '../models/workspace-repository.ts';
import { createShareApi } from './share-api.ts';
import { fromRoot } from './paths.ts';
import { createPairing } from './pairing.ts';
import { markPaired } from './trusted-requests.ts';
import { API_VERSION, createSettings } from './settings.ts';
import { VERSION } from './version.ts';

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
  const { middleware, dataDirectory } = createWorkspaceMiddleware({ directory });
  const shareApi = createShareApi({ directory });
  const settings = createSettings(dataDirectory);
  const pairing = createPairing(dataDirectory);
  const root = normalize(distDirectory.endsWith(sep) ? distDirectory : distDirectory + sep);
  const allowedHosts = new Set<string | undefined>(['localhost', '127.0.0.1', '[::1]'].map(host => `${host}:${port}`));

  async function sendFile(res: ServerResponse, file: string, method: string | undefined): Promise<void> {
    const body = await readFile(file);
    const name = file.slice(root.length);
    // The service worker and page must revalidate so app updates are found; hashed assets can cache.
    const cache = name.startsWith(`assets${sep}`) ? 'public, max-age=31536000, immutable' : 'no-cache';
    res.writeHead(200, {
      'Content-Type': TYPES[extname(file)] || 'application/octet-stream',
      'Cache-Control': cache,
      ...SECURITY_HEADERS,
    });
    res.end(method === 'HEAD' ? undefined : body);
  }

  async function serveStatic(req: IncomingMessage, res: ServerResponse): Promise<unknown> {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { Allow: 'GET, HEAD' });
      return res.end();
    }
    let pathname: string;
    // node:http always sets url on server requests.
    try { pathname = decodeURIComponent(new URL(req.url!, 'http://localhost').pathname); }
    catch { res.writeHead(400); return res.end(); }
    const file = normalize(join(root, pathname));
    if (!file.startsWith(root)) { res.writeHead(404); return res.end(); }
    try {
      if ((await stat(file)).isFile()) return await sendFile(res, file, req.method);
    } catch { /* fall through to the app shell */ }
    // Unknown routes without a file extension get the app shell, like `vite preview`.
    if (extname(pathname)) { res.writeHead(404); return res.end(); }
    try { return await sendFile(res, join(root, 'index.html'), req.method); }
    catch {
      res.writeHead(503, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Goaal app is not built. Run `npm run build` in the Goaal folder.');
    }
  }

  const json = (res: ServerResponse, status: number, value: unknown): void => {
    res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(value));
  };
  async function body(req: IncomingMessage): Promise<Record<string, unknown>> {
    let text = '';
    for await (const chunk of req) {
      text += chunk;
      if (text.length > 4096) throw new Error('Request too large.');
    }
    const value: unknown = JSON.parse(text || '{}');
    return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
  }
  const bearer = (req: IncomingMessage): string | undefined => /^Bearer (\S+)$/.exec(req.headers.authorization ?? '')?.[1];

  // The local API, for this computer's own pages and (once paired) the hosted site.
  async function api(req: IncomingMessage, res: ServerResponse, path: string | undefined, paired: boolean): Promise<unknown> {
    if (path === '/api/info') {
      return json(res, 200, { app: 'goaal', version: VERSION, apiVersion: API_VERSION, paired });
    }
    if (path === '/api/settings') {
      if (req.method === 'PUT') {
        // The hosted address is not changeable from a web page, only from the CLI.
        const { open } = await body(req);
        if (open !== 'local' && open !== 'hosted') return json(res, 400, { error: 'open must be local or hosted.' });
        return json(res, 200, await settings.write({ open }));
      }
      return req.method === 'GET' ? json(res, 200, await settings.read()) : json(res, 405, { error: 'Use GET or PUT.' });
    }
    if (path === '/api/workspace' || path === '/api/goal-history' || path === '/api/chats' || path === '/api/attachments' || path?.startsWith('/api/attachments/')) return middleware(req, res, () => {});
    if (path === '/api/shares') return shareApi(req, res);
    if (path === '/api/events') {
      return events ? events.handle(req, res) : res.writeHead(503).end('Event stream unavailable.');
    }
    return json(res, 404, { error: 'Not found.' });
  }

  // Requests from another site. Only the hosted Goaal site may call the API, and only
  // with a pairing token, apart from /api/info (is Goaal running?) and /api/pair.
  async function crossOrigin(req: IncomingMessage, res: ServerResponse, path: string | undefined, origin: string): Promise<unknown> {
    if (origin !== await settings.hostedOrigin() || !path?.startsWith('/api/')) {
      return json(res, 403, { error: 'This site may not use Goaal on this computer.' });
    }
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    if (req.method === 'OPTIONS') {
      res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, POST, PUT');
      res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
      res.setHeader('Access-Control-Max-Age', '600');
      // Chrome asks before a public site may reach this computer (Private Network Access).
      if (req.headers['access-control-request-private-network'] === 'true') res.setHeader('Access-Control-Allow-Private-Network', 'true');
      res.writeHead(204);
      return res.end();
    }
    if (path === '/api/pair') {
      if (req.method !== 'POST') return json(res, 405, { error: 'Use POST.' });
      const { code } = await body(req);
      const token = typeof code === 'string' ? await pairing.redeem(code, origin) : null;
      return token ? json(res, 200, { token }) : json(res, 403, { error: 'That pairing code is wrong or has expired. Run goaal pair for a new one.' });
    }
    const paired = await pairing.verify(bearer(req));
    if (path === '/api/info') return api(req, res, path, paired);
    if (!paired) return json(res, 401, { error: 'not-paired' });
    markPaired(req);
    return api(req, res, path, true);
  }

  return (req, res) => {
    // Only answer loopback host names, so other sites cannot reach the workspace via DNS rebinding.
    if (!allowedHosts.has(req.headers.host)) {
      res.writeHead(421, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('Host not allowed.');
    }
    const path = req.url?.split('?')[0];
    const origin = req.headers.origin;
    const failed = (error: Error) => {
      console.error('Goaal app server failed:', error.message);
      if (!res.headersSent) json(res, error instanceof SyntaxError ? 400 : 500, { error: error instanceof SyntaxError ? 'Invalid JSON.' : 'Goaal could not answer.' });
      else res.end();
    };
    // Browsers send Origin on cross-site requests (and same-site writes); this computer's own pages pass.
    if (origin && !allowedHosts.has(origin.replace(/^http:\/\//, ''))) {
      crossOrigin(req, res, path, origin).catch(failed);
      return;
    }
    if (path?.startsWith('/api/')) {
      api(req, res, path, true).catch(failed);
      return;
    }
    serveStatic(req, res).catch(failed);
  };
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
