// Core auth flows: status/JWKS, email+password, Google, unified accounts, CLI grants, account deletion, CORS, and logs.
import { env, runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { generateSigningKeyPair, verifyJwt, type StoredSigningKey } from '../src/helpers/@jwt.ts';
import { hashPassword, isPassword } from '../src/helpers/@password.ts';
import { authStoreOf } from '../src/models/account/index.ts';
import { clearGoogleKeysCache } from '../src/models/providers/google.ts';
import type { Env } from '../src/types/_interface.ts';
import { api, APP, GOOGLE_CLIENT, GOOGLE_PAGE, GOOGLE_TOKEN_URL, googleAnswers, googleCode, googleSignIn, googleToken, MockGoaalServer, parseMail, refresh, type SentMail, VERIFIER, withToken } from './helpers.ts';

const mail = vi.hoisted(() => ({ sent: [] as SentMail[], isDown: false }));
vi.mock('../src/models/mail/smtp.ts', () => ({
  SmtpError: class extends Error {},
  deliver: async (_: unknown, { to, message }: { to: string; message: string }) => {
    if (mail.isDown) throw new Error(`no connection for ${to}`);
    mail.sent.push(parseMail(to, message));
  },
}));

const PASSWORD = 'Password123!';
const NEW = 'NewPassword456!';
const SCRYPT = { algorithm: 'scrypt', pepper: undefined } as const;

let server: MockGoaalServer;
let googleKey: StoredSigningKey;
let logged: unknown[];

const newEmail = (domain = 'example.com') => `a${crypto.randomUUID()}@${domain}`;
const mailTo = (email: string, count = 1): Promise<SentMail> => vi.waitFor(() => {
  const all = mail.sent.filter(({ to }) => to === email.toLowerCase());
  expect(all).toHaveLength(count);
  return all.at(-1)!;
});
const signIn = (email: string, password = PASSWORD) => api('/v1/signin', { email, password });
async function person(email = newEmail(), displayName = 'Ada') {
  const before = mail.sent.filter(({ to }) => to === email.toLowerCase()).length;
  await api('/v1/signup', { email, password: PASSWORD, displayName });
  await api('/v1/email/verify/confirm', { oobCode: (await mailTo(email, before + 1)).code });
  const res = await signIn(email);
  expect(res.status).toBe(200);
  return { email, ...(res.body.data as any), refreshToken: res.refreshToken };
}
const withGoogle = async (claims: Record<string, unknown>, nonce = 'secret', key = googleKey) =>
  googleSignIn(await googleToken(claims, key, nonce), nonce);

beforeEach(async () => {
  Object.assign(mail, { sent: [], isDown: false });
  server = new MockGoaalServer();
  googleKey = await generateSigningKeyPair();
  clearGoogleKeysCache();
  logged = [];
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation((...words) => { logged.push(words); });
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.hostname === 'server.test') return server.handle(url, init);
    if (url.href === GOOGLE_TOKEN_URL) return googleAnswers(init);
    if (url.href === 'https://www.googleapis.com/oauth2/v3/certs') return Response.json({ keys: [googleKey.publicJwk] });
    throw new Error(`unexpected fetch to ${url.hostname}`);
  });
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.useRealTimers(); });

describe('status and JWKS', () => {
  it('reports configured email/google methods and serves ES256 JWKS', async () => {
    const status = await api('/v1/status');
    expect(status.status).toBe(200);
    expect(status.body.data).toEqual({
      status: 'ok',
      issuer: 'https://auth.test',
      audience: 'goaal',
      email: true,
      google: { clientId: GOOGLE_CLIENT },
    });

    const googleOnly = await api('/v1/status', undefined, { vars: { SMTP_HOST: '' } });
    expect(googleOnly.body.data).toMatchObject({ email: false, google: { clientId: GOOGLE_CLIENT } });

    const emailOnly = await api('/v1/status', undefined, { vars: { GOOGLE_CLIENT_ID: '' } });
    expect(emailOnly.body.data).toMatchObject({ email: true, google: null });

    const wellKnown = await api('/.well-known/jwks.json');
    expect(wellKnown.status).toBe(200);
    expect(wellKnown.body.keys).toHaveLength(1);
    expect(wellKnown.body.keys[0]).toMatchObject({ kty: 'EC', crv: 'P-256', alg: 'ES256', use: 'sig' });
    expect((await api('/v1/jwks')).body.keys[0].kid).toBe(wellKnown.body.keys[0].kid);
  });
});

