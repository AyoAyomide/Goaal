// The server with sign-in: checks each request and who it is from, then passes it to that user's own
// goals. Logs hold only the route, status and duration: no user IDs, tokens, addresses or goal text.
import type { Hono, MiddlewareHandler } from 'hono';
import type { Settings, SignIn } from '../config.ts';
import { API_VERSION } from '../constants/index.ts';
import RefusedError from '../errors/refusedError.ts';
import { privateLogger } from '../helpers/@logger.ts';
import Echo from '../helpers/@response.ts';
import { ROUTE_PREFIX, routePath } from '../routes/path.ts';
import type { AppEnv } from './this-computer.ts';
import { userIdOf } from './token.ts';

export interface Users {
  // Answers with the goals of this user, and of nobody else.
  answer(userId: string, request: Request): Promise<Response>;
  // False: too many requests.
  mayAsk(userId: string): boolean | Promise<boolean>;
  // The same by address, before the sign-in is checked. Without it, a proxy in front must limit these.
  mayTry?(request: Request): boolean | Promise<boolean>;
}

const GOAL_PATHS = [routePath.workspace, routePath.goalHistory].map(path => ROUTE_PREFIX + path);
const INFO_PATH = ROUTE_PREFIX + routePath.info;

export function signedIn(app: Hono<AppEnv>, { allowedOrigins, maxBodyBytes, logRequests }: Settings, signIn: SignIn, users: Users): void {
  const tooMany = () => new RefusedError(429, 'Too many requests. Wait a minute and try again.');

  // Lets the allowed web apps read the answers, also the refused ones, and writes one line to the log.
  const answerMD: MiddlewareHandler<AppEnv> = async (c, next) => {
    const started = Date.now();
    await next();
    const { method, path } = c.req;
    const origin = c.req.header('origin');
    c.header('Vary', 'Origin', { append: true });
    if (origin && allowedOrigins.includes(origin)) {
      c.header('Access-Control-Allow-Origin', origin);
      if (method === 'OPTIONS') {
        c.header('Access-Control-Allow-Methods', 'GET, PUT');
        c.header('Access-Control-Allow-Headers', 'Authorization, Content-Type');
        c.header('Access-Control-Max-Age', '86400');
      }
    }
    if (logRequests) console.log(JSON.stringify({ route: path === INFO_PATH || GOAL_PATHS.includes(path) ? path : 'other', method, status: c.res.status, ms: Date.now() - started }));
  };

  const originMD: MiddlewareHandler<AppEnv> = async (c, next) => {
    const origin = c.req.header('origin');
    if (origin && !allowedOrigins.includes(origin)) return Echo.Error(403, 'Origin not allowed.');
    if (c.req.method === 'OPTIONS') return new Response(null, { status: 204 });
    await next();
  };

  const tryMD: MiddlewareHandler<AppEnv> = async (c, next) => {
    if (users.mayTry && !await users.mayTry(c.req.raw)) throw tooMany();
    await next();
  };

  const signedInMD: MiddlewareHandler<AppEnv> = async (c, next) => {
    const userId = await userIdOf(c.req.raw, signIn);
    if (!await users.mayAsk(userId)) throw tooMany();
    c.set('userId', userId);
    await next();
  };

  const sizeMD: MiddlewareHandler<AppEnv> = async (c, next) => {
    if (Number(c.req.header('content-length')) > maxBodyBytes) return Echo.Error(413, `Your goals exceed ${maxBodyBytes / 1024 / 1024} MB.`);
    await next();
  };

  app.use(`${ROUTE_PREFIX}/*`, answerMD, originMD, tryMD);

  app.all(INFO_PATH, () => Echo.Passed({ app: 'goaal', apiVersion: API_VERSION, signIn: true }));

  for (const path of GOAL_PATHS) {
    app.all(path, signedInMD, sizeMD, c => {
      const passed = new Request(c.req.raw);
      // The token stays here: the goals do not need it.
      passed.headers.delete('authorization');
      return users.answer(c.get('userId')!, passed);
    });
  }

  app.all(`${ROUTE_PREFIX}/*`, () => Echo.Error(404, 'Not found.'));

  app.notFound(() => Echo.Error(404, 'Not found.'));

  app.onError(error => {
    if (error instanceof RefusedError) return Echo.Error(error.status, error.message);
    privateLogger.error('Goaal', error);
    return Echo.Error(500, 'Goaal could not answer.');
  });
}
