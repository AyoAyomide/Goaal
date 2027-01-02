// The server with sign-in: checks each request and who it is from, then passes it to the
// gateway (models/gateway.ts). Logs hold only the route, status and duration: no user IDs, tokens, addresses or goal text.
import { timingSafeEqual } from 'node:crypto';
import type { Context, Hono, MiddlewareHandler } from 'hono';
import type { Settings, SignIn } from '../config.ts';
import { COMMANDS_VERSION, API_VERSION } from '../constants/index.ts';
import RefusedError from '../errors/refusedError.ts';
import { privateLogger } from '../helpers/@logger.ts';
import Echo from '../helpers/@response.ts';
import { CALL_PATH, isSocket, MCP_PATH, ROUTE_PREFIX, routePath } from '../routes/path.ts';
import { POPULAR_PLAYBOOKS } from '../shared/popular-playbooks.ts';
import readBytes from '../routes/middleware/body/readBytes.ts';
import { ACCESS_HEADER } from '../models/gateway.ts';
import type { Gateway } from '../models/gateway.ts';
import type { Who } from '../models/sqlite/control-tables.ts';
import { addressOf } from './address.ts';
import { APP_PATHS, appRoutes, APPS_PATH, askForAccess, mcpAddress } from './apps.ts';
import type { AppUsers } from './apps.ts';
import type { AppEnv } from './this-computer.ts';
import { endOf, identityOf, ticketOf } from './token.ts';
import { WORKSPACE_HEADER, WORKSPACE_PATHS, workspaceRoutes } from './workspaces.ts';
import type { WorkspaceUsers } from './workspaces.ts';