describe('Email & password flows', () => {
  it('signs up, resends confirmation, confirms email, signs in, rotates refresh token, and resets password', async () => {
    const email = `Ada.${newEmail()}`;
    const signUp = await api('/v1/signup', { email, password: PASSWORD, displayName: 'Ada' });
    expect(signUp.status).toBe(200);
    expect(signUp.body.data).toMatchObject({ checkEmail: true, emailToken: expect.any(String) });
    const first = await mailTo(email);
    expect(first.mode).toBe('verifyEmail');
    expect(first.link).toContain('/auth/action#mode=verifyEmail&oobCode=');
    expect(first.link).not.toContain('?');

    // Unconfirmed sign-in always returns uniform 401 invalid credentials (no enumeration oracle).
    for (const attempt of [await signIn(email, 'wrong password'), await signIn(email)]) {
      expect([attempt.status, attempt.body.data.errors, attempt.body.data.emailToken]).toEqual([401, 'invalid credentials', undefined]);
    }
    expect((await api('/v1/email/verify/send', { emailToken: 'made up' })).status).toBe(401);
    expect((await api('/v1/email/verify/send', { emailToken: signUp.body.data.emailToken })).status).toBe(200);
    const second = await mailTo(email, 2);

    // Codes only work for their own purpose and only once.
    expect((await api('/v1/password/reset/confirm', { oobCode: second.code, newPassword: NEW })).status).toBe(400);
    const confirmed = await api('/v1/email/verify/confirm', { oobCode: second.code });
    expect([confirmed.status, confirmed.body.data]).toEqual([200, { confirmed: true, email: email.toLowerCase() }]);
    for (const { code } of [first, second]) expect((await api('/v1/email/verify/confirm', { oobCode: code })).status).toBe(400);

    const { status, body: { data }, refreshToken } = await signIn(email.toUpperCase());
    expect(status).toBe(200);
    expect(data.user.id).toMatch(/^usr_/);
    expect(data.user).toMatchObject({ email: email.toLowerCase(), emailVerified: true, displayName: 'Ada' });
    expect(JSON.stringify(data)).not.toMatch(/firebase|scrypt/i);

    // Access token verifies against published JWKS.
    const jwks = (await api('/.well-known/jwks.json')).body.keys;
    const verified = await verifyJwt(data.accessToken, jwks, { issuer: 'https://auth.test', audience: 'goaal' });
    expect(verified.payload.sub).toBe(data.user.id);

    // Password reset invalidates all reset links and prior sessions.
    await api('/v1/password/reset/send', { email });
    const reset = await mailTo(email, 3);
    expect(reset.mode).toBe('resetPassword');
    expect(reset.link).toContain('/auth/action#mode=resetPassword&oobCode=');
    expect(reset.link).not.toContain('?');
    await api('/v1/password/reset/send', { email });
    const other = await mailTo(email, 4);
    const changed = await api('/v1/password/reset/confirm', { oobCode: reset.code, newPassword: NEW });
    expect([changed.status, changed.body.data]).toEqual([200, { reset: true, email: email.toLowerCase() }]);
    for (const { code } of [reset, other]) expect((await api('/v1/password/reset/confirm', { oobCode: code, newPassword: PASSWORD })).status).toBe(400);
    expect((await refresh(refreshToken)).status).toBe(401);
    expect((await api('/v1/me', undefined, { token: data.accessToken })).status).toBe(401);
    expect((await signIn(email)).status).toBe(401);

    const again = await signIn(email, NEW);
    expect(again.body.data.user.id).toBe(data.user.id);
    const refreshed = await refresh(again.refreshToken);
    expect(refreshed.status).toBe(200);
    expect(refreshed.refreshToken).not.toBe(again.refreshToken);
    expect((await withToken('/v1/token/revoke', refreshed.refreshToken)).status).toBe(200);
    expect((await refresh(refreshed.refreshToken)).status).toBe(401);
  });

  it('hashes passwords with scrypt and NFKC normalization', async () => {
    const [one, two] = [await hashPassword('caf\u00e9 caf\u00e9', SCRYPT), await hashPassword('caf\u00e9 caf\u00e9', SCRYPT)];
    expect(one).toMatch(/^scrypt\$16384\$8\$5\$[\w-]{22}\$[\w-]{43}$/);
    expect(one).not.toBe(two);
    expect(await isPassword('cafe\u0301 cafe\u0301', one, SCRYPT)).toBe(true);
    expect(await isPassword('cafe cafe', one, SCRYPT)).toBe(false);
    expect(await isPassword('', undefined, SCRYPT)).toBe(false);
  });
});

