// Serves the built app (dist/) and /api/workspace on the port the installed PWA
// uses, so goals changed through MCP reach the app without running Vite.
// Started by server/mcp.js. stdout belongs to MCP, so this file logs to stderr only.
import { createServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { extname, join, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createWorkspaceMiddleware } from './workspace-store.ts';
import { createJsonEvents } from './json-events.ts';
import type { JsonEvents } from './json-events.ts';
import { createWorkspaceRepository } from './workspace-repository.ts';
import { createShareApi } from './share-api.ts';
import { fromRoot } from './paths.ts';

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
  const { middleware } = createWorkspaceMiddleware({ directory });
  const shareApi = createShareApi({ directory });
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

  return (req, res) => {
    // Only answer loopback host names, so other sites cannot reach the workspace via DNS rebinding.
    if (!allowedHosts.has(req.headers.host)) {
      res.writeHead(421, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('Host not allowed.');
    }
    const path = req.url?.split('?')[0];
    if (path === '/api/workspace' || path === '/api/attachments' || path?.startsWith('/api/attachments/')) return middleware(req, res, () => {});
    if (path === '/api/shares') return shareApi(req, res);
    if (req.url?.split('?')[0] === '/api/events') {
      return events ? events.handle(req, res) : res.writeHead(503).end('Event stream unavailable.');
    }
    serveStatic(req, res).catch(error => {
      console.error('Goaal app server failed:', error.message);
      if (!res.headersSent) res.writeHead(500);
      res.end();
    });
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
