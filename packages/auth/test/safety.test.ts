// Security invariants, races, enumeration protection, refresh token reuse, key rotation, and alarm retries.
import { env, runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { addressOf } from '../src/helpers/@address.ts';
import { refreshCookie } from '../src/helpers/@cookies.ts';
import { generateSigningKeyPair, signJwt, verifyJwt } from '../src/helpers/@jwt.ts';
import { hashPassword, PasswordBusyError } from '../src/helpers/@password.ts';
import errorHandler from '../src/errors/errorHandler.ts';
import { serviceConfig } from '../src/constants/config.ts';
import { authStoreOf } from '../src/models/account/index.ts';
import type { AuthStore } from '../src/models/account/authStore.ts';
import { checkGoogleToken, clearGoogleKeysCache } from '../src/models/providers/google.ts';
import type { Env, RouteContext } from '../src/types/_interface.ts';
import { api, APP, GOOGLE_CLIENT, googleToken, MockGoaalServer, parseMail, refresh, type SentMail } from './helpers.ts';

const mail = vi.hoisted(() => ({ sent: [] as SentMail[], isDown: false }));
vi.mock('../src/models/mail/smtp.ts', () => ({
  SmtpError: class extends Error {},
  deliver: async (_: unknown, { to, message }: { to: string; message: string }) => {
    if (mail.isDown) throw new Error(`no connection for ${to}`);
    mail.sent.push(parseMail(to, message));
  },
}));

let server: MockGoaalServer;
const PASSWORD = 'Password123!';
const NEW = 'NewPassword456!';
const HOUR = 60 * 60 * 1000;

beforeEach(() => {
  Object.assign(mail, { sent: [], isDown: false });
  server = new MockGoaalServer();
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.hostname === 'server.test') return server.handle(url, init);
    throw new Error(`unexpected fetch to ${url.hostname}`);
  });
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const store = () => authStoreOf(env as unknown as Env);
const inStore = <T>(look: (instance: AuthStore, state: DurableObjectState) => T | Promise<T>) => runInDurableObject(store() as any, look as any) as Promise<T>;
const later = (time: number) => vi.useFakeTimers({ now: Date.now() + time, toFake: ['Date'] });
const newEmail = () => `s${crypto.randomUUID()}@example.com`;
const me = async (token: string) => (await api('/v1/me', undefined, { token })).status;
const signIn = (email: string, password = PASSWORD) => api('/v1/signin', { email, password });
const mailTo = (email: string, count = 1): Promise<SentMail> => vi.waitFor(() => {
  const all = mail.sent.filter(({ to }) => to === email.toLowerCase());
  expect(all).toHaveLength(count);
  return all.at(-1)!;
});
async function signUp(email = newEmail()) {
  await api('/v1/signup', { email, password: PASSWORD });
  await api('/v1/email/verify/confirm', { oobCode: (await mailTo(email)).code });
  const { body: { data }, refreshToken } = await signIn(email);
  return { email, id: data.user.id as string, token: data.accessToken as string, refreshToken };
}
async function command(token: string) {
  const { sessionId, pollSecret, userCode } = (await api('/v1/cli/start', { label: 'Laptop' })).body.data;
  const approved = await api('/v1/cli/approve', { userCode }, { token });
  const poll = () => api('/v1/cli/poll', { sessionId, pollSecret });
  return { approved, poll };
}

it('CLI tokens cannot manage the account or approve other computers', async () => {
  const person = await signUp();
  const { body: { data } } = await (await command(person.token)).poll();
  const token = data.accessToken;
  expect(await me(token)).toBe(200);
  for (const [method, path, body] of [
    ['DELETE', '/v1/account', undefined],
    ['POST', '/v1/cli/lookup', { userCode: 'AAAA-AAAA' }],
    ['POST', '/v1/cli/approve', { userCode: 'AAAA-AAAA' }],
    ['GET', '/v1/cli/grants', undefined],
    ['DELETE', `/v1/cli/grants/${data.grantId}`, undefined],
  ] as const) expect((await api(path, body, { method, token })).status, path).toBe(403);
});