describe('Sign in with Google and unified accounts', () => {
  it('verifies Google ID tokens directly and rejects invalid tokens', async () => {
    const [sub, email] = [crypto.randomUUID(), newEmail('gmail.com')];
    const firstToken = await googleToken({ sub, email, name: `  ${'G'.repeat(100)}  ` }, googleKey, 'secret');
    const first = await googleSignIn(firstToken, 'secret');
    expect(first.status).toBe(200);
    expect(first.body.data.user).toMatchObject({ email, emailVerified: true, displayName: 'G'.repeat(80) });

    // Replaying the exact same Google ID token is rejected.
    const replay = await googleSignIn(firstToken, 'secret');
    expect([replay.status, replay.body.data.errors]).toEqual([401, 'invalid google token']);

    const again = await withGoogle({ sub, email: newEmail('gmail.com') });
    expect(again.body.data.user).toMatchObject({ id: first.body.data.user.id, email });

    const stranger = await generateSigningKeyPair();
    const refused = async (token: string, nonce?: string) => (await googleSignIn(token, nonce)).status;
    expect(await refused(await googleToken({ sub, email }, stranger), 'secret')).toBe(401);
    expect(await refused(await googleToken({ sub, email, aud: 'another-app' }, googleKey), 'secret')).toBe(401);
    expect(await refused(await googleToken({ sub, email, iss: 'https://evil.test' }, googleKey), 'secret')).toBe(401);
    expect(await refused(await googleToken({ sub, email, exp: 1 }, googleKey), 'secret')).toBe(401);
    expect(await refused(await googleToken({ sub, email }, googleKey), 'other-browser')).toBe(401);
    expect(await refused(await googleToken({ sub, email, nonce: undefined }, googleKey))).toBe(400);
    expect(await refused(await googleToken({ email: newEmail('gmail.com'), email_verified: false }, googleKey), 'secret')).toBe(403);

    // An old Google token iat does not satisfy recent sign-in for deletion.
    const old = await withGoogle({ sub, email, iat: Math.floor(Date.now() / 1000) - 1200 });
    const asked = await api('/v1/account', undefined, { method: 'DELETE', token: old.body.data.accessToken });
    expect([asked.status, asked.body.data.signInAgain]).toEqual([403, true]);
  });

  it('takes a Google code once, only from an allowed page with the right secrets', async () => {
    const claims = { sub: crypto.randomUUID(), email: newEmail('gmail.com') };
    const ask = async (change: Record<string, unknown> = {}, vars?: Partial<Env>) => {
      const answer = await api('/v1/signin/google', { code: await googleCode(await googleToken(claims, googleKey)), codeVerifier: VERIFIER, nonce: 'secret', redirectUri: GOOGLE_PAGE, ...change }, { vars });
      return [answer.status, answer.body.data.errors];
    };
    expect(await ask({ codeVerifier: 'w'.repeat(64) })).toEqual([401, 'invalid google code']);
    expect(await ask({ code: 'made-up' })).toEqual([401, 'invalid google code']);
    for (const redirectUri of ['https://evil.test/auth/google', `${APP}/elsewhere`, `${GOOGLE_PAGE}?x=1`, 'x']) expect(await ask({ redirectUri })).toEqual([400, 'invalid redirectUri']);
    expect(await ask({}, { GOOGLE_CLIENT_SECRET: 'wrong' })).toEqual([502, 'could not reach google']);
    expect(await ask({}, { GOOGLE_CLIENT_SECRET: '' })).toEqual([503, 'google sign-in is not configured']);
    expect(logged.flat().join(' ')).toContain('invalid_client');
    expect(logged.flat().join(' ')).not.toMatch(/google-secret|gmail/);

    const code = await googleCode(await googleToken(claims, googleKey));
    const once = () => api('/v1/signin/google', { code, codeVerifier: VERIFIER, nonce: 'secret', redirectUri: GOOGLE_PAGE });
    expect([(await once()).status, (await once()).status]).toEqual([200, 401]);
  });

  it('unifies password and Google under one account only when Google hosts the domain', async () => {
    const { email, user } = await person(newEmail('gmail.com'));
    expect((await withGoogle({ email })).body.data.user.id).toBe(user.id);
    expect((await signIn(email)).body.data.user.id).toBe(user.id);
    // Different Google sub for the same email is rejected.
    expect((await withGoogle({ email })).status).toBe(409);

    // Google first, then password sign-up sends reset link to add a password.
    const other = newEmail('gmail.com');
    const { id } = (await withGoogle({ email: other })).body.data.user;
    await api('/v1/signup', { email: other, password: PASSWORD });
    await api('/v1/password/reset/confirm', { oobCode: (await mailTo(other)).code, newPassword: NEW });
    expect((await signIn(other, NEW)).body.data.user.id).toBe(id);

    // Non-Gmail domain without Workspace `hd` gets 409; with `hd` merges cleanly.
    const elsewhere = await person();
    const taken = await withGoogle({ email: elsewhere.email });
    expect([taken.status, taken.body.data.errors]).toEqual([409, 'an account with this email already exists; sign in with the password']);
    expect((await withGoogle({ email: elsewhere.email, hd: 'example.com' })).body.data.user.id).toBe(elsewhere.user.id);

    // Unconfirmed password sign-up cannot piggyback on Google sign-in.
    const waiting = newEmail('gmail.com');
    await api('/v1/signup', { email: waiting, password: PASSWORD });
    expect((await withGoogle({ email: waiting })).status).toBe(200);
    expect((await signIn(waiting)).status).toBe(401);
    expect((await api('/v1/email/verify/confirm', { oobCode: (await mailTo(waiting)).code })).status).toBe(400);
  });
});

