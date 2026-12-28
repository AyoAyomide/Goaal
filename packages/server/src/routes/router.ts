// A small router, like the relay's: each route has a method, a path such as
// /attachments/:sha256, a middleware chain and a handler.
import errorHandler from '../errors/errorHandler.ts';
import Echo from '../helpers/@response.ts';
import type { Caller, Env, GoalEnv, Handler, Middleware, OnError, RouteContext } from '../types/_interface.ts';

interface Route<E extends GoalEnv> { method: string; parts: string[]; name: string; chain: Middleware<E>[]; handler: Handler<E>; onError: OnError }
interface Path { parts: string[]; wrongMethod: string }

const split = (path: string): string[] => path.split('/').slice(1);

function match(parts: string[], path: string[]): Record<string, string> | null {
  if (parts.length !== path.length) return null;
  const params: Record<string, string> = {};
  return parts.every((part, index) => (part.startsWith(':') ? (params[part.slice(1)] = path[index], true) : part === path[index])) ? params : null;
}

export class Router<E extends GoalEnv = Env> {
  private routes: Route<E>[] = [];
  private paths: Path[] = [];

  private readonly prefix: string;

  constructor(prefix: string) { this.prefix = prefix; }

  get(path: string, chain: Middleware<E>[], handler: Handler<E>, onError?: OnError): this { return this.add('GET', path, chain, handler, onError); }
  head(path: string, chain: Middleware<E>[], handler: Handler<E>, onError?: OnError): this { return this.add('HEAD', path, chain, handler, onError); }
  put(path: string, chain: Middleware<E>[], handler: Handler<E>, onError?: OnError): this { return this.add('PUT', path, chain, handler, onError); }
  post(path: string, chain: Middleware<E>[], handler: Handler<E>, onError?: OnError): this { return this.add('POST', path, chain, handler, onError); }

  any(path: string, chain: Middleware<E>[], handler: Handler<E>, onError?: OnError): this { return this.add('*', path, chain, handler, onError); }

  // What a path answers to a method it has no route for.
  other(path: string, wrongMethod: string): this { this.paths.push({ parts: split(path), wrongMethod }); return this; }

  private add(method: string, path: string, chain: Middleware<E>[], handler: Handler<E>, onError: OnError = errorHandler): this {
    this.routes.push({ method, parts: split(path), name: `${method} ${this.prefix}${path}`, chain, handler, onError });
    return this;
  }

  private partsOf(pathname: string): string[] | null {
    return pathname.startsWith(this.prefix + '/') ? split(pathname.slice(this.prefix.length)) : null;
  }

  // Whether any route has this path, whatever the method.
  has(pathname: string): boolean {
    const path = this.partsOf(pathname);
    return Boolean(path && [...this.routes, ...this.paths].some(({ parts }) => match(parts, path)));
  }

  async handle(request: Request, env: E, caller: Caller): Promise<Response> {
    const url = new URL(request.url);
    const path = this.partsOf(url.pathname);
    if (!path) return Echo.Error(404, 'Not found.');
    for (const route of this.routes) {
      const params = (route.method === '*' || route.method === request.method) && match(route.parts, path);
      if (!params) continue;
      const c: RouteContext<E> = { request, url, env, caller, params, body: {}, locals: {} };
      try {
        for (const middleware of route.chain) {
          const stop = await middleware(c);
          if (stop) return stop;
        }
        return await route.handler(c);
      } catch (error) { return route.onError(error, route.name); }
    }
    const known = this.paths.find(({ parts }) => match(parts, path));
    return known ? Echo.Error(405, known.wrongMethod) : Echo.Error(404, 'Not found.');
  }
}
