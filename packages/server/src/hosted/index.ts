// The hosted Goaal server on Cloudflare Workers, for people who install nothing. This Worker checks
// each request and who it is from, then passes it to that user's own Durable Object.
// Logs hold only the route, status and duration: no user IDs, tokens, addresses or goal text.
import { API_VERSION } from '../constants/index.ts';
import RefusedError from '../errors/refusedError.ts';
import Echo from '../helpers/@response.ts';
import { ROUTE_PREFIX, routePath } from '../routes/path.ts';
import { allowedOrigins, maxBodyBytes } from './config.ts';
import type { HostedEnv } from './config.ts';
import { logError } from './failed.ts';
import { hostedRoutes } from './routes.ts';
import { userIdOf } from './token.ts';

// The Durable Object class must be exported from the Worker's main module.
export { UserGoals } from './user-goals.ts';

const INFO = ROUTE_PREFIX + routePath.info;
// Only to know which addresses exist. The routes run in the Durable Object.
const known = hostedRoutes(1);

async function limit(limiter: RateLimit | undefined, key: string): Promise<void> {
  if (limiter && !(await limiter.limit({ key })).success) throw new RefusedError(429, 'Too many requests. Wait a minute and try again.');
}

async function answer(request: Request, env: HostedEnv, path: string): Promise<Response> {
  const origin = request.headers.get('origin');
  if (origin && !allowedOrigins(env).includes(origin)) return Echo.Error(403, 'Origin not allowed.');
  if (request.method === 'OPTIONS') return new Response(null, { status: 204 });
  await limit(env.REQUEST_LIMITER, request.headers.get('cf-connecting-ip') ?? 'unknown');
  if (path === INFO) return Echo.Passed({ app: 'goaal', hosted: true, apiVersion: API_VERSION });
  if (!known.has(path)) return Echo.Error(404, 'Not found.');

  const userId = await userIdOf(request, env);
  await limit(env.USER_LIMITER, userId);
  if (Number(request.headers.get('content-length')) > maxBodyBytes(env)) return Echo.Error(413, `Your goals exceed ${maxBodyBytes(env) / 1024 / 1024} MB.`);
  // The token stays here: the user's own object does not need it.
  const passed = new Request(request);
  passed.headers.delete('authorization');
  return env.USERS.get(env.USERS.idFromName(`user:${userId}`)).fetch(passed);
}

// Lets the allowed web apps read the answers.
function withOrigin(request: Request, env: HostedEnv, response: Response): Response {
  const origin = request.headers.get('origin');
  const open = new Response(response.body, response);
  open.headers.append('Vary', 'Origin');
  if (!origin || !allowedOrigins(env).includes(origin)) return open;
  open.headers.set('Access-Control-Allow-Origin', origin);
  if (request.method === 'OPTIONS') {
    open.headers.set('Access-Control-Allow-Methods', 'GET, PUT');
    open.headers.set('Access-Control-Allow-Headers', 'Authorization, Content-Type');
    open.headers.set('Access-Control-Max-Age', '86400');
  }
  return open;
}

export default {
  async fetch(request: Request, env: HostedEnv): Promise<Response> {
    const started = Date.now();
    const path = new URL(request.url).pathname;
    let response: Response;
    try { response = await answer(request, env, path); }
    catch (error) {
      if (error instanceof RefusedError) response = Echo.Error(error.status, error.message);
      else {
        logError('Goaal', error);
        response = Echo.Error(500, 'Goaal could not answer.');
      }
    }
    console.log(JSON.stringify({ route: path === INFO || known.has(path) ? path : 'other', method: request.method, status: response.status, ms: Date.now() - started }));
    return withOrigin(request, env, response);
  },
} satisfies ExportedHandler<HostedEnv>;
