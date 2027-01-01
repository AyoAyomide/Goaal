// What must not be possible, and what must still work when an answer gets lost or two things happen at once.
import { env, runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { addressOf } from '../src/helpers/@address.ts';
import { generateSigningKeyPair, verifyJwt } from '../src/helpers/@jwt.ts';
import { authStoreOf } from '../src/models/account/index.ts';
import type { AuthStore } from '../src/models/account/authStore.ts';
import { clearOidcCaches } from '../src/models/providers/oidc.ts';
import type { Env, RouteContext } from '../src/types/_interface.ts';
import { api, confirmEmail, MockFirebaseEmulator, MockGoaalServer, MockOidcProvider, newPerson } from './helpers.ts';

let firebase: MockFirebaseEmulator;
let oidc: MockOidcProvider;
let server: MockGoaalServer;
const PASSWORD = 'Password123!';
const VIA_OIDC = { AUTH_PROVIDER: 'oidc' };
const HOUR = 60 * 60 * 1000;

beforeEach(() => {
  [firebase, oidc, server] = [new MockFirebaseEmulator(), new MockOidcProvider(), new MockGoaalServer()];
  clearOidcCaches();
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input);
    const service = { '127.0.0.1': firebase, 'oidc.test': oidc, 'server.test': server }[url.hostname];
    if (!service) throw new Error(`Nothing answers at ${url.hostname}`);
    return service.handle(url, init);
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const store = () => authStoreOf(env as unknown as Env);
const inStore = <T>(look: (instance: AuthStore, state: DurableObjectState) => T | Promise<T>) => runInDurableObject(store() as any, look as any) as Promise<T>;
const later = (time: number) => vi.useFakeTimers({ now: Date.now() + time, toFake: ['Date'] });
const newEmail = () => `p${crypto.randomUUID()}@example.com`;
const refresh = (refreshToken: string) => api('/v1/token/refresh', { refreshToken });
const me = async (token: string) => (await api('/v1/me', undefined, { token })).status;
const signIn = (email: string, password = PASSWORD) => api('/v1/signin', { email, password });

async function signUp(email = newEmail()) {
  const data = await newPerson(firebase, email, PASSWORD);
  return { email, id: data.user.id as string, token: data.accessToken as string, refreshToken: data.refreshToken as string, firebaseIdToken: data.firebaseIdToken as string };
}
// Everything in the store about people, as text. The counters for an address do not say whose they are.
const stored = () => inStore((_, { storage }) => JSON.stringify([...storage.kv.list()].filter(([key, value]) => !key.startsWith('limit:') && !String(value).startsWith('limit:') && !/^due:.*limit:/.test(key))));
// Someone signs in at the OpenID service. `start`: what the web app got when it began.
const callbackOf = (start: any, subject: string, email = 'x@oidc.test') => ({ ...oidc.authorize(start.authorizeUrl, { subject, email }), browserSecret: start.browserSecret });
async function signInWithOidc(subject: string, email?: string) {
  const start = (await api('/v1/oidc/start', {})).body.data;
  return api('/v1/oidc/callback', callbackOf(start, subject, email), { vars: VIA_OIDC });
}
async function command(token: string) {
  const { sessionId, pollSecret, userCode } = (await api('/v1/cli/start', { label: 'Laptop' })).body.data;
  const approved = await api('/v1/cli/approve', { userCode }, { token });
  const poll = () => api('/v1/cli/poll', { sessionId, pollSecret });
  return { approved, poll };
}

it('a sign-in only ends in the browser where it began, and a link only for the person who asked', async () => {
  const attacker = await signUp();
  const link = (await api('/v1/account/link', { provider: 'oidc' }, { token: attacker.token })).body.data;
  expect(new URL(link.authorizeUrl).search).not.toContain(link.browserSecret);
  const { browserSecret, ...victim } = callbackOf(link, 'victim');
  // The browser of the victim does not have the secret. With it, they are still someone else.
  expect((await api('/v1/oidc/callback', victim)).status).toBe(400);
  expect((await api('/v1/oidc/callback', { ...victim, browserSecret: 'A'.repeat(43) })).status).toBe(400);
  expect((await api('/v1/oidc/callback', { ...victim, browserSecret })).status).toBe(403);
  const other = await signUp();
  expect((await api('/v1/oidc/callback', { ...victim, browserSecret }, { token: other.token })).status).toBe(403);
  expect((await api('/v1/oidc/callback', { ...victim, browserSecret }, { token: attacker.token })).status).toBe(200);
});

it('the token of a command can not change the account or give access to it', async () => {
  const person = await signUp();
  const { body: { data } } = await (await command(person.token)).poll();
  const token = data.accessToken;
  expect(await me(token)).toBe(200);
  for (const [method, path, body] of [
    ['POST', '/v1/account/link', { provider: 'oidc' }], ['POST', '/v1/account/unlink', { providerKey: 'firebase' }], ['DELETE', '/v1/account', {}],
    ['POST', '/v1/cli/lookup', { userCode: 'AAAA-AAAA' }], ['POST', '/v1/cli/approve', { userCode: 'AAAA-AAAA' }],
    ['GET', '/v1/cli/grants', undefined], ['DELETE', `/v1/cli/grants/${data.grantId}`, undefined],
  ] as const) expect((await api(path, body, { method, token })).status, path).toBe(403);
});

it('every linked sign-in is shown and can be removed, also two of the same service', async () => {
  const person = await signUp();
  const other = { email: newEmail(), idToken: '' };
  await api('/v1/signup', { email: other.email, password: PASSWORD });
  await confirmEmail(firebase, other.email);
  other.idToken = firebase.usersByEmail.get(other.email)!.idToken;
  const linked = await api('/v1/account/link', { provider: 'firebase', firebaseIdToken: other.idToken }, { token: person.token });
  const { providers } = linked.body.data.user;
  expect(providers.map((one: any) => one.providerKey)).toEqual(['firebase', 'firebase']);
  expect((await api('/v1/account/unlink', { providerKey: 'firebase' }, { token: person.token })).status).toBe(409);

  // What began with the removed sign-in ends, except where it is removed.
  const elsewhere = (await api('/v1/signin', { email: person.email, password: PASSWORD })).body.data;
  const removed = await api('/v1/account/unlink', { identityId: providers[0].id }, { token: person.token });
  expect(removed.body.data.user).toMatchObject({ email: other.email, providers: [{ id: providers[1].id }] });
  expect([await me(person.token), await me(elsewhere.accessToken)]).toEqual([200, 401]);
  const fresh = (await api('/v1/signin', { email: person.email, password: PASSWORD })).body.data;
  expect(fresh.user.id).not.toBe(person.id);
});

it('a new password signs everyone out, also when it was changed on a page of Firebase', async () => {
  const person = await signUp();
  const cli = await command(person.token);
  await api('/v1/password/reset/send', { email: person.email });
  expect((await api('/v1/password/reset/confirm', { oobCode: [...firebase.oobResetCodes.keys()].pop()!, newPassword: 'Another123!' })).status).toBe(200);
  expect((await refresh(person.refreshToken)).status).toBe(401);
  // This one was approved before, and had not started.
  expect((await cli.poll()).status).toBe(410);

  const now = (await api('/v1/signin', { email: person.email, password: 'Another123!' })).body.data;
  later(HOUR);
  Object.assign(firebase.usersByEmail.get(person.email)!, { password: 'Third123!', passwordUpdatedAt: Date.now() });
  const latest = await api('/v1/signin', { email: person.email, password: 'Third123!' });
  expect(latest.status).toBe(200);
  expect((await refresh(now.refreshToken)).status).toBe(401);
  expect((await refresh(latest.body.data.refreshToken)).status).toBe(200);
});

it('gives no access and stores nothing before the email is confirmed', async () => {
  const email = newEmail();
  const before = await stored();
  expect((await api('/v1/signup', { email, password: PASSWORD })).body.data).toEqual({ checkEmail: true });
  const early = await signIn(email);
  expect([early.status, early.body.data.errors]).toEqual([403, 'confirm your email first']);
  expect([early.body.data.accessToken, early.body.data.refreshToken]).toEqual([undefined, undefined]);
  const { firebaseIdToken } = early.body.data;
  expect((await api('/v1/signin/google', { firebaseIdToken })).status).toBe(403);
  expect(await stored()).toBe(before);

  // The first email got lost. A wrong password does not get another one.
  firebase.oobVerifyCodes.clear();
  expect((await signIn(email, 'Wrong123!')).body.data.firebaseIdToken).toBeUndefined();
  expect((await api('/v1/email/verify/send', { firebaseIdToken })).status).toBe(200);
  expect((await confirmEmail(firebase, email)).status).toBe(200);
  expect(await stored()).toBe(before);
  expect((await signIn(email)).body.data.user).toMatchObject({ email, emailVerified: true });
});

it('sign-up does not say who has an account, and only the owner of the address hears it', async () => {
  const person = await signUp();
  const [known, unknown] = [await api('/v1/signup', { email: person.email, password: 'Attacker123!' }), await api('/v1/signup', { email: newEmail(), password: PASSWORD })];
  expect([known.status, known.body]).toEqual([unknown.status, unknown.body]);
  // The account did not change, and its owner got an email to set a new password.
  expect([(await signIn(person.email, 'Attacker123!')).status, (await signIn(person.email)).status, await me(person.token)]).toEqual([401, 200, 200]);
  expect([...firebase.oobResetCodes.values()]).toEqual([person.email]);

  // Also when no email can be sent.
  firebase.answers.set('accounts:signUp', { idToken: 'x' });
  const failed = await api('/v1/signup', { email: newEmail(), password: PASSWORD });
  expect([failed.status, failed.body]).toEqual([known.status, known.body]);
});

it('whoever signs up with the address of someone else gets no access when its owner comes', async () => {
  const email = newEmail();
  await api('/v1/signup', { email, password: 'Attacker123!' });
  await api('/v1/signup', { email, password: PASSWORD });
  const oobCode = [...firebase.oobResetCodes].find(([, address]) => address === email)![0];
  expect((await api('/v1/password/reset/confirm', { oobCode, newPassword: PASSWORD })).status).toBe(200);
  expect([(await signIn(email, 'Attacker123!')).status, (await signIn(email)).status]).toEqual([401, 200]);
});

it('a sign-in whose email is not confirmed can not be linked', async () => {
  const person = await signUp();
  const link = (body: object) => api('/v1/account/link', { ...body }, { token: person.token });
  const victim = newEmail();
  await api('/v1/signup', { email: victim, password: PASSWORD });
  const { firebaseIdToken } = (await signIn(victim)).body.data;
  const refused = await link({ provider: 'firebase', firebaseIdToken });
  expect([refused.status, refused.body.data.errors]).toEqual([403, 'confirm the email of that sign-in first']);

  oidc.emailVerified = undefined;
  const start = (await link({ provider: 'oidc' })).body.data;
  expect((await api('/v1/oidc/callback', callbackOf(start, crypto.randomUUID(), victim), { token: person.token })).status).toBe(403);
  expect(await stored()).not.toContain(victim);

  // The owner of the address gets an account of their own.
  await confirmEmail(firebase, victim);
  expect((await signIn(victim)).body.data.user.id).not.toBe(person.id);
  expect((await link({ provider: 'firebase', firebaseIdToken })).status).toBe(409);
});

it('an answer of Firebase that does not finish the sign-in signs nobody in', async () => {
  for (const [endpoint, path, body] of [
    ['accounts:signInWithPassword', '/v1/signin', { email: 'a@example.com', password: PASSWORD }],
    ['accounts:signInWithIdp', '/v1/signin/google', { idToken: 'google_x' }],
  ] as const) {
    for (const answer of [{ needConfirmation: true }, { localId: 'someone', mfaPendingCredential: 'x' }, { idToken: 'x' }]) {
      firebase.answers.set(endpoint, answer);
      expect((await api(path, body)).status).toBe(401);
    }
  }
  firebase.answers.set('accounts:lookup', { users: [{ email: 'a@example.com' }] });
  expect((await api('/v1/signin/google', { firebaseIdToken: 'x' })).status).toBe(401);
});

it('new accounts only start with AUTH_PROVIDER, and people from before can still sign in and link', async () => {
  const person = await signUp();
  expect((await api('/v1/signup', { email: newEmail(), password: PASSWORD }, { vars: VIA_OIDC })).status).toBe(403);
  expect((await api('/v1/signin/google', { idToken: `google_${crypto.randomUUID()}` }, { vars: VIA_OIDC })).status).toBe(403);
  const signedIn = await api('/v1/signin', { email: person.email, password: PASSWORD }, { vars: VIA_OIDC });
  expect(signedIn.body.data.user.id).toBe(person.id);
  const start = (await api('/v1/oidc/start', {})).body.data;
  expect((await api('/v1/oidc/callback', callbackOf(start, 'stranger'))).status).toBe(403);
});

it('an OpenID service must say that the email is confirmed', async () => {
  const subject = crypto.randomUUID();
  for (const says of ['false', false, undefined, 1]) {
    oidc.emailVerified = says;
    expect((await signInWithOidc(subject, 'one@oidc.test')).status, String(says)).toBe(403);
  }
  oidc.emailVerified = 'true';
  const { user } = (await signInWithOidc(subject, 'one@oidc.test')).body.data;
  expect(user).toMatchObject({ email: 'one@oidc.test', emailVerified: true });
  // Nor can they take another address later without confirming it.
  oidc.emailVerified = false;
  expect((await signInWithOidc(subject, 'boss@oidc.test')).status).toBe(403);
  oidc.emailVerified = true;
  expect((await signInWithOidc(subject, 'one@oidc.test')).body.data.user).toEqual(user);

  // Another linked service does not replace the email.
  const person = await signUp();
  const start = (await api('/v1/account/link', { provider: 'oidc' }, { token: person.token })).body.data;
  const linked = crypto.randomUUID();
  expect((await api('/v1/oidc/callback', callbackOf(start, linked, 'boss@oidc.test'), { token: person.token })).status).toBe(200);
  expect((await signInWithOidc(linked, 'boss@oidc.test')).body.data.user).toMatchObject({ id: person.id, email: person.email, emailVerified: true });
});

it('a person sees which command asks before they approve it', async () => {
  const person = await signUp();
  const { userCode } = (await api('/v1/cli/start', { label: 'Work laptop' })).body.data;
  const shown = await api('/v1/cli/lookup', { userCode: userCode.toLowerCase() }, { token: person.token });
  expect(shown.body.data).toMatchObject({ label: 'Work laptop' });
  expect(shown.body.data.expiresAt).toBeGreaterThan(shown.body.data.startedAt);
  expect((await api('/v1/cli/lookup', { userCode })).status).toBe(401);
  expect((await api('/v1/cli/lookup', { userCode: 'AAAA-AAAA' }, { token: person.token })).status).toBe(404);
});

it('two refreshes at once get the same token, and an old one ends the session', async () => {
  const { refreshToken } = await signUp();
  const [one, two] = await Promise.all([refresh(refreshToken), refresh(refreshToken)]);
  expect([one.status, two.status]).toEqual([200, 200]);
  expect(two.body.data.refreshToken).toBe(one.body.data.refreshToken);
  const next = (await refresh(one.body.data.refreshToken)).body.data.refreshToken;
  // Two behind.
  expect((await refresh(refreshToken)).status).toBe(401);
  expect((await refresh(next)).status).toBe(401);

  const late = await signUp();
  const after = (await refresh(late.refreshToken)).body.data.refreshToken;
  later(2 * 60 * 1000);
  expect((await refresh(late.refreshToken)).status).toBe(401);
  expect((await refresh(after)).status).toBe(401);
});

it('a made-up refresh token does nothing to the session it names', async () => {
  const { refreshToken } = await signUp();
  const [session] = refreshToken.split('.');
  for (const wrong of [`${session}.1.${'A'.repeat(43)}`, `${session}.0.${refreshToken.split('.')[2]}`, 'grt_x', '']) expect((await refresh(wrong || 'x')).status).toBe(401);
  expect((await refresh(refreshToken)).status).toBe(200);
});

it('a command that is removed while it refreshes stays removed', async () => {
  const person = await signUp();
  const { grantId, refreshToken } = (await (await command(person.token)).poll()).body.data;
  await inStore(async instance => {
    const inner = instance as any;
    const sign = inner.accessTokenOf.bind(inner);
    // The person removes it just while the new tokens are being made.
    inner.accessTokenOf = async (...parts: unknown[]) => { await instance.revokeCliGrant(person.id, grantId); return sign(...parts); };
    try { expect((await instance.refreshSession(refreshToken)).status).toBe(401); } finally { delete inner.accessTokenOf; }
    expect((await instance.listCliGrants(person.id)).data!.grants).toEqual([]);
  });
  expect((await refresh(refreshToken)).status).toBe(401);
});

it('commands whose access ran out do not count toward the limit', async () => {
  const person = await signUp();
  const values = await inStore(instance => (instance as any).env);
  await inStore(instance => { (instance as any).env = { ...values, MAX_CLI_GRANTS: '1' }; });
  try {
    expect((await (await command(person.token)).poll()).status).toBe(200);
    expect((await command(person.token)).approved.status).toBe(409);
    later(8 * 24 * HOUR);
    const { accessToken } = (await api('/v1/signin', { email: person.email, password: PASSWORD })).body.data;
    expect((await api('/v1/cli/grants', undefined, { token: accessToken })).body.data.grants).toEqual([]);
    const next = await command(accessToken);
    expect([next.approved.status, (await next.poll()).status]).toEqual([200, 200]);
  } finally { await inStore(instance => { (instance as any).env = values; }); }
});

it('what ran out is removed, and what was used since stays', async () => {
  // Other tests move the clock, so their records can end later than these.
  const others = new Set(await inStore((_, { storage }) => [...storage.kv.list()].map(([key]) => key)));
  const [old, active] = [await signUp(), await signUp()];
  await api('/v1/cli/start', {});
  await api('/v1/oidc/start', {});
  const keys = () => inStore((_, { storage }) => [...storage.kv.list()].map(([key]) => key)).then(all => all.filter(key => !others.has(key)));
  expect((await keys()).filter(key => /^(oidcState|cliSession|cliCode):/.test(key))).toHaveLength(3);
  const isLeft = async (id: string) => (await keys()).some(key => key.startsWith(`userSession:${id}:`));
  later(5 * 24 * HOUR);
  const { refreshToken } = (await refresh(active.refreshToken)).body.data;
  expect(await runDurableObjectAlarm(store() as any)).toBe(true);
  expect((await keys()).filter(key => /^(oidcState|cliSession|cliCode):/.test(key))).toEqual([]);
  expect([await isLeft(old.id), await isLeft(active.id)]).toEqual([true, true]);
  later(3 * 24 * HOUR);
  await runDurableObjectAlarm(store() as any);
  expect([await isLeft(old.id), await isLeft(active.id)]).toEqual([false, true]);
  expect((await refresh(refreshToken)).status).toBe(200);
});

it('an account is only deleted together with its Firebase account and its goals', async () => {
  const person = await signUp();
  const remove = (body: object, vars?: Partial<Env>) => api('/v1/account', { ...body }, { method: 'DELETE', token: person.token, vars });
  expect((await remove({ firebaseIdToken: person.firebaseIdToken }, { SERVER_URL: '' })).status).toBe(503);
  // Without a new sign-in, with one of someone else, and with one that Firebase finds too old.
  const other = await signUp();
  expect((await remove({})).status).toBe(401);
  expect((await remove({ firebaseIdToken: other.firebaseIdToken })).status).toBe(401);
  expect([await me(person.token), firebase.usersByEmail.has(person.email), firebase.usersByEmail.has(other.email)]).toEqual([200, true, true]);

  // The Goaal server does not answer. It is asked again until it does.
  server.isDown = true;
  const deleted = await remove({ firebaseIdToken: person.firebaseIdToken });
  expect(deleted.body.data).toEqual({ deleted: true, goalsDeleted: false });
  expect([await me(person.token), (await refresh(person.refreshToken)).status, firebase.usersByEmail.has(person.email)]).toEqual([401, 401, false]);
  server.isDown = false;
  await runDurableObjectAlarm(store() as any);
  expect(server.deleted).toEqual([person.id]);
  const left = await inStore((_, { storage }) => JSON.stringify([...storage.kv.list()]));
  expect([left.includes(person.id), left.includes(person.email)]).toEqual([false, false]);
});

it('an account of an OpenID service is only deleted soon after a sign-in', async () => {
  const subject = crypto.randomUUID();
  const { accessToken: first, refreshToken, user } = (await signInWithOidc(subject)).body.data;
  later(11 * 60 * 1000);
  const { accessToken } = (await refresh(refreshToken)).body.data;
  const remove = (token: string) => api('/v1/account', {}, { method: 'DELETE', token });
  const refused = await remove(accessToken);
  expect([first !== accessToken, refused.status, refused.body.data.signInAgain, await me(accessToken)]).toEqual([true, 403, true, 200]);
  expect((await remove((await signInWithOidc(subject)).body.data.accessToken)).status).toBe(200);
  expect(server.deleted).toContain(user.id);
});

it('a sign-in that the OpenID service did by itself does not count as a new one', async () => {
  const subject = crypto.randomUUID();
  const mayDelete = async (token: string) => (await api('/v1/account', {}, { method: 'DELETE', token })).status;
  const again = async () => {
    const start = (await api('/v1/oidc/start', { again: true })).body.data;
    return api('/v1/oidc/callback', callbackOf(start, subject), { vars: VIA_OIDC });
  };
  for (const authTime of [Math.floor(Date.now() / 1000) - 3600, null]) {
    oidc.authTime = authTime;
    const signedIn = await signInWithOidc(subject);
    expect([signedIn.status, await me(signedIn.body.data.accessToken), await mayDelete(signedIn.body.data.accessToken)]).toEqual([200, 200, 403]);
    // Someone took the check out of the address, or the service does not do it.
    expect((await again()).status).toBe(403);
  }
  oidc.authTime = undefined;
  expect(await mayDelete((await again()).body.data.accessToken)).toBe(200);
});

it('an account is deleted to the end when the answer of Firebase gets lost', async () => {
  const person = await signUp();
  firebase.losesAnswerOf = 'accounts:delete';
  const deleted = await api('/v1/account', { firebaseIdToken: person.firebaseIdToken }, { method: 'DELETE', token: person.token });
  expect([deleted.status, deleted.body.data]).toEqual([200, { deleted: true, goalsDeleted: true }]);
  expect([server.deleted, firebase.usersByEmail.has(person.email), await me(person.token)]).toEqual([[person.id], false, 401]);
  await runDurableObjectAlarm(store() as any);
  const left = await stored();
  expect([left.includes(person.id), left.includes(person.firebaseIdToken)]).toEqual([false, false]);
  // The same address starts again with nothing.
  expect((await signUp(person.email)).id).not.toBe(person.id);
});

it('a deletion that Firebase did not get, or that was cut off, goes on by itself', async () => {
  const [person, other] = [await signUp(), await signUp()];
  const isGone = async ({ email, token }: typeof person) => [firebase.usersByEmail.has(email), await me(token)];
  const handle = firebase.handle.bind(firebase);
  firebase.handle = async (url, init) => { if (url.pathname.endsWith('accounts:delete')) throw new Error('no connection'); return handle(url, init); };
  expect((await api('/v1/account', { firebaseIdToken: person.firebaseIdToken }, { method: 'DELETE', token: person.token })).status).toBe(200);
  expect(await isGone(person)).toEqual([true, 401]);
  firebase.handle = handle;
  await runDurableObjectAlarm(store() as any);
  expect(await isGone(person)).toEqual([false, 401]);

  await store().beginDeletion(other.id, [other.firebaseIdToken]);
  await runDurableObjectAlarm(store() as any);
  expect(await isGone(other)).toEqual([true, 200]);
  later(3 * 60 * 1000);
  await runDurableObjectAlarm(store() as any);
  expect(await isGone(other)).toEqual([false, 401]);
  expect([server.deleted, (await stored()).includes('firebaseDeletion')]).toEqual([[person.id, other.id], false]);
});

it('an account stays when Firebase says no', async () => {
  const person = await signUp();
  const handle = firebase.handle.bind(firebase);
  firebase.handle = async (url, init) => url.pathname.endsWith('accounts:delete') ? new Response(JSON.stringify({ error: { message: 'CREDENTIAL_TOO_OLD_LOGIN_AGAIN' } }), { status: 400 }) : handle(url, init);
  expect((await api('/v1/account', { firebaseIdToken: person.firebaseIdToken }, { method: 'DELETE', token: person.token })).status).toBe(401);
  later(5 * 60 * 1000);
  await runDurableObjectAlarm(store() as any);
  expect([await me(person.token), server.deleted, (await stored()).includes('firebaseDeletion')]).toEqual([200, [], false]);
});

it('works with a service that wants the client secret in the form, and with one that wants it in the header', async () => {
  for (const methods of [undefined, ['client_secret_basic'], ['client_secret_basic', 'client_secret_post']]) {
    clearOidcCaches();
    oidc.methods = methods;
    expect((await signInWithOidc(crypto.randomUUID())).status, String(methods)).toBe(200);
  }
});

it('a new signing key has a new name, and the old one stays public until its tokens end', async () => {
  const { accessToken } = (await signInWithOidc(crypto.randomUUID())).body.data;
  const values = await inStore(instance => (instance as any).env);
  const use = (key?: string) => inStore(instance => { Object.assign(instance as any, { cachedKey: undefined, env: { ...values, AUTH_SIGNING_JWK: key } }); return instance.publicJwks(); });
  try {
    const names = new Set<string>();
    for (let round = 0; round < 2; round++) {
      // The same kid each time, as someone would write it by hand.
      const keys = await use(JSON.stringify({ ...(await generateSigningKeyPair()).privateJwk, kid: 'mine' }));
      names.add(keys[0]!.kid!);
      await verifyJwt(accessToken, keys, { issuer: 'https://auth.test' });
      expect(await me(accessToken)).toBe(200);
    }
    expect([names.size, names.has('mine')]).toEqual([2, false]);
    later(HOUR);
    expect(await inStore(instance => instance.publicJwks())).toHaveLength(1);
  } finally { await use(); }
});

it('asking for the public keys many times does not reach the store', async () => {
  await api('/.well-known/jwks.json');
  const asked = await inStore(instance => vi.spyOn(instance, 'publicJwks'));
  for (let count = 0; count < 20; count++) expect((await api('/.well-known/jwks.json')).status).toBe(200);
  expect(asked).not.toHaveBeenCalled();
});

it('starting many sign-ins is limited, for a whole IPv6 network', async () => {
  const from = (ip: string) => addressOf({ request: new Request('https://auth.test', { headers: { 'cf-connecting-ip': ip } }) } as RouteContext);
  expect(new Set(['2001:db8:0:7::1', '2001:0db8:0000:0007:abcd::', '2001:db8::7:1:2:3:4'].map(from))).toEqual(new Set(['2001:db8:0:7::/64']));
  expect([from('2001:db8:0:8::1'), from('192.0.2.1'), from('::1')]).toEqual(['2001:db8:0:8::/64', '192.0.2.1', '0:0:0:0::/64']);
  const answers = [];
  for (let count = 0; count < 21; count++) answers.push((await api('/v1/cli/start', {}, { ip: `2001:db8:1:1::${count + 1}` })).status);
  expect([answers.filter(status => status === 200).length, answers.at(-1)]).toEqual([20, 429]);
});

it('a password reset does not say who has an account', async () => {
  const { email } = await signUp();
  const [known, unknown] = [await api('/v1/password/reset/send', { email }), await api('/v1/password/reset/send', { email: newEmail() })];
  expect([unknown.status, unknown.body]).toEqual([known.status, known.body]);
});
