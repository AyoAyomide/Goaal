// How often and how long: wrong passwords, emails, sessions, and what needs a new sign-in.
import { env, runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { sha256, toBase64Url } from '../src/helpers/@crypto.ts';
import { authStoreOf } from '../src/models/account/index.ts';
import type { AuthStore } from '../src/models/account/authStore.ts';
import { clearOidcCaches } from '../src/models/providers/oidc.ts';
import type { Env } from '../src/types/_interface.ts';
import { api, MockFirebaseEmulator, MockOidcProvider, newPerson } from './helpers.ts';

let firebase: MockFirebaseEmulator;
let oidc: MockOidcProvider;
// The emails that Firebase was asked to send.
let emails: string[];
const PASSWORD = 'Password123!';
const MINUTE = 60 * 1000;
const DAY = 24 * 60 * MINUTE;

beforeEach(() => {
  [firebase, oidc, emails] = [new MockFirebaseEmulator(), new MockOidcProvider(), []];
  clearOidcCaches();
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.pathname.endsWith('accounts:sendOobCode')) emails.push(JSON.parse(String(init?.body)).requestType);
    return url.hostname === 'oidc.test' ? oidc.handle(url, init) : firebase.handle(url, init);
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const store = () => authStoreOf(env as unknown as Env);
const keys = () => runInDurableObject(store() as any, (_: AuthStore, { storage }: DurableObjectState) => [...storage.kv.list()].map(([key]) => key)) as Promise<string[]>;
const later = (time: number) => vi.useFakeTimers({ now: Date.now() + time, toFake: ['Date'] });
const newEmail = () => `l${crypto.randomUUID()}@example.com`;
const signIn = (email: string, password = PASSWORD) => api('/v1/signin', { email, password });
const refresh = (refreshToken: string) => api('/v1/token/refresh', { refreshToken });
async function person(email = newEmail()) {
  const data = await newPerson(firebase, email, PASSWORD);
  emails = [];
  return { email, id: data.user.id as string, token: data.accessToken as string, refreshToken: data.refreshToken as string };
}
async function startCommand() {
  const { sessionId, pollSecret, userCode } = (await api('/v1/cli/start', { label: 'Laptop' })).body.data;
  return { approve: (token: string) => api('/v1/cli/approve', { userCode }, { token }), poll: () => api('/v1/cli/poll', { sessionId, pollSecret }) };
}
async function wrong(email: string, times: number) {
  const answers = [];
  for (let count = 0; count < times; count++) answers.push((await signIn(email, 'Wrong123!')).status);
  return answers;
}

it('after 10 wrong passwords an address waits 15 minutes, whether it has an account or not', async () => {
  const known = await person();
  for (const email of [known.email, newEmail()]) {
    expect(await wrong(email, 10)).toEqual(Array(10).fill(401));
    // Also with the right password, and with other letters.
    for (const again of [email, ` ${email.toUpperCase()} `]) {
      const refused = await signIn(again);
      expect([refused.status, refused.body.data.errors]).toEqual([429, 'too many wrong passwords; try again later']);
      expect(refused.body.data.retryAfterSeconds).toBeGreaterThan(14 * 60);
      expect(refused.body.data.retryAfterSeconds).toBeLessThanOrEqual(15 * 60);
    }
  }
  // Someone else, and who is signed in already, notice nothing.
  expect((await api('/v1/me', undefined, { token: known.token })).status).toBe(200);
  expect((await signIn((await person()).email)).status).toBe(200);
  // More tries do not make it longer.
  later(14 * MINUTE);
  expect((await signIn(known.email)).status).toBe(429);
  later(2 * MINUTE);
  expect((await signIn(known.email)).status).toBe(200);
});

it('the right password starts the count again, and many tries at once do not get around it', async () => {
  const { email } = await person();
  await wrong(email, 9);
  expect((await signIn(email)).status).toBe(200);
  expect(await wrong(email, 9)).toEqual(Array(9).fill(401));
  expect((await signIn(email)).status).toBe(200);
  const answers = await Promise.all(Array.from({ length: 25 }, () => signIn(email, 'Wrong123!')));
  expect(answers.filter(({ status }) => status === 401)).toHaveLength(10);
});

it('when Firebase can not answer, that try does not count', async () => {
  const { email } = await person();
  const real = firebase.handle.bind(firebase);
  firebase.handle = async () => new Response(JSON.stringify({ error: { code: 400, message: 'TOO_MANY_ATTEMPTS_TRY_LATER' } }), { status: 400 });
  for (let count = 0; count < 12; count++) expect((await signIn(email)).body.data.errors).toBe('too many attempts; try again later');
  firebase.handle = real;
  expect((await signIn(email)).status).toBe(200);
});

it('Google and a new password still work while an address waits', async () => {
  const { email } = await person();
  await wrong(email, 10);
  expect((await api('/v1/signin/google', { firebaseIdToken: firebase.usersByEmail.get(email)!.idToken })).status).toBe(200);
  await api('/v1/password/reset/send', { email });
  const oobCode = [...firebase.oobResetCodes].find(([, address]) => address === email)![0];
  expect((await api('/v1/password/reset/confirm', { oobCode, newPassword: 'Another123!' })).status).toBe(200);
  expect((await signIn(email, 'Another123!')).status).toBe(200);
});

it('an address gets at most 3 emails to reset the password in an hour, and nobody hears about the limit', async () => {
  const { email } = await person();
  const ask = async () => { const { status, body } = await api('/v1/password/reset/send', { email }); return [status, body]; };
  const first = await ask();
  // Signing up with the address sends the same email.
  expect((await api('/v1/signup', { email, password: 'Attacker123!' })).body.data).toEqual({ checkEmail: true });
  for (let count = 0; count < 5; count++) expect(await ask()).toEqual(first);
  expect((await api('/v1/signup', { email, password: 'Attacker123!' })).body.data).toEqual({ checkEmail: true });
  expect(emails).toEqual(Array(3).fill('PASSWORD_RESET'));
  later(61 * MINUTE);
  await ask();
  expect(emails).toHaveLength(4);
});

it('a refusal of Firebase does not show who has an account', async () => {
  const { email } = await person();
  const real = firebase.handle.bind(firebase);
  firebase.handle = async (url, init) => String(init?.body).includes(email) ? new Response(JSON.stringify({ error: { code: 400, message: 'RESET_PASSWORD_EXCEED_LIMIT' } }), { status: 400 }) : real(url, init);
  const [known, unknown] = [await api('/v1/password/reset/send', { email }), await api('/v1/password/reset/send', { email: newEmail() })];
  expect([known.status, known.body]).toEqual([unknown.status, unknown.body]);
});

it('an address gets at most 3 emails to confirm it in an hour', async () => {
  const email = newEmail();
  await api('/v1/signup', { email, password: PASSWORD });
  const { firebaseIdToken } = (await signIn(email)).body.data;
  const send = async () => (await api('/v1/email/verify/send', { firebaseIdToken })).status;
  expect([await send(), await send(), await send(), await send()]).toEqual([200, 200, 429, 429]);
  expect(emails).toEqual(Array(3).fill('VERIFY_EMAIL'));
});

it('the counters do not show an address, and go away', async () => {
  const email = newEmail();
  await wrong(email, 1);
  await api('/v1/password/reset/send', { email });
  const mine = (await keys()).filter(key => key.startsWith('limit:'));
  expect(mine.length).toBeGreaterThanOrEqual(2);
  expect(mine.join()).not.toContain(email);
  expect(mine.join()).not.toContain(toBase64Url(await sha256(email)));
  later(3 * 60 * MINUTE);
  await runDurableObjectAlarm(store() as any);
  expect((await keys()).filter(key => mine.includes(key))).toEqual([]);
});

it('someone stays signed in while they use Goaal once in 7 days, also a command', async () => {
  const { token, refreshToken } = await person();
  const command = await startCommand();
  await command.approve(token);
  let tokens = [refreshToken, (await command.poll()).body.data.refreshToken as string];
  for (let week = 0; week < 6; week++) {
    later(6 * DAY);
    const answers = await Promise.all(tokens.map(refresh));
    expect(answers.map(({ status }) => status)).toEqual([200, 200]);
    tokens = answers.map(({ body }) => body.data.refreshToken);
  }
  later(7 * DAY + MINUTE);
  expect((await Promise.all(tokens.map(refresh))).map(({ status }) => status)).toEqual([401, 401]);
});

it('a command that was approved with a sign-in does not start after that sign-in was removed', async () => {
  const account = await person();
  const link = async () => {
    const start = (await api('/v1/account/link', { provider: 'oidc' }, { token: account.token })).body.data;
    return api('/v1/oidc/callback', { ...oidc.authorize(start.authorizeUrl, { subject: account.id, email: 'x@oidc.test' }), browserSecret: start.browserSecret }, { token: account.token });
  };
  const withOidc = async () => {
    const start = (await api('/v1/oidc/start', {})).body.data;
    return (await api('/v1/oidc/callback', { ...oidc.authorize(start.authorizeUrl, { subject: account.id, email: 'x@oidc.test' }), browserSecret: start.browserSecret })).body.data.accessToken as string;
  };
  await link();
  const browser = await withOidc();
  const [ended, kept] = [await startCommand(), await startCommand()];
  expect([(await ended.approve(browser)).status, (await kept.approve(account.token)).status]).toEqual([200, 200]);
  const [identityId] = (await api('/v1/me', undefined, { token: browser })).body.data.user.providers.filter((one: any) => one.kind === 'oidc').map((one: any) => one.id);
  expect((await api('/v1/account/unlink', { identityId }, { token: browser })).status).toBe(200);
  // Linking the same one again does not bring it back.
  later(1000);
  expect((await link()).status).toBe(200);
  expect([(await ended.poll()).status, (await kept.poll()).status]).toEqual([410, 200]);
});

it('a browser whose own sign-in was removed must sign in again to connect a computer', async () => {
  const account = await person();
  const start = (await api('/v1/account/link', { provider: 'oidc' }, { token: account.token })).body.data;
  await api('/v1/oidc/callback', { ...oidc.authorize(start.authorizeUrl, { subject: account.id, email: 'x@oidc.test' }), browserSecret: start.browserSecret }, { token: account.token });
  expect((await api('/v1/account/unlink', { providerKey: 'firebase' }, { token: account.token })).status).toBe(200);
  const refused = await (await startCommand()).approve(account.token);
  expect([refused.status, refused.body.data.signInAgain]).toEqual([403, true]);
});

it('connecting a computer or linking a sign-in needs a sign-in of the last 10 minutes', async () => {
  const account = await person();
  const linkOidc = (token: string) => api('/v1/account/link', { provider: 'oidc' }, { token });
  later(9 * MINUTE);
  expect((await linkOidc(account.token)).status).toBe(200);
  later(2 * MINUTE);
  // New tokens of the same session do not count as a new sign-in.
  const { accessToken } = (await refresh(account.refreshToken)).body.data;
  const command = await startCommand();
  for (const refused of [await command.approve(accessToken), await linkOidc(accessToken)]) {
    expect([refused.status, refused.body.data]).toMatchObject([403, { errors: 'sign in again first', signInAgain: true }]);
  }
  expect((await command.poll()).body.data.status).toBe('pending');
  // Looking at what is connected needs no new sign-in.
  expect((await api('/v1/cli/grants', undefined, { token: accessToken })).status).toBe(200);

  const again = (await signIn(account.email)).body.data;
  expect(again.user.id).toBe(account.id);
  expect((await command.approve(again.accessToken)).status).toBe(200);
  expect((await command.poll()).body.data.status).toBe('approved');
});

it('the OpenID service is asked to check the person only when the page wants that', async () => {
  const prompt = async (body: object) => new URL((await api('/v1/oidc/start', { ...body })).body.data.authorizeUrl).searchParams.get('prompt');
  expect([await prompt({}), await prompt({ again: 'yes' }), await prompt({ again: true })]).toEqual([null, null, 'login']);
  const maxAge = async (body: object) => new URL((await api('/v1/oidc/start', { ...body })).body.data.authorizeUrl).searchParams.get('max_age');
  expect([await maxAge({}), await maxAge({ again: true })]).toEqual([String(7 * 24 * 60 * 60), '0']);
});

it('a token of Google only works in the browser that asked for it', async () => {
  const nonce = 'a-secret-of-this-browser';
  const hash = [...new Uint8Array(await sha256(nonce))].map(byte => byte.toString(16).padStart(2, '0')).join('');
  const token = (claims: object) => `google_${crypto.randomUUID()}.${toBase64Url(new TextEncoder().encode(JSON.stringify(claims)))}.x`;
  const google = async (idToken: string, given?: string) => (await api('/v1/signin/google', { idToken, nonce: given })).status;
  expect(await google(token({ nonce: hash }), nonce)).toBe(200);
  expect([await google(token({ nonce: hash }), 'other'), await google(token({ nonce: hash })), await google(token({}), nonce)]).toEqual([401, 401, 401]);
});

it('says how to sign in with Google, when that is set up', async () => {
  const google = async (vars?: Partial<Env>) => (await api('/v1/status', undefined, { vars })).body.data.google;
  expect(await google()).toEqual({ clientId: 'goaal.apps.googleusercontent.com' });
  expect(await google({ GOOGLE_CLIENT_ID: ' ' })).toBeNull();
});
