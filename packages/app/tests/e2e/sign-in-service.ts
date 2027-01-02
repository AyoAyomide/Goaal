// A small stand-in for the sign-in service (packages/auth), for sign-in.spec.ts. It issues real ES256 tokens
// signed with its own key so the real Goaal server accepts them, and forgets everything when it stops.
// Nothing here is ever sent to Google.
import { createHash, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';

export const ISSUER = 'https://sign-in.test';
export const AUDIENCE = 'test';
// A browser only keeps the cookie of a service on the same site as the page. browserFor() in sign-in.spec.ts leads this
// address to the stand-in.
export const SIGN_IN = 'https://auth.goaal.test';
const REDIRECT = 'https://goaal.test/auth/google';
export const GOOGLE_CLIENT = 'test-client.apps.googleusercontent.com';

interface Account { id: string; email: string; password: string; confirmed: boolean; createdAt: number }
interface Login { id: string; account: Account; refresh: string; before: string; changedAt: number; signedInAt: number; ended: boolean }
interface Grant { id: string; account: string; label: string; createdAt: number; lastUsedAt: number }
interface Command { label: string; place: string; startedAt: number; approvedBy: string; late: boolean }
type Body = Record<string, string | undefined>;
type Reply = [status: number, data: object, cookie?: string];

const random = (size = 16): string => randomBytes(size).toString('hex');
const digest = (text: string): string => createHash('sha256').update(text).digest('hex');
const refuse = (status: number, errors: string, more: object = {}): Reply => [status, { errors, ...more }];

export type SignInService = Awaited<ReturnType<typeof startSignInService>>;

export async function startSignInService() {
  const pair = await generateKeyPair('ES256', { extractable: true });
  const keys = JSON.stringify({ keys: [{ ...await exportJWK(pair.publicKey), alg: 'ES256', kid: 'test' }] });

  const accounts = new Map<string, Account>();
  const logins: Login[] = [];
  const codes = new Map<string, { email: string; mode: string }>();
  const grants: Grant[] = [];
  const commands = new Map<string, Command>();

  const control = {
    email: true,
    google: true,
    // Next Google sign-in hits an address that already has a password and is not hosted by Google.
    taken: false,
    lifetime: 900,
    grace: 60_000,
    fresh: 10 * 60_000,
    down: false,
    asked: [] as string[],
    mails: [] as { to: string; mode: string; link: string }[],
  };

  const accountOf = (email: string, confirmed: boolean, password = ''): Account => {
    const found = accounts.get(email) ?? { id: `user-${random(6)}`, email, password, confirmed, createdAt: Date.now() };
    accounts.set(email, found);
    return found;
  };
  const mail = (to: string, mode: string): void => {
    const code = random();
    codes.set(code, { email: to, mode });
    control.mails.push({ to, mode, link: `/auth/action#mode=${mode}&oobCode=${code}` });
  };

  // What Google sent a browser back with, and what that browser must know to use it. Each works once.
  const googleCodes = new Map<string, { email: string; nonce: string; challenge: string }>();

  // As in packages/auth: the refresh token is in a cookie of its session, and never in an answer.
  const cookieOf = (id: string): string => `__Host-goaal-refresh-${id}`;
  const refreshIn = (request: IncomingMessage, id = ''): string =>
    request.headers.cookie?.split('; ').find(item => item.startsWith(`${cookieOf(id)}=`))?.slice(cookieOf(id).length + 1) ?? '';

  async function tokens(login: Login): Promise<Reply> {
    const { account } = login;
    const accessToken = await new SignJWT({ sid: login.id, jti: random(4) }).setProtectedHeader({ alg: 'ES256', kid: 'test' })
      .setIssuer(ISSUER).setAudience(AUDIENCE).setSubject(account.id).setIssuedAt().setExpirationTime(Math.floor(Date.now() / 1000) + control.lifetime).sign(pair.privateKey);
    return [200, {
      accessToken, sessionId: login.id, expiresIn: control.lifetime, tokenType: 'Bearer',
      user: { id: account.id, email: account.email, emailVerified: true, createdAt: account.createdAt },
    }, `${cookieOf(login.id)}=${login.refresh}; Path=/; Max-Age=604800; HttpOnly; SameSite=Strict; Secure`];
  }
  const signedIn = (account: Account): Promise<Reply> => {
    const login = { id: random(8), account, refresh: random(), before: '', changedAt: 0, signedInAt: Date.now(), ended: false };
    logins.push(login);
    return tokens(login);
  };
  const loginOf = (request: IncomingMessage): Login | undefined => {
    const payload = /^Bearer [^.]+\.([^.]+)\./.exec(request.headers.authorization ?? '')?.[1];
    if (!payload) return undefined;
    let sid = '';
    try { ({ sid } = JSON.parse(Buffer.from(payload, 'base64url').toString()) as { sid: string }); } catch { return undefined; }
    return logins.find(login => login.id === sid && !login.ended);
  };

  async function answer(route: string, body: Body, request: IncomingMessage): Promise<Reply> {
    const email = body.email?.toLowerCase() ?? '';
    const account = accounts.get(email);
    switch (route) {
      case 'GET /v1/status': return [200, {
        status: 'ok', issuer: ISSUER, audience: AUDIENCE,
        email: control.email,
        google: control.google ? { clientId: GOOGLE_CLIENT } : null,
      }];
      case 'POST /v1/signup':
        if ((body.password?.length ?? 0) < 8) return refuse(400, 'password must have 8 to 128 characters');
        if (!account) { accountOf(email, false, body.password); mail(email, 'verifyEmail'); }
        return [200, { checkEmail: true, emailToken: `mail:${email}` }];
      case 'POST /v1/signin':
        if (!account || !account.confirmed || account.password !== body.password) return refuse(401, 'invalid credentials');
        return signedIn(account);
      case 'POST /v1/signin/google': {
        const google = googleCodes.get(body.code ?? '');
        googleCodes.delete(body.code ?? '');
        const proof = createHash('sha256').update(body.codeVerifier ?? '').digest('base64url');
        if (!google || !body.nonce || google.nonce !== digest(body.nonce) || google.challenge !== proof || body.redirectUri !== REDIRECT) return refuse(401, 'invalid google code');
        if (control.taken) return refuse(409, 'an account with this email already exists');
        return signedIn(accountOf(google.email, true));
      }
      case 'POST /v1/email/verify/send': {
        if (!body.emailToken?.startsWith('mail:')) return refuse(400, 'emailToken is required');
        const target = accounts.get(body.emailToken.slice('mail:'.length));
        if (target && !target.confirmed) mail(target.email, 'verifyEmail');
        return [200, { sent: true }];
      }
      case 'POST /v1/email/verify/confirm':
      case 'POST /v1/password/reset/confirm': {
        const isReset = route.includes('reset');
        const code = codes.get(body.oobCode ?? '');
        const found = code && accounts.get(code.email);
        if (!found || code.mode !== (isReset ? 'resetPassword' : 'verifyEmail')) return refuse(400, 'the code is old or used');
        codes.delete(body.oobCode!);
        found.confirmed = true;
        if (!isReset) return [200, { confirmed: true, email: found.email }];
        found.password = body.newPassword ?? '';
        for (const login of logins) if (login.account === found) login.ended = true;
        return [200, { reset: true, email: found.email }];
      }
      case 'POST /v1/password/reset/send':
        if (account) mail(email, 'resetPassword');
        return [200, { sent: true }];
      case 'POST /v1/token/refresh': {
        const refreshToken = refreshIn(request, body.sessionId);
        const login = logins.find(one => one.id === body.sessionId && !one.ended && refreshToken && (one.refresh === refreshToken || one.before.split(' ').includes(refreshToken)));
        if (!login) return refuse(401, 'signed out');
        if (login.refresh === refreshToken) Object.assign(login, { refresh: random(), before: `${refreshToken} ${login.before}`, changedAt: Date.now() });
        else if (!login.before.startsWith(refreshToken) || Date.now() - login.changedAt >= control.grace) {
          login.ended = true;
          return refuse(401, 'an old refresh token was used');
        }
        return tokens(login);
      }
      case 'POST /v1/token/revoke':
        for (const login of logins) if (login.id === body.sessionId && login.refresh === refreshIn(request, login.id)) login.ended = true;
        return [200, { revoked: true }, `${cookieOf(body.sessionId ?? '')}=; Path=/; Max-Age=0; HttpOnly; SameSite=Strict; Secure`];
    }

    if (route === 'POST /v1/cli/start') {
      const userCode = [0, 0].map(() => random(2).toUpperCase()).join('-');
      commands.set(userCode, { label: body.label ?? '', place: body.place ?? '', startedAt: Date.now(), approvedBy: '', late: false });
      return [200, { userCode }];
    }
    const login = loginOf(request);
    if (!login) return refuse(401, 'sign in first');
    if (route === 'DELETE /v1/account') {
      if (Date.now() - login.signedInAt >= control.fresh) return refuse(403, 'sign in again', { signInAgain: true });
      accounts.delete(login.account.email);
      for (const one of logins) if (one.account === login.account) one.ended = true;
      return [200, { deleted: true, goalsDeleted: true }];
    }
    if (route === 'POST /v1/cli/lookup' || route === 'POST /v1/cli/approve') {
      const command = commands.get(body.userCode ?? '');
      if (!command || command.approvedBy) return refuse(404, 'no such code');
      if (command.late) return refuse(410, 'the code is too old');
      const { label, place, startedAt } = command;
      if (route.endsWith('lookup')) return [200, { label, ...(place ? { place } : {}), startedAt, expiresAt: startedAt + 300_000 }];
      if (Date.now() - login.signedInAt >= control.fresh) return refuse(403, 'sign in again', { signInAgain: true });
      command.approvedBy = login.account.id;
      grants.push({ id: random(8), account: login.account.id, label, createdAt: Date.now(), lastUsedAt: Date.now() });
      return [200, { approved: true, label }];
    }
    if (route === 'GET /v1/cli/grants') return [200, { grants: grants.filter(grant => grant.account === login.account.id).map(({ account: _, ...grant }) => grant) }];
    if (route.startsWith('DELETE /v1/cli/grants/')) {
      const index = grants.findIndex(grant => grant.account === login.account.id && route.endsWith(`/${grant.id}`));
      if (index < 0) return refuse(404, 'no such grant');
      grants.splice(index, 1);
      return [200, { revoked: true }];
    }
    return refuse(404, 'no such route');
  }

  async function handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    if (control.down) return void request.socket.destroy();
    const headers = {
      'Access-Control-Allow-Origin': request.headers.origin ?? '', 'Access-Control-Allow-Credentials': 'true', 'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
      'Access-Control-Allow-Headers': 'Authorization, Content-Type', 'Access-Control-Allow-Private-Network': 'true', 'Content-Type': 'application/json',
    };
    if (request.method === 'OPTIONS') return void response.writeHead(204, headers).end();
    let text = '';
    for await (const chunk of request) text += String(chunk);
    const { pathname, search } = new URL(request.url ?? '', ISSUER);
    control.asked.push(`${request.method} ${pathname}${search}`);
    const [status, data, cookie] = await answer(`${request.method} ${pathname}`, text ? JSON.parse(text) as Body : {}, request);
    response.writeHead(status, { ...headers, ...(cookie ? { 'Set-Cookie': cookie } : {}) }).end(JSON.stringify({ code: status, data, success: status < 400 }));
  }

  const server = createServer((request, response) => { handle(request, response).catch(() => response.destroy()); }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  return Object.assign(control, {
    url, keys,
    addAccount: (email: string, password: string): string => accountOf(email, true, password).id,
    idOf: (email: string): string => accounts.get(email)?.id ?? '',
    startCommand: async (label: string, place = 'Lagos, NG'): Promise<string> =>
      ((await answer('POST /v1/cli/start', { label, place }, null as unknown as IncomingMessage))[1] as { userCode: string }).userCode,
    endSessions: (email: string): void => { for (const login of logins) if (login.account.email === email) login.ended = true; },
    googleCode: (email: string, nonce: string, challenge: string): string => {
      const code = random();
      googleCodes.set(code, { email, nonce, challenge });
      return code;
    },
    lastMail: (to: string): string => control.mails.findLast(one => one.to === to)?.link ?? '',
    openSessions: (email: string): number => logins.filter(login => login.account.email === email && !login.ended).length,
    async stop(): Promise<void> { server.closeAllConnections(); await new Promise(done => server.close(done)); },
  });
}