export interface Users extends AppUsers, WorkspaceUsers, Pick<Gateway, 'answer' | 'listen' | 'addTicket' | 'useTicket' | 'sharesChanged' | 'upload' | 'account' | 'addGuest' | 'keepGuest' | 'deleteAccount' | 'agentsSince' | 'addAgents' | 'endAgents'> {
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

const NEWS_PATH = ROUTE_PREFIX + routePath.news;
const TICKET_PATH = ROUTE_PREFIX + routePath.newsTicket;
const SHARES_CHANGED_PATH = ROUTE_PREFIX + routePath.sharesChanged;
const POPULAR_PLAYBOOKS_PATH = ROUTE_PREFIX + routePath.popularPlaybooks;
// A relay allows some hundred members in one share, and each code is about 50 letters.
const MAX_CODES_BYTES = 64 * 1024;
const MAX_CODES_COUNT = 500;

function equalSecret(given: string | undefined, expected: string): boolean {
  if (!given) return false;
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}
const UPLOAD_PATH = ROUTE_PREFIX + routePath.attachmentUpload;
// The route as the log shows it: `:sha256`, and not which file.
const LOGGED = [INFO_PATH, POPULAR_PLAYBOOKS_PATH, ACCOUNT_PATH, GUEST_PATH, KEEP_PATH, AGENTS_PATH, APPS_PATH, `${APPS_PATH}/:id`, ...WORKSPACE_PATHS, ...APP_PATHS, MCP_PATH, CALL_PATH, UPLOAD_PATH, NEWS_PATH, TICKET_PATH, SHARES_CHANGED_PATH, ...GOAL_PATHS].map(route => ({ route, pattern: new RegExp(`^${route.replace(/:\w+/g, '[^/]+')}$`) }));
const loggedRoute = (path: string): string => LOGGED.find(({ pattern }) => pattern.test(path))?.route ?? 'other';

export function signedIn(app: Hono<AppEnv>, settings: Settings, signIn: SignIn, users: Users): void {
  const { allowedOrigins, maxBodyBytes, maxFileBytes, logRequests, guests, addressHeader, relay, mcpUrl, signInUrl, news, popularPlaybooks } = settings;
  const tooMany = () => new RefusedError(429, 'Too many requests. Wait a minute and try again.');

  const isPublicCatalog = (path: string, method: string): boolean =>
    popularPlaybooks && path === POPULAR_PLAYBOOKS_PATH && (method === 'GET' || method === 'OPTIONS');

  // Lets the allowed web apps read the answers, also the refused ones, and writes one line to the log.
  const answerMD: MiddlewareHandler<AppEnv> = async (c, next) => {
    const started = Date.now();
    await next();
    const { method, path } = c.req;
    const log = (): void => { if (logRequests) console.log(JSON.stringify({ route: loggedRoute(path), method, status: c.res.status, ms: Date.now() - started })); };
    // An open socket: this answer can't be changed anymore.
    if (c.res.status === 101) return log();
    if (isPublicCatalog(path, method)) {
      c.header('Access-Control-Allow-Origin', '*');
      if (method === 'OPTIONS') {
        c.header('Access-Control-Allow-Methods', 'GET');
        c.header('Access-Control-Max-Age', '86400');
      }
      log();
      return;
    }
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
    log();
  };

  const originMD: MiddlewareHandler<AppEnv> = async (c, next) => {
    if (isPublicCatalog(c.req.path, c.req.method)) {
      if (c.req.method === 'OPTIONS') return new Response(null, { status: 204 });
      await next();
      return;
    }
    const origin = c.req.header('origin');
    if (origin && !allowedOrigins.includes(origin)) return Echo.Error(403, 'Origin not allowed.');
    if (c.req.method === 'OPTIONS') return new Response(null, { status: 204 });
    await next();
  };

  const tryMD: MiddlewareHandler<AppEnv> = async (c, next) => {
    // The relay speaks for many people at once, and has limits of its own.
    if (users.mayTry && !c.env?.fromRelay && !await users.mayTry(addressOf(c, addressHeader), c.req.path === MCP_PATH || APP_PATHS.includes(c.req.path))) throw tooMany();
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

  if (popularPlaybooks) {
    app.get(POPULAR_PLAYBOOKS_PATH, () => new Response(JSON.stringify({ playbooks: POPULAR_PLAYBOOKS, source: 'hosted' }), {
      status: 200,
      headers: {
        'Content-Type': 'application/json',
        'Cache-Control': 'public, max-age=3600',
        'X-Content-Type-Options': 'nosniff',
      },
    }));
  }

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

  if (news) {
    const socketMD: MiddlewareHandler<AppEnv> = async (c, next) => isSocket(c.req.raw) ? next() : Echo.Error(426, 'This address is for a WebSocket.');
    const placeOf = (c: Context<AppEnv>): string | undefined => c.req.header(WORKSPACE_HEADER) || undefined;
    app.post(TICKET_PATH, signedInMD, async c => Echo.Passed(await users.addTicket({ who: c.get('who')!, until: endOf(c.req.raw), workspaceId: placeOf(c) })));
    // A web page has a ticket. The goaal command sends its sign-in itself, in a header.
    app.get(NEWS_PATH, socketMD, async (c, next) => {
      const ticket = ticketOf(c.req.raw);
      if (ticket === undefined) return next();
      const found = await users.useTicket(ticket);
      if (!found) throw new RefusedError(401, 'This ticket was used already, or is too old. Ask for a new one.');
      if (!await users.mayAsk(found.who)) throw tooMany();
      return users.listen(found.who, found.until, found.workspaceId);
    }, signedInMD, c => users.listen(c.get('who')!, endOf(c.req.raw), placeOf(c)));
  }
  // Authenticated via Cloudflare Service Binding (`fromRelay`) or shared `GOAAL_RELAY_SECRET`.
  if (relay) app.post(SHARES_CHANGED_PATH, async c => {
    const fromRelay = c.env?.fromRelay === true;
    const secretOk = Boolean(settings.relaySecret && equalSecret(c.req.header('x-goaal-relay-secret'), settings.relaySecret));
    if ((c.env?.RELAY || settings.relaySecret) && !fromRelay && !secretOk) return Echo.Error(403, 'Forbidden.');
    const bytes = await readBytes(c.req.raw, MAX_CODES_BYTES);
    if (!bytes) return Echo.Error(413, 'Too many codes.');
    let said: { goals?: unknown; members?: unknown } | null = null;
    try { said = JSON.parse(new TextDecoder().decode(bytes)); } catch { /* Not JSON. */ }
    const codes = (list: unknown): string[] => Array.isArray(list) ? list.filter((code): code is string => typeof code === 'string') : [];
    const goals = codes(said?.goals);
    const members = codes(said?.members);
    if (goals.length + members.length > MAX_CODES_COUNT) return Echo.Error(400, 'Too many codes.');
    await users.sharesChanged(goals, members);
    return Echo.Passed({ heard: true });
  });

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
