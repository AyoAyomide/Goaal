// The start of each set of /api routes, in Hono. The same routes run on Node.js and on Cloudflare.
import { Hono } from 'hono';
import errorHandler from '../errors/errorHandler.ts';
import RefusedError from '../errors/refusedError.ts';
import type { Logger } from '../helpers/@logger.ts';
import Echo from '../helpers/@response.ts';
import type { Caller, Env, GoalEnv, Handler, HonoEnv, Middleware, OnError } from '../types/_interface.ts';
import { ROUTE_PREFIX } from './path.ts';

export type Routes<E extends GoalEnv = Env> = Hono<HonoEnv<E>>;

export function createRouter<E extends GoalEnv = Env>(): Routes<E> {
  const route = new Hono<HonoEnv<E>>().basePath(ROUTE_PREFIX) as Routes<E>;
  route.notFound(() => Echo.Error(404, 'Not found.'));
  route.onError((error, c) => (c.get('onError') ?? errorHandler)(error, `${c.req.method} ${c.req.path}`));
  return route;
}

// First in a route's chain: how to answer an error that its middleware or service throws.
export const onError = (answer: OnError): Middleware<GoalEnv> => (c, next) => {
  c.set('onError', answer);
  return next();
};

// Answers a refusal with its own words, and any other error with `message`. `logger`: what the log may say.
export const failWith = (logger: Logger) => (message: string): Middleware<GoalEnv> => onError((error, route) => {
  if (error instanceof RefusedError) return Echo.Error(error.status, error.message, error.code);
  logger.error(route, error);
  return Echo.Error(500, message);
});

// Last for a path: what it answers to a method it has no route for.
export const wrongMethod = (message: string): Handler<GoalEnv> => () => Echo.Error(405, message);

// Whether any route has this path, whatever the method. Each path ends with wrongMethod, for all methods.
export const hasPath = <E extends GoalEnv>(route: Routes<E>, path: string): boolean => route.router.match('ALL', path)[0].length > 0;

// What the routes work on, for one request. The new object keeps the getters of `env`.
export const bindings = <E extends GoalEnv>(env: E, caller: Caller): E & { caller: Caller } => Object.assign(Object.create(env) as E, { caller });
