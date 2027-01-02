// Same lightweight Workers router as packages/relay: each route has a method, path,
// middleware chain and handler. Also attaches CORS headers when Origin is allowed.
import type { Env, Handler, Middleware, RouteContext } from '../types/_interface.ts';
import { serviceConfig } from '../constants/config.ts';
import Echo from '../helpers/@response.ts';

interface Route { method: string; parts: string[]; name: string; chain: Middleware[]; handler: Handler }

const split = (path: string): string[] => path.split('/').filter(Boolean);

function withCors(response: Response, request: Request, allowedOrigins: string[]): Response {
  const origin = request.headers.get('origin');
  if (!origin || !allowedOrigins.includes(origin)) return response;
  const headers = new Headers(response.headers);
  headers.append('Vary', 'Origin');
  headers.set('Access-Control-Allow-Origin', origin);
  // For the cookie with the refresh token.
  headers.set('Access-Control-Allow-Credentials', 'true');
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

export class Router {
  private routes: Route[] = [];
  private global: Middleware[] = [];

  constructor(private readonly prefix: string) {}

  use(chain: Middleware[]): this { this.global.push(...chain); return this; }
  get(path: string, chain: Middleware[], handler: Handler): this { return this.add('GET', path, chain, handler); }
  post(path: string, chain: Middleware[], handler: Handler): this { return this.add('POST', path, chain, handler); }
  delete(path: string, chain: Middleware[], handler: Handler): this { return this.add('DELETE', path, chain, handler); }

  private add(method: string, path: string, chain: Middleware[], handler: Handler): this {
    const parts = split(path);
    // The name for logs leaves out path values, so grant IDs never reach a log.
    this.routes.push({ method, parts, name: parts.filter(part => !part.startsWith(':')).join('/'), chain, handler });
    return this;
  }

  private partsOf(request: Request): string[] | null {
    const parts = split(new URL(request.url).pathname);
    const prefix = split(this.prefix);
    return prefix.every((part, index) => parts[index] === part) ? parts.slice(prefix.length) : null;
  }

  private find(parts: string[], method?: string): { route: Route; params: Record<string, string> } | null {
    for (const route of this.routes) {
      if ((method && route.method !== method) || route.parts.length !== parts.length) continue;
      const params: Record<string, string> = {};
      if (route.parts.every((part, index) => (part.startsWith(':') ? (params[part.slice(1)] = parts[index]!, true) : part === parts[index]))) {
        return { route, params };
      }
    }
    return null;
  }

  nameOf(request: Request): string {
    const parts = this.partsOf(request);
    return (parts && this.find(parts)?.route.name) || 'other';
  }

  async handle(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const config = serviceConfig(env);
    const parts = this.partsOf(request);
    if (!parts) return withCors(Echo.Error(404, 'route was not found'), request, config.allowedOrigins);

    const c: RouteContext = { request, env, ctx, params: {}, body: {}, locals: { config } };
    for (const middleware of this.global) {
      const stop = await middleware(c);
      if (stop) return withCors(stop, request, config.allowedOrigins);
    }

    const found = this.find(parts, request.method);
    if (!found) return withCors(Echo.Error(404, 'route was not found'), request, config.allowedOrigins);
    c.params = found.params;

    for (const middleware of found.route.chain) {
      const stop = await middleware(c);
      if (stop) return withCors(stop, request, config.allowedOrigins);
    }

    return withCors(await found.route.handler(c), request, config.allowedOrigins);
  }
}