it('password reset ends all active sessions and pending CLI approvals', async () => {
  const person = await signUp();
  const cli = await command(person.token);
  await api('/v1/password/reset/send', { email: person.email });
  const reset = await mailTo(person.email, 2);
  expect((await api('/v1/password/reset/confirm', { oobCode: reset.code, newPassword: NEW })).status).toBe(200);
  expect((await refresh(person.refreshToken)).status).toBe(401);
  expect((await cli.poll()).status).toBe(410);
});

it('sign-up and reset never reveal whether an email has an account', async () => {
  const person = await signUp();
  const nobody = newEmail();
  const [knownSignUp, unknownSignUp] = [
    await api('/v1/signup', { email: person.email, password: NEW }),
    await api('/v1/signup', { email: nobody, password: NEW }),
  ];
  expect([knownSignUp.status, unknownSignUp.status]).toEqual([200, 200]);
  expect(knownSignUp.body.data).toMatchObject({ checkEmail: true, emailToken: expect.any(String) });
  expect(unknownSignUp.body.data).toMatchObject({ checkEmail: true, emailToken: expect.any(String) });
  expect(Object.keys(knownSignUp.body.data).sort()).toEqual(Object.keys(unknownSignUp.body.data).sort());

  // Both signup emailTokens work identically with /v1/email/verify/send (reset vs confirm).
  const [knownResend, unknownResend] = [
    await api('/v1/email/verify/send', { emailToken: knownSignUp.body.data.emailToken }),
    await api('/v1/email/verify/send', { emailToken: unknownSignUp.body.data.emailToken }),
  ];
  expect([knownResend.status, knownResend.body]).toEqual([unknownResend.status, unknownResend.body]);
  expect(knownResend.status).toBe(200);
  expect((await mailTo(person.email, 3)).mode).toBe('resetPassword');
  expect((await mailTo(nobody, 2)).mode).toBe('verifyEmail');

  const [knownReset, unknownReset] = [
    await api('/v1/password/reset/send', { email: person.email }),
    await api('/v1/password/reset/send', { email: nobody }),
  ];
  expect([knownReset.status, knownReset.body]).toEqual([unknownReset.status, unknownReset.body]);

  // /v1/signin returns uniform 401 for wrong password, unconfirmed sign-up, and unknown email.
  expect((await signIn(person.email, NEW)).status).toBe(401);
  expect((await signIn(person.email)).status).toBe(200);
  const [wrong, unconfirmed, missing] = [
    await signIn(person.email, 'wrong password'),
    await signIn(nobody, NEW),
    await signIn(newEmail(), 'wrong password'),
  ];
  expect([wrong.status, wrong.body]).toEqual([unconfirmed.status, unconfirmed.body]);
  expect([wrong.status, wrong.body]).toEqual([missing.status, missing.body]);
});

it('a stranger signing up first changes nothing for the owner and cannot inject displayName on reset', async () => {
  const email = newEmail();
  await api('/v1/signup', { email, password: 'of the stranger', displayName: 'Fake Admin' });
  const stranger = await mailTo(email);
  await api('/v1/signup', { email, password: PASSWORD, displayName: 'Real Owner' });
  await api('/v1/email/verify/confirm', { oobCode: (await mailTo(email, 2)).code });
  expect((await signIn(email)).body.data.user.displayName).toBe('Real Owner');
  expect((await signIn(email, 'of the stranger')).status).toBe(401);
  expect((await api('/v1/email/verify/confirm', { oobCode: stranger.code })).status).toBe(400);

  // Confirming an unconfirmed sign-up via password reset must not keep a stranger's displayName.
  const late = newEmail();
  await api('/v1/signup', { email: late, password: 'of the stranger', displayName: 'Injected Name' });
  await mailTo(late);
  await api('/v1/password/reset/send', { email: late });
  expect((await api('/v1/password/reset/confirm', { oobCode: (await mailTo(late, 2)).code, newPassword: NEW })).status).toBe(200);
  const signedIn = await signIn(late, NEW);
  expect(signedIn.status).toBe(200);
  expect(signedIn.body.data.user.displayName).toBeUndefined();
});

