// The server with sign-in: checks each request and who it is from, then passes it to the
// gateway (models/gateway.ts). Logs hold only the route, status and duration: no user IDs, tokens, addresses or goal text.
import type { Hono, MiddlewareHandler } from 'hono';
import type { Settings, SignIn } from '../config.ts';
import { COMMANDS_VERSION, API_VERSION } from '../constants/index.ts';
import RefusedError from '../errors/refusedError.ts';
import { privateLogger } from '../helpers/@logger.ts';
import Echo from '../helpers/@response.ts';
import { CALL_PATH, MCP_PATH, ROUTE_PREFIX, routePath } from '../routes/path.ts';
import readBytes from '../routes/middleware/body/readBytes.ts';
import { ACCESS_HEADER } from '../models/gateway.ts';
import type { Gateway } from '../models/gateway.ts';
import type { Who } from '../models/sqlite/control-tables.ts';
import { addressOf } from './address.ts';
import { APP_PATHS, appRoutes, APPS_PATH, askForAccess, mcpAddress } from './apps.ts';
import type { AppUsers } from './apps.ts';
import type { AppEnv } from './this-computer.ts';
import { identityOf } from './token.ts';
import { WORKSPACE_HEADER, WORKSPACE_PATHS, workspaceRoutes } from './workspaces.ts';
import type { WorkspaceUsers } from './workspaces.ts';

export interface Users extends AppUsers, WorkspaceUsers, Pick<Gateway, 'answer' | 'upload' | 'account' | 'addGuest' | 'keepGuest' | 'deleteAccount' | 'agentsSince' | 'addAgents' | 'endAgents'> {
  // False: too many requests.
  mayAsk(who: Who): boolean | Promise<boolean>;
  // The same by address, before the sign-in is checked. Without it, a proxy in front must limit these.
  // `forApps`: for the paths of agents and apps. Everyone who uses ChatGPT, for example, comes from its few addresses.
  mayTry?(address: string, forApps: boolean): boolean | Promise<boolean>;
}

const GOAL_PATHS = [routePath.workspace, routePath.goalHistory, routePath.attachments, routePath.attachment, routePath.chats, routePath.work, routePath.seenAgents, routePath.shares].map(path => ROUTE_PREFIX + path);
const INFO_PATH = ROUTE_PREFIX + routePath.info;
// Only a server with sign-in has these.
const [ACCOUNT_PATH, GUEST_PATH, KEEP_PATH, AGENTS_PATH] = ['account', 'guest', 'guest/keep', 'agents'].map(path => `${ROUTE_PREFIX}/${path}`) as [string, string, string, string];

const UPLOAD_PATH = ROUTE_PREFIX + routePath.attachmentUpload;
// The route as the log shows it: `:sha256`, and not which file.
const LOGGED = [INFO_PATH, ACCOUNT_PATH, GUEST_PATH, KEEP_PATH, AGENTS_PATH, APPS_PATH, `${APPS_PATH}/:id`, ...WORKSPACE_PATHS, ...APP_PATHS, MCP_PATH, CALL_PATH, UPLOAD_PATH, ...GOAL_PATHS].map(route => ({ route, pattern: new RegExp(`^${route.replace(/:\w+/g, '[^/]+')}$`) }));
const loggedRoute = (path: string): string => LOGGED.find(({ pattern }) => pattern.test(path))?.route ?? 'other';

