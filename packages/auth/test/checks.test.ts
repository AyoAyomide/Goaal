// Exact validation refusals before any store/network work happens.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { api, APP, parseMail, type CallOptions, type SentMail } from './helpers.ts';

const mail = vi.hoisted(() => ({ sent: [] as SentMail[] }));
vi.mock('../src/models/mail/smtp.ts', () => ({
  SmtpError: class extends Error {},
  deliver: async (_: unknown, { to, message }: { to: string; message: string }) => {
    mail.sent.push(parseMail(to, message));
  },
}));

const PASSWORD = 'Password123!';
const EMAIL = 'valid email is required';
const LENGTH = 'must be between 8 and 128 characters';
const GOOGLE = 'code, codeVerifier, nonce and redirectUri are required';
const CODE = 'valid userCode is required';

beforeEach(() => {
  mail.sent = [];
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => { vi.restoreAllMocks(); });

type Refusal = [path: string, body: Record<string, unknown> | undefined, status: number, errors: string, options?: CallOptions];

async function expectRefused(refusals: Refusal[], token?: string) {
  for (const [path, body, status, errors, options] of refusals) {
    const answer = await api(path, body, { token, ...options });
    expect({ path, body, status: answer.status, errors: answer.body.data.errors }).toEqual({ path, body, status, errors });
  }
}

const newEmail = () => `c${crypto.randomUUID()}@example.com`;
async function newPerson(email: string, displayName?: string) {
  await api('/v1/signup', { email, password: PASSWORD, displayName });
  const sent = await vi.waitFor(() => {
    const found = mail.sent.find(one => one.to === email.trim().toLowerCase());
    expect(found).toBeDefined();
    return found!;
  });
  await api('/v1/email/verify/confirm', { oobCode: sent.code });
  const { body: { data }, cookie } = await api('/v1/signin', { email, password: PASSWORD });
  return { ...data, cookie: cookie.split(';')[0]! };
}

it('refuses invalid unauthenticated requests', () => expectRefused([
  ['/v1/signup', {}, 400, EMAIL],
  ['/v1/signup', { email: 'no', password: 'short' }, 400, EMAIL],
  ['/v1/signup', { email: 'a<b@example.com', password: PASSWORD }, 400, EMAIL],
  ['/v1/signup', { email: 'a>b@example.com', password: PASSWORD }, 400, EMAIL],
  ['/v1/signup', { email: '"a"@example.com', password: PASSWORD }, 400, EMAIL],
  ['/v1/signup', { email: 'a,b@example.com', password: PASSWORD }, 400, EMAIL],
  ['/v1/signup', { email: 'a;b@example.com', password: PASSWORD }, 400, EMAIL],
  ['/v1/signup', { email: 'a\\b@example.com', password: PASSWORD }, 400, EMAIL],
  ['/v1/signup', { email: 'a[0]@example.com', password: PASSWORD }, 400, EMAIL],
  ['/v1/signup', { email: 'a\x00@example.com', password: PASSWORD }, 400, EMAIL],
  ['/v1/signup', { email: `${'a'.repeat(250)}@b.co`, password: PASSWORD }, 400, EMAIL],
  ['/v1/signup', { email: 'a@b.co', password: 'short' }, 400, `password ${LENGTH}`],
  ['/v1/signup', { email: 'a@b.co', password: 'a'.repeat(129) }, 400, `password ${LENGTH}`],
  ['/v1/signup', { email: 'a@b.co', password: PASSWORD }, 503, 'email sign-in is not configured: set SMTP_HOST and SMTP_FROM', { vars: { SMTP_HOST: '' } }],
  ['/v1/signin', { password: PASSWORD }, 400, EMAIL],
  ['/v1/signin', { email: 'a@b.co' }, 400, 'password is required'],
  ['/v1/signin', { email: 'a@b.co', password: 'a'.repeat(129) }, 400, 'password is required'],
  ['/v1/signin/google', { idToken: 'x', nonce: 'x' }, 400, GOOGLE],
  ['/v1/signin/google', { code: 'x', codeVerifier: 'short', nonce: 'x', redirectUri: 'https://app.test/auth/google' }, 400, GOOGLE],
  ['/v1/email/verify/send', { emailToken: ' ' }, 400, 'emailToken is required'],
  ['/v1/email/verify/confirm', {}, 400, 'oobCode is required'],
  ['/v1/password/reset/send', { email: 5 }, 400, EMAIL],
  ['/v1/password/reset/confirm', { newPassword: 'short' }, 400, 'oobCode is required'],
  ['/v1/password/reset/confirm', { oobCode: 'x', newPassword: 'short' }, 400, `newPassword ${LENGTH}`],
  ['/v1/token/refresh', { refreshToken: ' ' }, 400, 'sessionId or refreshToken is required'],
  ['/v1/token/refresh', { sessionId: 'grt_12345678' }, 400, 'invalid sessionId'],
  ['/v1/token/refresh', { sessionId: 'ws_12345678' }, 403, 'origin is required'],
  ['/v1/token/revoke', {}, 400, 'sessionId or refreshToken is required'],
  ['/v1/cli/poll', { sessionId: 'x' }, 400, 'sessionId and pollSecret are required'],
  ['/v1/cli/lookup', {}, 401, 'sign in first'],
  ['/v1/cli/approve', {}, 401, 'sign in first'],
  ['/v1/cli/grants/bad', undefined, 401, 'sign in first', { method: 'DELETE' }],
]));

it('refuses invalid authenticated requests', async () => {
  const { accessToken } = await newPerson(newEmail());
  await expectRefused([
    ['/v1/cli/lookup', { userCode: 'ABC' }, 400, CODE],
    ['/v1/cli/approve', { userCode: 'ABCD-12345' }, 400, CODE],
    ['/v1/cli/grants/bad', undefined, 400, 'invalid grantId', { method: 'DELETE' }],
  ], accessToken);
});

it('trims whitespace, lowercases codes, and caps long names', async () => {
  const email = newEmail();
  const { accessToken, sessionId, cookie, user } = await newPerson(` ${email} `, ` ${'n'.repeat(90)} `);
  expect(user).toMatchObject({ email, displayName: 'n'.repeat(80) });
  expect((await api('/v1/token/refresh', { sessionId: ` ${sessionId} ` }, { origin: APP, cookie })).status).toBe(200);

  const start = async (label?: unknown) => (await api('/v1/cli/start', { label })).body.data.userCode as string;
  const labelOf = async (userCode: string) => (await api('/v1/cli/lookup', { userCode: ` ${userCode.toLowerCase()} ` }, { token: accessToken })).body.data.label;
  expect(await labelOf(await start(` ${'l'.repeat(90)} `))).toBe('l'.repeat(80));
  expect(await labelOf(await start(' '))).toBe('Goaal CLI');
  expect(await labelOf(await start(5))).toBe('Goaal CLI');
});
