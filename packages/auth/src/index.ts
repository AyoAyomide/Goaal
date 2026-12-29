// Goaal sign-in service on Cloudflare Workers. Routes are in routes/path.ts and routes.ts.
// Logs hold only the route, status and duration: never tokens, emails, user IDs or addresses.
import type { Env } from './types/_interface.ts';
import routes from './routes/routes.ts';
import errorHandler from './errors/errorHandler.ts';
import { logger } from './helpers/@logger.ts';
import { authStoreOf } from './models/account/index.ts';
import Echo from './helpers/@response.ts';

// The Durable Object class must be exported from the Worker's main module.
export { AuthStore } from './models/account/authStore.ts';

const router = routes();

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const started = Date.now();
    const url = new URL(request.url);

    // Standard root JWKS endpoint for packages/server (GOAAL_AUTH_KEYS_URL).
    if (request.method === 'GET' && url.pathname === '/.well-known/jwks.json') {
      let response: Response;
      try {
        const keys = await authStoreOf(env).publicJwks();
        response = Echo.Json(200, JSON.stringify({ keys }), 'public, max-age=300');
      } catch (error) {
        response = errorHandler(error, 'jwks');
      }
      logger.info({ route: 'jwks', status: response.status, ms: Date.now() - started });
      return response;
    }

    const route = router.nameOf(request);
    let response: Response;
    try {
      response = await router.handle(request, env, ctx);
    } catch (error) {
      response = errorHandler(error, route);
    }
    logger.info({ route, status: response.status, ms: Date.now() - started });
    return response;
  },
} satisfies ExportedHandler<Env>;