it('shows CLI request metadata before approval', async () => {
  const person = await signUp();
  const { userCode } = (await api('/v1/cli/start', { label: 'Work laptop' })).body.data;
  const shown = await api('/v1/cli/lookup', { userCode: userCode.toLowerCase() }, { token: person.token });
  expect(shown.body.data).toMatchObject({ label: 'Work laptop' });
  expect(shown.body.data.expiresAt).toBeGreaterThan(shown.body.data.startedAt);
  expect((await api('/v1/cli/lookup', { userCode })).status).toBe(401);
  expect((await api('/v1/cli/lookup', { userCode: 'AAAA-AAAA' }, { token: person.token })).status).toBe(404);
});

it('allows concurrent refresh within grace window and revokes session on old token reuse', async () => {
  const { refreshToken } = await signUp();
  const [one, two] = await Promise.all([refresh(refreshToken), refresh(refreshToken)]);
  expect([one.status, two.status]).toEqual([200, 200]);
  expect(two.refreshToken).toBe(one.refreshToken);
  const next = (await refresh(one.refreshToken)).refreshToken;
  expect((await refresh(refreshToken)).status).toBe(401);
  expect((await refresh(next)).status).toBe(401);

  const late = await signUp();
  const after = (await refresh(late.refreshToken)).refreshToken;
  later(2 * 60 * 1000);
  expect((await refresh(late.refreshToken)).status).toBe(401);
  expect((await refresh(after)).status).toBe(401);
});

it('forged refresh tokens cannot harm the session they name', async () => {
  const { refreshToken } = await signUp();
  const [session] = refreshToken.split('.');
  for (const wrong of [`${session}.1.${'A'.repeat(43)}`, `${session}.0.${refreshToken.split('.')[2]}`, 'grt_x']) {
    expect((await refresh(wrong)).status).toBe(401);
  }
  expect((await refresh(refreshToken)).status).toBe(200);
});

it('a CLI grant revoked mid-refresh stays revoked', async () => {
  const person = await signUp();
  const { grantId, refreshToken } = (await (await command(person.token)).poll()).body.data;
  await inStore(async instance => {
    const inner = instance as any;
    const sign = inner.accessTokenOf.bind(inner);
    inner.accessTokenOf = async (...parts: unknown[]) => { await instance.revokeCliGrant(person.id, grantId); return sign(...parts); };
    try { expect((await instance.refreshSession(refreshToken, 'cli')).status).toBe(401); } finally { delete inner.accessTokenOf; }
    expect((await instance.listCliGrants(person.id)).data!.grants).toEqual([]);
  });
  expect((await refresh(refreshToken)).status).toBe(401);
});

it('expired CLI grants do not count toward MAX_CLI_GRANTS', async () => {
  const person = await signUp();
  const values = await inStore(instance => (instance as any).env);
  await inStore(instance => { (instance as any).env = { ...values, MAX_CLI_GRANTS: '1' }; });
  try {
    expect((await (await command(person.token)).poll()).status).toBe(200);
    expect((await command(person.token)).approved.status).toBe(409);
    later(8 * 24 * HOUR);
    const { accessToken } = (await signIn(person.email)).body.data;
    expect((await api('/v1/cli/grants', undefined, { token: accessToken })).body.data.grants).toEqual([]);
    const next = await command(accessToken);
    expect([next.approved.status, (await next.poll()).status]).toEqual([200, 200]);
  } finally { await inStore(instance => { (instance as any).env = values; }); }
});

