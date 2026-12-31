// What each route refuses before it does anything, with the exact answer. The web app and the goaal command read these.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { api, MockFirebaseEmulator, newPerson, type CallOptions } from './helpers.ts';

const PASSWORD = 'Password123!';
const APP = 'https://app.test/auth/callback';
const NO_OIDC = { OIDC_ISSUER: '' };
const EMAIL = 'valid email is required';
const LENGTH = 'must be between 8 and 128 characters';
const CODE = 'valid userCode is required';
const REDIRECT = 'redirectUri is not allowed';
const BROWSER = 'browserSecret from the start of this sign-in is required';

let firebase: MockFirebaseEmulator;
let calls: string[];

beforeEach(() => {
  [firebase, calls] = [new MockFirebaseEmulator(), []];
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input);
    calls.push(url.pathname);
    return firebase.handle(url, init);
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

type Refusal = [path: string, body: Record<string, unknown> | undefined, status: number, errors: string, options?: CallOptions];

async function expectRefused(refusals: Refusal[], token?: string) {
  calls = [];
  for (const [path, body, status, errors, options] of refusals) {
    const answer = await api(path, body, { token, ...options });
    expect({ path, body, status: answer.status, errors: answer.body.data.errors }).toEqual({ path, body, status, errors });
  }
  // Nothing was asked of Firebase or the OpenID service.
  expect(calls).toEqual([]);
}

const newEmail = () => `c${crypto.randomUUID()}@example.com`;

it('refuses what is missing or wrong when nobody is signed in', () => expectRefused([
  ['/v1/signup', {}, 400, EMAIL],
  ['/v1/signup', { email: 'no', password: 'short' }, 400, EMAIL],
  ['/v1/signup', { email: `${'a'.repeat(250)}@b.co`, password: PASSWORD }, 400, EMAIL],
  ['/v1/signup', { email: 'a@b.co', password: 'short' }, 400, `password ${LENGTH}`],
  ['/v1/signup', { email: 'a@b.co', password: 'a'.repeat(129) }, 400, `password ${LENGTH}`],
  ['/v1/signup', {}, 403, 'new accounts can not start with this sign-in service', { vars: { AUTH_PROVIDER: 'oidc' } }],
  ['/v1/signin', { password: PASSWORD }, 400, EMAIL],
  ['/v1/signin', { email: 'a@b.co' }, 400, 'password is required'],
  ['/v1/signin', { email: 'a@b.co', password: 'a'.repeat(129) }, 400, 'password is required'],
  ['/v1/signin/google', { idToken: ' ', firebaseIdToken: 1 }, 400, 'idToken or firebaseIdToken is required'],
  ['/v1/email/verify/send', { firebaseIdToken: ' ' }, 400, 'firebaseIdToken is required'],
  ['/v1/email/verify/confirm', {}, 400, 'oobCode is required'],
  ['/v1/password/reset/send', { email: 5 }, 400, EMAIL],
  ['/v1/password/reset/confirm', { newPassword: 'short' }, 400, 'oobCode is required'],
  ['/v1/password/reset/confirm', { oobCode: 'x', newPassword: 'short' }, 400, `newPassword ${LENGTH}`],
  ['/v1/oidc/start', { redirectUri: 'https://evil.test/x' }, 400, REDIRECT],
  ['/v1/oidc/start', { redirectUri: 'not an address' }, 400, REDIRECT],
  ['/v1/oidc/start', { redirectUri: 'https://evil.test/x' }, 503, 'openid provider is not configured', { vars: NO_OIDC }],
  ['/v1/oidc/callback', { code: 'x', browserSecret: 'x' }, 400, 'code and state are required'],
  ['/v1/oidc/callback', { code: 'x', state: 'x' }, 400, BROWSER],
  ['/v1/token/refresh', { refreshToken: ' ' }, 400, 'refreshToken is required'],
  ['/v1/token/revoke', {}, 400, 'refreshToken is required'],
  ['/v1/cli/poll', { sessionId: 'x' }, 400, 'sessionId and pollSecret are required'],
  // Who asks comes before what they ask.
  ['/v1/account/link', {}, 401, 'sign in first'],
  ['/v1/account/unlink', {}, 401, 'sign in first'],
  ['/v1/cli/lookup', {}, 401, 'sign in first'],
  ['/v1/cli/approve', {}, 401, 'sign in first'],
  ['/v1/cli/grants/bad', undefined, 401, 'sign in first', { method: 'DELETE' }],
]));

it('refuses what is missing or wrong from someone who is signed in', async () => {
  const { accessToken } = await newPerson(firebase, newEmail(), PASSWORD);
  await expectRefused([
    ['/v1/account/link', { provider: 'other' }, 400, 'provider must be firebase or oidc'],
    ['/v1/account/link', { provider: 'firebase' }, 400, 'firebaseIdToken is required'],
    ['/v1/account/link', { provider: 'oidc', redirectUri: 'https://evil.test/x' }, 400, REDIRECT],
    ['/v1/account/link', { provider: 'oidc' }, 503, 'openid provider is not configured', { vars: NO_OIDC }],
    ['/v1/account/unlink', { identityId: ' ', providerKey: 'firebase' }, 400, 'identityId or providerKey is required'],
    ['/v1/cli/lookup', { userCode: 'ABC' }, 400, CODE],
    ['/v1/cli/approve', { userCode: 'ABCD-12345' }, 400, CODE],
    ['/v1/cli/grants/bad', undefined, 400, 'invalid grantId', { method: 'DELETE' }],
  ], accessToken);
});

it('takes spaces around a value, small letters in a code, and cuts long names', async () => {
  const email = newEmail();
  const { accessToken, refreshToken, user } = await newPerson(firebase, ` ${email} `, PASSWORD, { displayName: ` ${'n'.repeat(90)} ` });
  expect(user).toMatchObject({ email, displayName: 'n'.repeat(80) });
  expect((await api('/v1/token/refresh', { refreshToken: ` ${refreshToken} ` })).status).toBe(200);

  const start = async (label?: unknown) => (await api('/v1/cli/start', { label })).body.data.userCode as string;
  const labelOf = async (userCode: string) => (await api('/v1/cli/lookup', { userCode: ` ${userCode.toLowerCase()} ` }, { token: accessToken })).body.data.label;
  expect(await labelOf(await start(` ${'l'.repeat(90)} `))).toBe('l'.repeat(80));
  expect(await labelOf(await start(' '))).toBe('Goaal CLI');
  expect(await labelOf(await start(5))).toBe('Goaal CLI');

  // The address in the settings, or one of the web app.
  for (const redirectUri of [undefined, ' ', APP, ' https://app.test/other ']) {
    calls = [];
    await api('/v1/oidc/start', { redirectUri });
    expect(calls).toEqual(['/.well-known/openid-configuration']);
  }
});