export function signedIn(app: Hono<AppEnv>, settings: Settings, signIn: SignIn, users: Users): void {
  const { allowedOrigins, maxBodyBytes, maxFileBytes, logRequests, guests, addressHeader, relay, mcpUrl, signInUrl } = settings;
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
      c.header('Access-Control-Expose-Headers', ACCESS_HEADER);
      if (method === 'OPTIONS') {
        c.header('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE');
        c.header('Access-Control-Allow-Headers', `Authorization, Content-Type, ${WORKSPACE_HEADER}`);
        c.header('Access-Control-Max-Age', '86400');
      }
    }
    if (mcpUrl && path === MCP_PATH && c.res.status === 401) c.header('WWW-Authenticate', askForAccess(mcpUrl));
    if (logRequests) console.log(JSON.stringify({ route: loggedRoute(path), method, status: c.res.status, ms: Date.now() - started }));
  };

  const originMD: MiddlewareHandler<AppEnv> = async (c, next) => {
    const origin = c.req.header('origin');
    if (origin && !allowedOrigins.includes(origin)) return Echo.Error(403, 'Origin not allowed.');
    if (c.req.method === 'OPTIONS') return new Response(null, { status: 204 });
    await next();
  };

  const tryMD: MiddlewareHandler<AppEnv> = async (c, next) => {
    if (users.mayTry && !await users.mayTry(addressOf(c, addressHeader), c.req.path === MCP_PATH || APP_PATHS.includes(c.req.path))) throw tooMany();
    await next();
  };

  const signedInMD: MiddlewareHandler<AppEnv> = async (c, next) => {
    const who = await identityOf(c.req.raw, signIn);
    if (!await users.mayAsk(who)) throw tooMany();
    c.set('who', who);
    await next();
  };

  const sizeMD: MiddlewareHandler<AppEnv> = async (c, next) => {
    const isUpload = c.req.path === ROUTE_PREFIX + routePath.attachments || c.req.path.startsWith(`${ROUTE_PREFIX}/attachments/upload/`);
    const isCall = c.req.path === CALL_PATH;
    const limit = isUpload ? Math.max(maxBodyBytes, maxFileBytes) : isCall ? Math.max(maxBodyBytes, Math.ceil(maxFileBytes * 4 / 3) + 64 * 1024) : maxBodyBytes;
    c.set('maxBytes', limit);
    if (Number(c.req.header('content-length')) > limit) {
      return Echo.Error(413, isUpload ? `File is too large (${maxFileBytes / 1024 / 1024} MB maximum).` : `Your goals exceed ${limit / 1024 / 1024} MB.`);
    }
    await next();
  };

  app.use(`${ROUTE_PREFIX}/*`, answerMD, originMD, tryMD);
  app.use(MCP_PATH, answerMD, originMD, tryMD);
  if (mcpUrl) for (const path of APP_PATHS) app.use(path, answerMD, tryMD);

  app.all(INFO_PATH, () => Echo.Passed({ app: 'goaal', apiVersion: API_VERSION, commands: COMMANDS_VERSION, maxFileBytes, signIn: true, guests: guests.days > 0, guestDays: guests.days, relay: relay ?? null, mcp: mcpAddress(settings), signInUrl: signInUrl ?? null, workspaces: true }));

  const isoTime = (time: number | null): string | null => time === null ? null : new Date(time).toISOString();
  app.post(GUEST_PATH, async c => {
    const { token, expiresAt } = await users.addGuest(addressOf(c, addressHeader));
    return Echo.Passed({ token, expiresAt: isoTime(expiresAt) });
  });
  app.post(KEEP_PATH, signedInMD, async c => {
    const who = c.get('who')!;
    if ('tokenHash' in who) throw new RefusedError(401, 'Sign in first.');
    const bytes = await readBytes(c.req.raw, 4096);
    let token: unknown;
    try { token = JSON.parse(new TextDecoder().decode(bytes ?? undefined)).token; } catch { /* Not JSON. */ }
    if (typeof token !== 'string') throw new RefusedError(400, 'Send { "token": the token of the guest }.');
    await users.keepGuest(who, token);
    return Echo.Passed({ kept: true });
  });
  app.get(ACCOUNT_PATH, signedInMD, async c => {
    const { expiresAt, workspaces } = await users.account(c.get('who')!);
    return Echo.Passed({ guest: expiresAt !== null, expiresAt: isoTime(expiresAt), workspaces });
  });
  app.delete(ACCOUNT_PATH, signedInMD, async c => {
    await users.deleteAccount(c.get('who')!);
    return Echo.Passed({ deleted: true });
  });

  app.get(AGENTS_PATH, signedInMD, async c => Echo.Passed({ since: isoTime(await users.agentsSince(c.get('who')!)) }));
  app.post(AGENTS_PATH, signedInMD, async c => Echo.Passed(await users.addAgents(c.get('who')!)));
  app.delete(AGENTS_PATH, signedInMD, async c => {
    await users.endAgents(c.get('who')!);
    return Echo.Passed({ ended: true });
  });

  workspaceRoutes(app, settings, users, signedInMD);
  if (mcpUrl) appRoutes(app, settings, mcpUrl, users, signedInMD);

  app.put(UPLOAD_PATH, sizeMD, c => users.upload(c.req.param('token') ?? '', c.req.raw, c.get('maxBytes')));

  for (const path of [...GOAL_PATHS, MCP_PATH, CALL_PATH]) {
    app.all(path, signedInMD, sizeMD, c => {
      const passed = new Request(c.req.raw);
      // The token stays here: the goals do not need it.
      passed.headers.delete('authorization');
      return users.answer(c.get('who')!, passed, c.req.header(WORKSPACE_HEADER) || undefined, c.get('maxBytes'));
    });
  }

  app.all(`${ROUTE_PREFIX}/*`, () => Echo.Error(404, 'Not found.'));

  app.notFound(() => Echo.Error(404, 'Not found.'));

  app.onError(error => {
    if (error instanceof RefusedError) return Echo.Error(error.status, error.message, error.code);
    privateLogger.error('Goaal', error);
    return Echo.Error(500, 'Goaal could not answer.');
  });
}
