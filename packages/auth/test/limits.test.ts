// Rate limits, lockouts, session sliding expiry, and recent sign-in requirements.
import { env, runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { sha256, toBase64Url } from '../src/helpers/@crypto.ts';
import { generateSigningKeyPair, type StoredSigningKey } from '../src/helpers/@jwt.ts';
import { authStoreOf } from '../src/models/account/index.ts';
import type { AuthStore } from '../src/models/account/authStore.ts';
import { clearGoogleKeysCache } from '../src/models/providers/google.ts';
import type { Env } from '../src/types/_interface.ts';
import { api, GOOGLE_TOKEN_URL, googleAnswers, googleSignIn, googleToken, parseMail, refresh, type SentMail } from './helpers.ts';

const mail = vi.hoisted(() => ({ sent: [] as SentMail[] }));
vi.mock('../src/models/mail/smtp.ts', () => ({
  SmtpError: class extends Error {},
  deliver: async (_: unknown, { to, message }: { to: string; message: string }) => {
    mail.sent.push(parseMail(to, message));
  },
}));

const PASSWORD = 'Password123!';
const MINUTE = 60 * 1000;
const DAY = 24 * 60 * MINUTE;
let googleKey: StoredSigningKey;

beforeEach(async () => {
  mail.sent = [];
  googleKey = await generateSigningKeyPair();
  clearGoogleKeysCache();
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.href === GOOGLE_TOKEN_URL) return googleAnswers(init);
    if (url.href === 'https://www.googleapis.com/oauth2/v3/certs') return Response.json({ keys: [googleKey.publicJwk] });
    throw new Error(`unexpected fetch to ${url.hostname}`);
  });
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const store = () => authStoreOf(env as unknown as Env);
const keys = () => runInDurableObject(store() as any, (_: AuthStore, { storage }: DurableObjectState) => [...storage.kv.list()].map(([key]) => key)) as Promise<string[]>;
const later = (time: number) => vi.useFakeTimers({ now: Date.now() + time, toFake: ['Date'] });
const newEmail = (domain = 'example.com') => `l${crypto.randomUUID()}@${domain}`;
const signIn = (email: string, password = PASSWORD) => api('/v1/signin', { email, password });
const mailTo = (email: string, count = 1): Promise<SentMail> => vi.waitFor(() => {
  const all = mail.sent.filter(({ to }) => to === email.toLowerCase());
  expect(all).toHaveLength(count);
  return all.at(-1)!;
});
async function person(email = newEmail()) {
  await api('/v1/signup', { email, password: PASSWORD });
  await api('/v1/email/verify/confirm', { oobCode: (await mailTo(email)).code });
  const { body: { data }, refreshToken } = await signIn(email);
  mail.sent = [];
  return { email, id: data.user.id as string, token: data.accessToken as string, refreshToken };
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

it('locks out an email for 15 minutes after 10 wrong passwords, whether it has an account or not', async () => {
  const known = await person();
  for (const email of [known.email, newEmail()]) {
    expect(await wrong(email, 10)).toEqual(Array(10).fill(401));
    for (const again of [email, ` ${email.toUpperCase()} `]) {
      const refused = await signIn(again);
      expect([refused.status, refused.body.data.errors]).toEqual([429, 'too many wrong passwords; try again later']);
      expect(refused.body.data.retryAfterSeconds).toBeGreaterThan(14 * 60);
      expect(refused.body.data.retryAfterSeconds).toBeLessThanOrEqual(15 * 60);
    }
  }
  expect((await api('/v1/me', undefined, { token: known.token })).status).toBe(200);
  expect((await signIn((await person()).email)).status).toBe(200);
  later(14 * MINUTE);
  expect((await signIn(known.email)).status).toBe(429);
  later(2 * MINUTE);
  expect((await signIn(known.email)).status).toBe(200);
});

it('resets the failure count on success and stops concurrent guesses', async () => {
  const { email } = await person();
  await wrong(email, 9);
  expect((await signIn(email)).status).toBe(200);
  expect(await wrong(email, 9)).toEqual(Array(9).fill(401));
  expect((await signIn(email)).status).toBe(200);
  const answers = await Promise.all(Array.from({ length: 20 }, () => signIn(email, 'Wrong123!')));
  expect(answers.filter(({ status }) => status === 401)).toHaveLength(10);
});

it('allows Google sign-in and password reset while password attempts are locked', async () => {
  const { email } = await person(newEmail('gmail.com'));
  await wrong(email, 10);
  expect((await googleSignIn(await googleToken({ email }, googleKey), 'secret')).status).toBe(200);
  await api('/v1/password/reset/send', { email });
  const reset = await mailTo(email);
  expect((await api('/v1/password/reset/confirm', { oobCode: reset.code, newPassword: 'Another123!' })).status).toBe(200);
  expect((await signIn(email, 'Another123!')).status).toBe(200);
});

it('caps reset emails at 3 per hour without revealing the limit', async () => {
  const { email } = await person();
  const ask = async () => { const { status, body } = await api('/v1/password/reset/send', { email }); return [status, body]; };
  const first = await ask();
  expect((await api('/v1/signup', { email, password: 'Attacker123!' })).body.data).toMatchObject({ checkEmail: true, emailToken: expect.any(String) });
  for (let count = 0; count < 5; count++) expect(await ask()).toEqual(first);
  expect((await api('/v1/signup', { email, password: 'Attacker123!' })).body.data).toMatchObject({ checkEmail: true, emailToken: expect.any(String) });
  await mailTo(email, 3);
  expect(mail.sent.filter(one => one.to === email)).toHaveLength(3);
  later(61 * MINUTE);
  await ask();
  await mailTo(email, 4);
});

it('caps confirm emails at 3 per hour and prevents overwriting pending sign-up after limit', async () => {
  const email = newEmail();
  const signedUp = await api('/v1/signup', { email, password: PASSWORD });
  await mailTo(email, 1);
  const { emailToken } = signedUp.body.data;
  const send = async () => (await api('/v1/email/verify/send', { emailToken })).status;
  expect([await send(), await send(), await send(), await send()]).toEqual([200, 200, 429, 429]);
  expect(mail.sent.filter(one => one.to === email)).toHaveLength(3);

  // An attacker calling /v1/signup after the cap cannot overwrite the pending sign-up password,
  // and /v1/signin returns uniform 401 for unconfirmed sign-ups.
  const limited = await api('/v1/signup', { email, password: 'Attacker123!' });
  expect(limited.body.data).toMatchObject({ checkEmail: true, emailToken: expect.any(String) });
  expect((await api('/v1/email/verify/send', { emailToken: limited.body.data.emailToken })).status).toBe(429);
  expect((await signIn(email, 'Attacker123!')).status).toBe(401);
  expect((await signIn(email, PASSWORD)).status).toBe(401);

  // Confirming the original link activates the original password, not the attacker's.
  await api('/v1/email/verify/confirm', { oobCode: mail.sent[0]!.code });
  expect((await signIn(email, 'Attacker123!')).status).toBe(401);
  expect((await signIn(email, PASSWORD)).status).toBe(200);
});

it('never stores raw emails in rate-limit keys and cleans them up on alarm', async () => {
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

it('keeps web and CLI sessions alive with sliding 7-day refresh', async () => {
  const { token, refreshToken } = await person();
  const command = await startCommand();
  await command.approve(token);
  let tokens = [refreshToken, (await command.poll()).body.data.refreshToken as string];
  for (let week = 0; week < 6; week++) {
    later(6 * DAY);
    const answers = await Promise.all(tokens.map(refresh));
    expect(answers.map(({ status }) => status)).toEqual([200, 200]);
    tokens = answers.map(answer => answer.refreshToken);
  }
  later(7 * DAY + MINUTE);
  expect((await Promise.all(tokens.map(refresh))).map(({ status }) => status)).toEqual([401, 401]);
});

it('requires a recent sign-in (10 min) to approve a computer or delete the account', async () => {
  const account = await person();
  later(9 * MINUTE);
  expect((await (await startCommand()).approve(account.token)).status).toBe(200);
  later(2 * MINUTE);
  const { accessToken } = (await refresh(account.refreshToken)).body.data;
  const command = await startCommand();
  for (const refused of [await command.approve(accessToken), await api('/v1/account', undefined, { method: 'DELETE', token: accessToken })]) {
    expect([refused.status, refused.body.data]).toMatchObject([403, { errors: 'sign in again first', signInAgain: true }]);
  }
  expect((await command.poll()).body.data.status).toBe('pending');
  expect((await api('/v1/cli/grants', undefined, { token: accessToken })).status).toBe(200);

  const again = (await signIn(account.email)).body.data;
  expect(again.user.id).toBe(account.id);
  expect((await command.approve(again.accessToken)).status).toBe(200);
  expect((await command.poll()).body.data.status).toBe('approved');
});

it('rate-limits /v1/signin per IP using START_LIMITER', async () => {
  const ip = '198.51.100.250';
  const statuses: number[] = [];
  for (let i = 0; i < 21; i++) {
    statuses.push((await api('/v1/signin', { email: newEmail(), password: PASSWORD }, { ip })).status);
  }
  expect(statuses.slice(0, 20)).toEqual(Array(20).fill(401));
  expect(statuses[20]).toBe(429);
});

it('enforces a 90-day absolute session lifetime and caps active web sessions at 32', async () => {
  const { refreshToken } = await person();
  let current = refreshToken;
  // Slide every 6 days up to 84 days (still allowed), then cross 90 days (rejected).
  for (let step = 0; step < 14; step++) {
    later(6 * DAY);
    const next = await refresh(current);
    expect(next.status).toBe(200);
    current = next.refreshToken;
  }
  later(6 * DAY);
  expect((await refresh(current)).status).toBe(401);

  // Creating 33 active web sessions evicts the oldest by lastUsedAt (use Google sign-in to avoid 33 scrypt runs).
  const sub = crypto.randomUUID();
  const gmail = newEmail('gmail.com');
  const googleIn = async () => googleSignIn(await googleToken({ sub, email: gmail }, googleKey), 'secret');
  const first = (await googleIn()).refreshToken;
  later(100);
  const second = (await googleIn()).refreshToken;
  // Touch `first` so `second` becomes the oldest by lastUsedAt.
  later(1000);
  const firstRefreshed = (await refresh(first)).refreshToken;
  for (let i = 0; i < 31; i++) {
    later(100);
    expect((await googleIn()).status).toBe(200);
  }
  // Total active created: 33 -> `second` (oldest lastUsedAt) was evicted, `firstRefreshed` survives.
  expect((await refresh(second)).status).toBe(401);
  expect((await refresh(firstRefreshed)).status).toBe(200);
});