describe('CLI browser sign-in and revocable grants', () => {
  it('completes browser approval, issues CLI grants, preserves device ID, and revokes cleanly', async () => {
    const { accessToken: webToken, user } = await person();
    const started = await api('/v1/cli/start', { label: 'MacBook Pro' });
    expect(started.status).toBe(200);
    const { sessionId, userCode, pollSecret, authorizeUrl } = started.body.data;
    expect(authorizeUrl).toBe(`https://app.test/auth/cli#code=${encodeURIComponent(userCode)}`);

    expect((await api('/v1/cli/poll', { sessionId, pollSecret })).body.data.status).toBe('pending');
    expect((await api('/v1/cli/poll', { sessionId, pollSecret: 'wrong' })).status).toBe(403);
    expect((await api('/v1/cli/approve', { userCode }, { token: webToken })).status).toBe(200);

    const polled = await api('/v1/cli/poll', { sessionId, pollSecret });
    expect(polled.status).toBe(200);
    const { grantId, accessToken: cliToken, refreshToken: cliRefresh } = polled.body.data;
    expect(grantId).toMatch(/^cli_/);
    expect(polled.body.data.user.id).toBe(user.id);

    // Polling again before refresh returns the same grant.
    expect((await api('/v1/cli/poll', { sessionId, pollSecret })).body.data).toMatchObject({ grantId, refreshToken: cliRefresh });
    expect((await api('/v1/me', undefined, { token: cliToken })).status).toBe(200);

    // Revoking ends the CLI session immediately.
    expect((await api(`/v1/cli/grants/${grantId}`, undefined, { method: 'DELETE', token: webToken })).status).toBe(200);
    expect((await api('/v1/me', undefined, { token: cliToken })).status).toBe(401);
    expect((await refresh(cliRefresh)).status).toBe(401);
    expect((await api('/v1/cli/poll', { sessionId, pollSecret })).status).toBe(404);

    // Reconnecting with a lookalike name produces the same device ID.
    const claimsOf = (token: string) => JSON.parse(atob(token.split('.')[1]!.replaceAll('-', '+').replaceAll('_', '/')));
    const firstDevice = claimsOf(cliToken).device;
    const reconnect = async (label: string) => {
      const s = (await api('/v1/cli/start', { label })).body.data;
      await api('/v1/cli/approve', { userCode: s.userCode }, { token: webToken });
      const p = (await api('/v1/cli/poll', { sessionId: s.sessionId, pollSecret: s.pollSecret })).body.data;
      return claimsOf(p.accessToken) as { sid: string; device: string };
    };
    for (const name of ['MacBook\u200b Pro', 'MacBook\u00a0Pro', 'ＭacBook Pro']) {
      const { sid, device } = await reconnect(name);
      expect(device).toBe(firstDevice);
      await api(`/v1/cli/grants/${sid}`, undefined, { method: 'DELETE', token: webToken });
    }
    expect(claimsOf(webToken).device).toBeUndefined();
  });
});