it('alarm removes expired CLI sessions and idle web sessions while keeping active ones', async () => {
  const others = new Set(await inStore((_, { storage }) => [...storage.kv.list()].map(([key]) => key)));
  const [old, active] = [await signUp(), await signUp()];
  await api('/v1/cli/start', {});
  const keys = () => inStore((_, { storage }) => [...storage.kv.list()].map(([key]) => key)).then(all => all.filter(key => !others.has(key)));
  expect((await keys()).filter(key => /^(cliSession|cliCode):/.test(key))).toHaveLength(2);
  const isLeft = async (id: string) => (await keys()).some(key => key.startsWith(`userSession:${id}:`));
  later(5 * 24 * HOUR);
  const { refreshToken } = await refresh(active.refreshToken);
  expect(await runDurableObjectAlarm(store() as any)).toBe(true);
  expect((await keys()).filter(key => /^(cliSession|cliCode):/.test(key))).toEqual([]);
  expect([await isLeft(old.id), await isLeft(active.id)]).toEqual([true, true]);
  later(3 * 24 * HOUR);
  await runDurableObjectAlarm(store() as any);
  expect([await isLeft(old.id), await isLeft(active.id)]).toEqual([false, true]);
  expect((await refresh(refreshToken)).status).toBe(200);
});

it('retries deleting goals on SERVER_URL via alarm when the server is temporarily down', async () => {
  const person = await signUp();
  expect((await api('/v1/account', undefined, { method: 'DELETE', token: person.token, vars: { SERVER_URL: '' } })).status).toBe(503);

  server.isDown = true;
  const deleted = await api('/v1/account', undefined, { method: 'DELETE', token: person.token });
  expect(deleted.body.data).toEqual({ deleted: true, goalsDeleted: false });
  expect([await me(person.token), (await refresh(person.refreshToken)).status]).toEqual([401, 401]);

  server.isDown = false;
  await runDurableObjectAlarm(store() as any);
  expect(server.deleted).toEqual([person.id]);
  const left = await inStore((_, { storage }) => JSON.stringify([...storage.kv.list()]));
  expect([left.includes(person.id), left.includes(person.email)]).toEqual([false, false]);
});

it('rotates signing keys cleanly and caches JWKS responses', async () => {
  const { token } = await signUp();
  const values = await inStore(instance => (instance as any).env);
  const use = (key?: string) => inStore(instance => { Object.assign(instance as any, { cachedKey: undefined, env: { ...values, AUTH_SIGNING_JWK: key } }); return instance.publicJwks(); });
  try {
    const names = new Set<string>();
    for (let round = 0; round < 2; round++) {
      const keys = await use(JSON.stringify({ ...(await generateSigningKeyPair()).privateJwk, kid: 'mine' }));
      names.add(keys[0]!.kid!);
      await verifyJwt(token, keys, { issuer: 'https://auth.test' });
      expect(await me(token)).toBe(200);
    }
    expect([names.size, names.has('mine')]).toEqual([2, false]);
    later(HOUR);
    expect(await inStore(instance => instance.publicJwks())).toHaveLength(1);
  } finally { await use(); }

  await api('/.well-known/jwks.json');
  const asked = await inStore(instance => vi.spyOn(instance, 'publicJwks'));
  for (let count = 0; count < 10; count++) expect((await api('/.well-known/jwks.json')).status).toBe(200);
  expect(asked).not.toHaveBeenCalled();
});

