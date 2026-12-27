// A small router in place of Express, which does not fit Workers: each route has a method,
// a path such as /share/socket/:shareId, a middleware chain and a handler.
import type { Env, Handler, Middleware, RouteContext } from '../types/_interface.ts';
import { serviceConfig } from '../constants/config.ts';
import Echo from '../helpers/@response.ts';

interface Route { method: string; parts: string[]; name: string; chain: Middleware[]; handler: Handler }

const split = (path: string): string[] => path.split('/').filter(Boolean);

export class Router {
  private routes: Route[] = [];
  private global: Middleware[] = [];

  constructor(private readonly prefix: string) {}

  use(chain: Middleware[]): this { this.global.push(...chain); return this; }
  get(path: string, chain: Middleware[], handler: Handler): this { return this.add('GET', path, chain, handler); }
  post(path: string, chain: Middleware[], handler: Handler): this { return this.add('POST', path, chain, handler); }

  private add(method: string, path: string, chain: Middleware[], handler: Handler): this {
    const parts = split(path);
    // The name for logs leaves out path values, so share IDs never reach a log.
    this.routes.push({ method, parts, name: parts.filter(part => !part.startsWith(':')).join('/'), chain, handler });
    return this;
  }

  // The route's path parts after the prefix, or null when the path is outside it.
  private partsOf(request: Request): string[] | null {
    const parts = split(new URL(request.url).pathname);
    const prefix = split(this.prefix);
    return prefix.every((part, index) => parts[index] === part) ? parts.slice(prefix.length) : null;
  }

  private find(parts: string[], method?: string): { route: Route; params: Record<string, string> } | null {
    for (const route of this.routes) {
      if ((method && route.method !== method) || route.parts.length !== parts.length) continue;
      const params: Record<string, string> = {};
      if (route.parts.every((part, index) => (part.startsWith(':') ? (params[part.slice(1)] = parts[index], true) : part === parts[index]))) return { route, params };
    }
    return null;
  }

  // The route name for logs, whatever the method: 'other' when no route has this path.
  nameOf(request: Request): string {
    const parts = this.partsOf(request);
    return (parts && this.find(parts)?.route.name) || 'other';
  }

  async handle(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const parts = this.partsOf(request);
    if (!parts) return Echo.Error(404, 'route was not found');
    const c: RouteContext = { request, env, ctx, params: {}, body: {}, locals: { config: serviceConfig(env) } };
    for (const middleware of this.global) {
      const stop = await middleware(c);
      if (stop) return stop;
    }
    const found = this.find(parts, request.method);
    if (!found) return Echo.Error(404, 'route was not found');
    c.params = found.params;
    for (const middleware of found.route.chain) {
      const stop = await middleware(c);
      if (stop) return stop;
    }
    return found.route.handler(c);
  }
}
