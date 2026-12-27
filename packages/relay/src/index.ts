// Goaal share relay on Cloudflare Workers. Routes are in routes/path.ts and routes.ts.
// Each share is one ShareRoom Durable Object; encrypted goals are R2 objects. Logs hold
// only the route, status and duration: no addresses, headers, share IDs or member IDs.
import type { Env } from './types/_interface.ts';
import routes from './routes/routes.ts';
import errorHandler from './errors/errorHandler.ts';
import { logger } from './helpers/@logger.ts';

// The Durable Object classes must be exported from the Worker's main module.
export { ShareRoom } from './models/room/shareRoom.ts';
export { CreateLimiter } from './models/room/createLimiter.ts';

const router = routes();

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const started = Date.now();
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