it('rate-limits CLI starts per IPv6 /64 prefix and strips IPv4 ports', async () => {
  const from = (ip: string) => addressOf({ request: new Request('https://auth.test', { headers: { 'cf-connecting-ip': ip } }) } as RouteContext);
  expect(new Set(['2001:db8:0:7::1', '2001:0db8:0000:0007:abcd::', '2001:db8::7:1:2:3:4'].map(from))).toEqual(new Set(['2001:db8:0:7::/64']));
  expect([from('2001:db8:0:8::1'), from('192.0.2.1'), from('1.2.3.4:54321'), from('::1')]).toEqual(['2001:db8:0:8::/64', '192.0.2.1', '1.2.3.4', '0:0:0:0::/64']);
  const answers = [];
  for (let count = 0; count < 21; count++) answers.push((await api('/v1/cli/start', {}, { ip: `2001:db8:1:1::${count + 1}` })).status);
  expect([answers.filter(status => status === 200).length, answers.at(-1)]).toEqual([20, 429]);
});

it('prevents Google JWKS cache-busting, deduplicates fetches, and applies fetch timeout', async () => {
  clearGoogleKeysCache();
  const keyA = await generateSigningKeyPair();
  const keyB = await generateSigningKeyPair();
  let activeKeys = [keyA.publicJwk];
  let fetches = 0;
  let sawSignal = false;
  let releaseFetch!: () => void;
  let blockFirstFetch = true;

  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.href !== 'https://www.googleapis.com/oauth2/v3/certs') throw new Error(`unexpected ${url.href}`);
    fetches++;
    sawSignal = init?.signal instanceof AbortSignal;
    if (blockFirstFetch) {
      await new Promise<void>(resolve => { releaseFetch = resolve; });
    }
    return Response.json({ keys: activeKeys });
  });

  const cfg = serviceConfig({ GOOGLE_CLIENT_ID: GOOGLE_CLIENT, GOOGLE_CLIENT_SECRET: 'x' } as Env);
  const validA = await googleToken({ email: 'a@gmail.com' }, keyA);
  // Concurrent calls deduplicate into a single in-flight JWKS fetch.
  const p1 = checkGoogleToken(cfg, validA);
  const p2 = checkGoogleToken(cfg, validA);
  await vi.waitFor(() => expect(fetches).toBe(1));
  blockFirstFetch = false;
  releaseFetch();
  const [r1, r2] = await Promise.all([p1, p2]);
  expect([r1.status, r2.status, fetches, sawSignal]).toEqual([200, 200, 1, true]);

  // Known kid with bad signature does NOT trigger a refresh fetch.
  const tamperedA = `${validA.slice(0, -4)}AAAA`;
  expect((await checkGoogleToken(cfg, tamperedA)).status).toBe(401);
  expect(fetches).toBe(1);

  // Unknown kid within 30s cooldown does NOT trigger a refresh fetch.
  const validB = await googleToken({ email: 'b@gmail.com' }, keyB);
  activeKeys = [keyB.publicJwk];
  expect((await checkGoogleToken(cfg, validB)).status).toBe(401);
  expect(fetches).toBe(1);

  // Unknown kid after 30s cooldown refreshes JWKS once and succeeds.
  later(31_000);
  expect((await checkGoogleToken(cfg, validB)).status).toBe(200);
  expect(fetches).toBe(2);
});

it('validates JWT nbf and multi-audience azp claims', async () => {
  const key = await generateSigningKeyPair();
  const now = Math.floor(Date.now() / 1000);
  const base = { iss: 'https://auth.test', sub: 'usr_1', aud: 'goaal', iat: now, exp: now + 300 };

  const futureNbf = await signJwt({ ...base, nbf: now + 60 }, key.privateJwk, key.kid);
  await expect(verifyJwt(futureNbf, [key.publicJwk], { audience: 'goaal' })).rejects.toThrow(/not yet valid/);

  const multiNoAzp = await signJwt({ ...base, aud: ['goaal', 'other'] }, key.privateJwk, key.kid);
  await expect(verifyJwt(multiNoAzp, [key.publicJwk], { audience: 'goaal' })).rejects.toThrow(/azp/);

  const wrongAzp = await signJwt({ ...base, azp: 'other' }, key.privateJwk, key.kid);
  await expect(verifyJwt(wrongAzp, [key.publicJwk], { audience: 'goaal' })).rejects.toThrow(/azp/);

  const multiGoodAzp = await signJwt({ ...base, aud: ['goaal', 'other'], azp: 'goaal', nbf: now - 1 }, key.privateJwk, key.kid);
  expect((await verifyJwt(multiGoodAzp, [key.publicJwk], { audience: 'goaal' })).payload.sub).toBe('usr_1');
});

