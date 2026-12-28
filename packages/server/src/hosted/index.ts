// The hosted Goaal server on Cloudflare Workers, for people who install nothing. This Worker checks
// each request and who it is from, then passes it to that user's own Durable Object.
// Logs hold only the route, status and duration: no user IDs, tokens, addresses or goal text.
import { Hono } from 'hono';
import type { MiddlewareHandler } from 'hono';
import { API_VERSION } from '../constants/index.ts';
import RefusedError from '../errors/refusedError.ts';
import Echo from '../helpers/@response.ts';
import { ROUTE_PREFIX, routePath } from '../routes/path.ts';
import { allowedOrigins, maxBodyBytes } from './config.ts';
import type { HostedEnv } from './config.ts';
import { logError } from './failed.ts';
import { userIdOf } from './token.ts';

// The Durable Object class must be exported from the Worker's main module.
export { UserGoals } from './user-goals.ts';

type WorkerEnv = { Bindings: HostedEnv; Variables: { userId: string } };
const KNOWN = [routePath.info, routePath.workspace, routePath.goalHistory].map(path => ROUTE_PREFIX + path);

async function limit(limiter: RateLimit | undefined, key: string): Promise<void> {
  if (limiter && !(await limiter.limit({ key })).success) throw new RefusedError(429, 'Too many requests. Wait a minute and try again.');
}

// Lets the allowed web apps read the answers, also the refused ones, and writes one line to the log.
const answerMD: MiddlewareHandler<WorkerEnv> = async (c, next) => {
  const started = Date.now();
  await next();
  const { method, path } = c.req;
  const origin = c.req.header('origin');
  c.header('Vary', 'Origin', { append: true });
  if (origin && allowedOrigins(c.env).includes(origin)) {
    c.header('Access-Control-Allow-Origin', origin);
    if (method === 'OPTIONS') {
      c.header('Access-Control-Allow-Methods', 'GET, PUT');
      c.header('Access-Control-Allow-Headers', 'Authorization, Content-Type');
      c.header('Access-Control-Max-Age', '86400');
    }
  }
  console.log(JSON.stringify({ route: KNOWN.includes(path) ? path : 'other', method, status: c.res.status, ms: Date.now() - started }));
};

const originMD: MiddlewareHandler<WorkerEnv> = async (c, next) => {
  const origin = c.req.header('origin');
  if (origin && !allowedOrigins(c.env).includes(origin)) return Echo.Error(403, 'Origin not allowed.');
  if (c.req.method === 'OPTIONS') return new Response(null, { status: 204 });
  await next();
};

const addressLimitMD: MiddlewareHandler<WorkerEnv> = async (c, next) => {
  await limit(c.env.REQUEST_LIMITER, c.req.header('cf-connecting-ip') ?? 'unknown');
  await next();
};

const signedInMD: MiddlewareHandler<WorkerEnv> = async (c, next) => {
  const userId = await userIdOf(c.req.raw, c.env);
  await limit(c.env.USER_LIMITER, userId);
  c.set('userId', userId);
  await next();
};

const sizeMD: MiddlewareHandler<WorkerEnv> = async (c, next) => {
  const most = maxBodyBytes(c.env);
  if (Number(c.req.header('content-length')) > most) return Echo.Error(413, `Your goals exceed ${most / 1024 / 1024} MB.`);
  await next();
};

const route = new Hono<WorkerEnv>().basePath(ROUTE_PREFIX);

route.use(answerMD, originMD, addressLimitMD);

route.all(routePath.info, () => Echo.Passed({ app: 'goaal', hosted: true, apiVersion: API_VERSION }));

for (const path of [routePath.workspace, routePath.goalHistory]) {
  route.all(path, signedInMD, sizeMD, c => {
    // The token stays here: the user's own object does not need it.
    const passed = new Request(c.req.raw);
    passed.headers.delete('authorization');
    return c.env.USERS.get(c.env.USERS.idFromName(`user:${c.var.userId}`)).fetch(passed);
  });
}

route.notFound(() => Echo.Error(404, 'Not found.'));

route.onError(error => {
  if (error instanceof RefusedError) return Echo.Error(error.status, error.message);
  logError('Goaal', error);
  return Echo.Error(500, 'Goaal could not answer.');
});

export default route;
