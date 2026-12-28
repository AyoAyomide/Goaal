// The goals, chats and images part of the API, for Vite's dev and preview servers.
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Plugin } from 'vite';
import { hasPath } from '../routes/router.ts';
import { boardRoutes } from '../routes/routes.ts';
import { readSettings } from '../config.ts';
import { createApi, createEnv } from './api.ts';
import { createOwnGoals } from './own-goals.ts';

export type Middleware = (req: IncomingMessage, res: ServerResponse, next: () => void) => unknown;

export interface GoalApiOptions {
  // The data folder; defaults to GOAAL_DATA_DIR or the standard location.
  directory?: string;
}

// Connect-style: other paths go on to `next`.
export function createGoalMiddleware({ directory }: GoalApiOptions = {}): { middleware: Middleware; dataDirectory: string } {
  // Opens the goals with the first request: a build does not need them.
  const goals = createOwnGoals(directory, { settings: readSettings(process.env) });
  const routes = boardRoutes();
  const api = createApi(routes, createEnv(goals));
  return {
    middleware: (req, res, next) => (hasPath(routes, req.url!.split('?')[0]) ? api(req, res, { paired: true, trusted: false }) : next()),
    dataDirectory: goals.directory,
  };
}

export function goalApi(options: GoalApiOptions = {}): Plugin {
  const { middleware, dataDirectory } = createGoalMiddleware(options);
  return {
    name: 'goaal-api',
    config() {
      return { server: { fs: { deny: ['.env', '.env.*', '*.{crt,pem}', '**/.git/**', `${dataDirectory}/**`] } } };
    },
    configureServer(server) { server.middlewares.use(middleware); },
    configurePreviewServer(server) { server.middlewares.use(middleware); },
  };
}