it('caps scrypt queue and maps PasswordBusyError to 503 with Retry-After', async () => {
  const res = errorHandler(new PasswordBusyError(), 'signin');
  expect([res.status, res.headers.get('retry-after')]).toEqual([503, '5']);
  expect((await res.json() as any).data.errors).toBe('too busy, try again shortly');

  // 4 active + 16 queued = 20 allowed; 21st concurrent scrypt rejects immediately with PasswordBusyError.
  const results = await Promise.allSettled(Array.from({ length: 22 }, (_, i) => hashPassword(`Pass${i}!1234`, { algorithm: 'scrypt', pepper: undefined })));
  const rejected = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
  expect(rejected.length).toBeGreaterThanOrEqual(2);
  expect(rejected.every(r => r.reason instanceof PasswordBusyError)).toBe(true);
});

it('keeps the refresh token of a browser in a cookie that no script can read', async () => {
  const email = newEmail();
  await signUp(email);
  const answer = await signIn(email);
  const { sessionId } = answer.body.data;
  expect(JSON.stringify(answer.body)).not.toContain('grt_');
  expect(answer.cookie).toBe(`__Host-goaal-refresh-${sessionId}=${answer.refreshToken}; Path=/; Max-Age=604800; HttpOnly; SameSite=Strict; Secure`);

  const cookie = `__Host-goaal-refresh-${sessionId}=${answer.refreshToken}`;
  const ask = (path: string, options: object) => api(path, { sessionId }, options);
  // Without the page that asks, from another page, and without the cookie.
  expect((await ask('/v1/token/refresh', { cookie })).status).toBe(403);
  expect((await ask('/v1/token/refresh', { cookie, origin: 'https://evil.test' })).status).toBe(403);
  expect((await ask('/v1/token/refresh', { origin: APP })).status).toBe(401);
  // A copy of the token is of no use outside the cookie.
  expect((await api('/v1/token/refresh', { refreshToken: answer.refreshToken })).status).toBe(401);

  const next = await ask('/v1/token/refresh', { cookie, origin: APP });
  expect([next.status, next.body.data.sessionId, next.refreshToken === answer.refreshToken]).toEqual([200, sessionId, false]);
  expect(JSON.stringify(next.body)).not.toContain('grt_');

  // Another sign-in in the same browser has a cookie of its own.
  expect((await signIn(email)).cookie.split('=')[0]).not.toBe(answer.cookie.split('=')[0]);

  const over = await ask('/v1/token/revoke', { cookie: `__Host-goaal-refresh-${sessionId}=${next.refreshToken}`, origin: APP });
  expect([over.status, over.cookie]).toEqual([200, `__Host-goaal-refresh-${sessionId}=; Path=/; Max-Age=0; HttpOnly; SameSite=Strict; Secure`]);
  const ended = await ask('/v1/token/refresh', { cookie: `__Host-goaal-refresh-${sessionId}=${next.refreshToken}`, origin: APP });
  expect([ended.status, ended.cookie.includes('Max-Age=0')]).toEqual([401, true]);
});

it('leaves `Secure` out only for a service without HTTPS, which browsers need for local tests', () => {
  const config = serviceConfig({ AUTH_ISSUER: 'http://localhost:4319' } as Env);
  expect(refreshCookie(config, 'ws_12345678', 'x')).toBe('goaal-refresh-ws_12345678=x; Path=/; Max-Age=604800; HttpOnly; SameSite=Strict');
});
