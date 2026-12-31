// A small stand-in for the sign-in service (packages/auth), for sign-in.spec.ts. It gives real tokens, signed with a key
// of its own, so the real Goaal server accepts them. It follows the same answers, and forgets everything when it stops.
// Nothing here is ever sent to Google, Firebase or an OpenID service.
import { createHash, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';

export const ISSUER = 'https://sign-in.test';
export const AUDIENCE = 'test';
export const GOOGLE_CLIENT = 'test-client.apps.googleusercontent.com';
export const OPENID = 'https://openid.test';

interface Account { id: string; email: string; password: string; confirmed: boolean; kind: 'firebase' | 'oidc'; createdAt: number }
interface Login { id: string; account: Account; refresh: string; before: string; changedAt: number; signedInAt: number; ended: boolean }
interface Grant { id: string; account: string; label: string; createdAt: number; lastUsedAt: number }
interface Command { label: string; place: string; startedAt: number; approvedBy: string; late: boolean }
type Body = Record<string, string | undefined>;
type Reply = [status: number, data: object];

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
  const trips = new Map<string, { secret: string; again: boolean }>();

  const control = {
    provider: 'firebase' as 'firebase' | 'oidc',
    // Seconds that an access token works.
    lifetime: 900,
    // How long the refresh token from before still gives the same answer.
    grace: 60_000,
    // How long after a sign-in someone may approve a computer.
    fresh: 10 * 60_000,
    // The service can't be reached.
    down: false,
    // What it was asked, in order.
    asked: [] as string[],
    // The links in the emails that it sent.
    mails: [] as { to: string; mode: string; link: string }[],
  };

  const accountOf = (email: string, kind: Account['kind'], confirmed: boolean, password = ''): Account => {
    const found = accounts.get(email) ?? { id: `user-${random(6)}`, email, password, confirmed, kind, createdAt: Date.now() };
    accounts.set(email, found);
    return found;
  };
  const mail = (to: string, mode: string): void => {
    const code = random();
    codes.set(code, { email: to, mode });
    control.mails.push({ to, mode, link: `/auth/action?mode=${mode}&oobCode=${code}&apiKey=test&lang=en` });
  };

  async function tokens(login: Login, extra: object = {}): Promise<Reply> {
    const { account } = login;
    const accessToken = await new SignJWT({ sid: login.id, jti: random(4) }).setProtectedHeader({ alg: 'ES256', kid: 'test' })
      .setIssuer(ISSUER).setAudience(AUDIENCE).setSubject(account.id).setIssuedAt().setExpirationTime(Math.floor(Date.now() / 1000) + control.lifetime).sign(pair.privateKey);
    return [200, {
      accessToken, refreshToken: login.refresh, expiresIn: control.lifetime, tokenType: 'Bearer', ...extra,
      user: { id: account.id, email: account.email, emailVerified: true, createdAt: account.createdAt, providers: [{ id: 'one', providerKey: account.kind, kind: account.kind, email: account.email, linkedAt: account.createdAt }] },
    }];
  }
  const signedIn = (account: Account, extra: object = {}): Promise<Reply> => {
    const login = { id: random(8), account, refresh: random(), before: '', changedAt: 0, signedInAt: Date.now(), ended: false };
    logins.push(login);
    return tokens(login, extra);
  };
  // Not by the time in the token: the server does that.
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
        status: 'ok', provider: control.provider, issuer: ISSUER, audience: AUDIENCE,
        providers: { firebase: control.provider === 'firebase', oidc: control.provider === 'oidc' },
        google: control.provider === 'firebase' ? { clientId: GOOGLE_CLIENT } : null,
      }];
      case 'POST /v1/signup':
        if ((body.password?.length ?? 0) < 8) return refuse(400, 'password must have 8 to 128 characters');
        if (!account) { accountOf(email, 'firebase', false, body.password); mail(email, 'verifyEmail'); }
        return [200, { checkEmail: true }];
      case 'POST /v1/signin':
        if (!account || account.password !== body.password) return refuse(401, 'wrong email or password');
        return account.confirmed ? signedIn(account, { firebaseIdToken: `password:${email}` }) : refuse(403, 'email is not confirmed', { firebaseIdToken: `password:${email}` });
      case 'POST /v1/signin/google': {
        let google = { email: '', nonce: '' };
        try { google = JSON.parse(Buffer.from(body.idToken ?? '', 'base64url').toString()) as typeof google; } catch { /* Refused below. */ }
        if (!google.email || !body.nonce || google.nonce !== digest(body.nonce)) return refuse(401, 'invalid google token');
        return signedIn(accountOf(google.email, 'firebase', true), { firebaseIdToken: `google:${google.email}` });
      }
      case 'POST /v1/email/verify/send':
        if (!body.firebaseIdToken?.startsWith('password:')) return refuse(401, 'invalid firebase token');
        mail(body.firebaseIdToken.slice('password:'.length), 'verifyEmail');
        return [200, { sent: true }];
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
      case 'POST /v1/oidc/start': {
        const [state, browserSecret] = [random(), random()];
        trips.set(state, { secret: browserSecret, again: Boolean(body.again) });
        return [200, { authorizeUrl: `${OPENID}/authorize?${new URLSearchParams({ state, redirect_uri: body.redirectUri ?? '' })}`, state, browserSecret }];
      }
      case 'POST /v1/oidc/callback': {
        const trip = trips.get(body.state ?? '');
        trips.delete(body.state ?? '');
        // The stand-in for the OpenID service sends the email as its code.
        return trip && trip.secret === body.browserSecret && body.code ? signedIn(accountOf(body.code, 'oidc', true)) : refuse(401, 'the sign-in did not start here');
      }
      case 'POST /v1/token/refresh': {
        const { refreshToken = '' } = body;
        const login = logins.find(one => !one.ended && (one.refresh === refreshToken || one.before.split(' ').includes(refreshToken)));
        if (!login) return refuse(401, 'signed out');
        if (login.refresh === refreshToken) Object.assign(login, { refresh: random(), before: `${refreshToken} ${login.before}`, changedAt: Date.now() });
        else if (!login.before.startsWith(refreshToken) || Date.now() - login.changedAt >= control.grace) {
          login.ended = true;
          return refuse(401, 'an old refresh token was used');
        }
        return tokens(login);
      }
      case 'POST /v1/token/revoke':
        for (const login of logins) if (login.refresh === body.refreshToken) login.ended = true;
        return [200, { revoked: true }];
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
      if (login.account.kind === 'firebase' && body.firebaseIdToken?.split(':')[1] !== login.account.email) return refuse(401, 'sign in again to delete this account');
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
      'Access-Control-Allow-Origin': request.headers.origin ?? '', 'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
      'Access-Control-Allow-Headers': 'Authorization, Content-Type', 'Access-Control-Allow-Private-Network': 'true', 'Content-Type': 'application/json',
    };
    if (request.method === 'OPTIONS') return void response.writeHead(204, headers).end();
    let text = '';
    for await (const chunk of request) text += String(chunk);
    // Nothing secret may ever be in an address.
    const { pathname, search } = new URL(request.url ?? '', ISSUER);
    control.asked.push(`${request.method} ${pathname}${search}`);
    const [status, data] = await answer(`${request.method} ${pathname}`, text ? JSON.parse(text) as Body : {}, request);
    response.writeHead(status, headers).end(JSON.stringify({ code: status, data, success: status < 400 }));
  }

  const server = createServer((request, response) => { handle(request, response).catch(() => response.destroy()); }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  return Object.assign(control, {
    url, keys,
    addAccount: (email: string, password: string): string => accountOf(email, 'firebase', true, password).id,
    idOf: (email: string): string => accounts.get(email)?.id ?? '',
    // What the goaal command does on a computer.
    startCommand: async (label: string, place = 'Lagos, NG'): Promise<string> =>
      ((await answer('POST /v1/cli/start', { label, place }, null as unknown as IncomingMessage))[1] as { userCode: string }).userCode,
    // As after 7 days, or a new password.
    endSessions: (email: string): void => { for (const login of logins) if (login.account.email === email) login.ended = true; },
    // Google answers with a token that has the nonce from the address.
    googleToken: (email: string, nonce: string): string => Buffer.from(JSON.stringify({ email, nonce })).toString('base64url'),
    lastMail: (to: string): string => control.mails.findLast(one => one.to === to)?.link ?? '',
    openSessions: (email: string): number => logins.filter(login => login.account.email === email && !login.ended).length,
    async stop(): Promise<void> { server.closeAllConnections(); await new Promise(done => server.close(done)); },
  });
}
