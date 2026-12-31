// The goals, chats and images part of the API, for Vite's dev and preview servers.
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import { Hono } from 'hono';
import type { Plugin, PreviewServer, ViteDevServer } from 'vite';
import { thisComputer } from '../access/this-computer.ts';
import type { AppEnv } from '../access/this-computer.ts';
import { ROUTE_PREFIX, routePath } from '../routes/path.ts';
import { hasPath } from '../routes/router.ts';
import { boardRoutes } from '../routes/routes.ts';
import { readSettings } from '../config.ts';
import { createApi, createEnv } from './api.ts';
import { createOwnGoals } from './own-goals.ts';
import { serveSockets } from './tabs.ts';

export type Middleware = (req: IncomingMessage, res: ServerResponse, next: () => void) => unknown;

export interface GoalApiOptions {
  // The data folder; defaults to GOAAL_DATA_DIR or the standard location.
  directory?: string;
}

// Connect-style: other paths go on to `next`.
export function createGoalMiddleware({ directory }: GoalApiOptions = {}): { middleware: Middleware; dataDirectory: string; serveNews(server: Server): void } {
  // Opens the goals with the first request: a build does not need them.
  const goals = createOwnGoals(directory, { settings: readSettings(process.env) });
  const routes = boardRoutes();
  const api = createApi(routes, createEnv(goals));
  return {
    middleware: (req, res, next) => (hasPath(routes, req.url!.split('?')[0]) ? api(req, res, { trusted: false }) : next()),
    dataDirectory: goals.directory,
    // Only the socket for news: Vite has one of its own, which reloads the page.
    serveNews(server) {
      // Another Goaal program can save in the same folder. Looking tells the pages, as json-events.ts does for the app itself.
      let looking: NodeJS.Timeout | undefined;
      server.on('close', () => clearInterval(looking));
      serveSockets(server, async (request, req) => {
        const app = new Hono<AppEnv>();
        thisComputer(app, { port: req.socket.localPort!, listen: goals.listen, answer: () => new Response(null, { status: 404 }) });
        looking ??= setInterval(() => { goals.changes().catch(() => { /* The next request says why. */ }); }, 1000).unref();
        return app.fetch(request, { req } as AppEnv['Bindings']);
      }, path => path === ROUTE_PREFIX + routePath.news);
    },
  };
}

export function goalApi(options: GoalApiOptions = {}): Plugin {
  const { middleware, dataDirectory, serveNews } = createGoalMiddleware(options);
  const configure = ({ middlewares, httpServer }: ViteDevServer | PreviewServer): void => {
    middlewares.use(middleware);
    if (httpServer) serveNews(httpServer as Server);
  };
  return {
    name: 'goaal-api',
    config() {
      return { server: { fs: { deny: ['.env', '.env.*', '*.{crt,pem}', '**/.git/**', `${dataDirectory}/**`] } } };
    },
    configureServer: configure,
    configurePreviewServer: configure,
  };
}