describe('Account deletion, CORS, and privacy-safe logs', () => {
  it('deletes the account, goals, and allows re-registration with a new user ID', async () => {
    const { email, user, accessToken, refreshToken } = await person();
    const deleted = await api('/v1/account', undefined, { method: 'DELETE', token: accessToken });
    expect([deleted.status, deleted.body.data]).toEqual([200, { deleted: true, goalsDeleted: true }]);
    expect(server.deleted).toEqual([user.id]);
    expect((await api('/v1/me', undefined, { token: accessToken })).status).toBe(401);
    expect((await refresh(refreshToken)).status).toBe(401);
    expect((await signIn(email)).status).toBe(401);

    const left = await runInDurableObject(authStoreOf(env as unknown as Env), (_, state) =>
      [...state.storage.kv.list()].filter(entry => JSON.stringify(entry).includes(email.split('@')[0]!)));
    expect(left).toEqual([]);
    expect((await person(email)).user.id).not.toBe(user.id);
  });

  it('enforces CORS and keeps secrets and emails out of logs', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const allowed = await api('/v1/status', undefined, { origin: 'https://app.test' });
    expect([allowed.status, allowed.headers.get('access-control-allow-origin')]).toEqual([200, 'https://app.test']);
    expect(allowed.headers.get('access-control-allow-credentials')).toBe('true');
    const evil = await api('/v1/status', undefined, { origin: 'https://evil.test' });
    expect([evil.status, evil.headers.get('access-control-allow-credentials')]).toEqual([403, null]);

    mail.isDown = true;
    const secretEmail = `secret-${newEmail()}`;
    await api('/v1/signup', { email: secretEmail, password: PASSWORD });
    await vi.waitFor(() => expect(logged.length).toBeGreaterThan(0));
    const allLogs = [...logSpy.mock.calls, ...logged].flat().join(' ');
    expect(allLogs).not.toContain(secretEmail);
    expect(allLogs).not.toContain(PASSWORD);
    expect(allLogs).not.toContain('@');
  });

  it('cleans up expired sign-ups and reset codes via alarm', async () => {
    const { email } = await person();
    const late = newEmail();
    await api('/v1/password/reset/send', { email });
    await api('/v1/signup', { email: late, password: PASSWORD });
    const [reset, confirm] = [await mailTo(email, 2), await mailTo(late)];
    const store = authStoreOf(env as unknown as Env);
    const kept = () => runInDurableObject(store, (_, state) =>
      [...state.storage.kv.list()].filter(([key, value]) => /^(signUp|signUpEmail|emailCode):/.test(key) && JSON.stringify([key, value]).includes(late.split('@')[0]!)).length);
    expect(await kept()).toBeGreaterThan(0);

    vi.useFakeTimers({ now: Date.now() + 61 * 60_000, toFake: ['Date'] });
    expect((await api('/v1/password/reset/confirm', { oobCode: reset.code, newPassword: NEW })).status).toBe(400);
    vi.setSystemTime(Date.now() + 72 * 60 * 60_000);
    expect((await api('/v1/email/verify/confirm', { oobCode: confirm.code })).status).toBe(400);
    expect((await signIn(late)).status).toBe(401);
    await runDurableObjectAlarm(store);
    expect(await kept()).toBe(0);
    expect((await signIn(email)).status).toBe(200);
  });
});
