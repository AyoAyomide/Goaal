// PBKDF2 with a pepper, scrypt, and accounts of both kinds next to each other.
import { createHmac, pbkdf2Sync } from 'node:crypto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { serviceConfig } from '../src/constants/config.ts';
import { fromBase64Url, toBase64Url } from '../src/helpers/@crypto.ts';
import { hashPassword, isPassword } from '../src/helpers/@password.ts';
import type { Env } from '../src/types/_interface.ts';
import { api, parseMail, type SentMail } from './helpers.ts';

const mail = vi.hoisted(() => ({ sent: [] as SentMail[] }));
vi.mock('../src/models/mail/smtp.ts', () => ({
  SmtpError: class extends Error {},
  deliver: async (_: unknown, { to, message }: { to: string; message: string }) => { mail.sent.push(parseMail(to, message)); },
}));

const PASSWORD = 'Password123!';
const NEW = 'NewPassword456!';
const PEPPER = 'test-pepper-of-more-than-32-characters';
const PBKDF2_VARS = { PASSWORD_HASH: 'pbkdf2', PASSWORD_PEPPER: PEPPER };
const SCRYPT_VARS = { PASSWORD_HASH: 'scrypt', PASSWORD_PEPPER: PEPPER };
const PBKDF2 = { algorithm: 'pbkdf2', pepper: PEPPER } as const;
const SCRYPT = { algorithm: 'scrypt', pepper: PEPPER } as const;

beforeEach(() => {
  mail.sent = [];
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => { vi.restoreAllMocks(); });

const mailTo = (email: string, count = 1): Promise<SentMail> => vi.waitFor(() => {
  const all = mail.sent.filter(({ to }) => to === email);
  expect(all).toHaveLength(count);
  return all.at(-1)!;
});
const signIn = async (email: string, vars: Partial<Env>, password = PASSWORD) => (await api('/v1/signin', { email, password }, { vars })).status;
async function person(vars: Partial<Env>): Promise<string> {
  const email = `p${crypto.randomUUID()}@example.com`;
  expect((await api('/v1/signup', { email, password: PASSWORD }, { vars })).status).toBe(200);
  expect((await api('/v1/email/verify/confirm', { oobCode: (await mailTo(email)).code }, { vars })).status).toBe(200);
  return email;
}

it('hashes with PBKDF2-HMAC-SHA256 over HMAC-SHA256(pepper, NFKC password)', async () => {
  const [one, two] = [await hashPassword('caf\u00e9 caf\u00e9', PBKDF2), await hashPassword('caf\u00e9 caf\u00e9', PBKDF2)];
  expect(one).toMatch(/^pbkdf2\$100000\$[\w-]{22}\$[\w-]{43}$/);
  expect(one).not.toBe(two);

  // The same key from another implementation.
  const [, , salt, key] = one.split('$');
  const peppered = createHmac('sha256', PEPPER).update('caf\u00e9 caf\u00e9').digest();
  expect(key).toBe(toBase64Url(new Uint8Array(pbkdf2Sync(peppered, fromBase64Url(salt!), 100_000, 32, 'sha256'))));

  expect(await isPassword('cafe\u0301 cafe\u0301', one, PBKDF2)).toBe(true);
  expect(await isPassword('cafe cafe', one, PBKDF2)).toBe(false);
});

it('refuses the right password with a wrong or missing pepper, and never hashes without one', async () => {
  const hash = await hashPassword(PASSWORD, PBKDF2);
  expect(await isPassword(PASSWORD, hash, { ...PBKDF2, pepper: `${PEPPER}!` })).toBe(false);
  expect(await isPassword(PASSWORD, hash, { algorithm: 'scrypt', pepper: undefined })).toBe(false);
  await expect(hashPassword(PASSWORD, { algorithm: 'pbkdf2', pepper: undefined })).rejects.toThrow(/PASSWORD_PEPPER/);
});

it('checks both kinds of hashes with either setting, and refuses damaged ones', async () => {
  // Saved by the version before PASSWORD_HASH existed.
  const old = 'scrypt$16384$8$5$0xjXHSP29Or536tVzGYIKg$BMOl7FLoNj4-wlSV8QrGoOC6b4XrVM8Sp0mFRL85rxY';
  for (const hash of [old, await hashPassword(PASSWORD, SCRYPT), await hashPassword(PASSWORD, PBKDF2)]) {
    for (const settings of [SCRYPT, PBKDF2]) {
      expect(await isPassword(PASSWORD, hash, settings)).toBe(true);
      expect(await isPassword(NEW, hash, settings)).toBe(false);
    }
  }
  for (const hash of ['scrypt$16384$8$5$AAAAAAAAAAAAAAAAAAAAAA$', 'pbkdf2$100000$AAAAAAAAAAAAAAAAAAAAAA$', 'pbkdf2$100000', 'other$1$a$b', '$']) expect(await isPassword(PASSWORD, hash, PBKDF2)).toBe(false);
});

it('does the work of the algorithm in use when there is no account', async () => {
  const derive = vi.spyOn(crypto.subtle, 'deriveBits');
  expect(await isPassword(PASSWORD, undefined, PBKDF2)).toBe(false);
  expect(derive).toHaveBeenCalledTimes(1);
  expect(derive.mock.calls[0]![0]).toMatchObject({ name: 'PBKDF2', iterations: 100_000 });
  expect(await isPassword(PASSWORD, undefined, SCRYPT)).toBe(false);
  expect(derive).toHaveBeenCalledTimes(1);
});

it('signs in accounts of both kinds after PASSWORD_HASH changes, and resets to the new kind', async () => {
  const [withPbkdf2, withScrypt] = [await person(PBKDF2_VARS), await person(SCRYPT_VARS)];
  for (const email of [withPbkdf2, withScrypt]) {
    for (const vars of [PBKDF2_VARS, SCRYPT_VARS]) expect([await signIn(email, vars), await signIn(email, vars, NEW)]).toEqual([200, 401]);
  }
  // Only the pbkdf2 account needs the pepper.
  const otherPepper = { PASSWORD_HASH: 'pbkdf2', PASSWORD_PEPPER: 'another-pepper-of-more-than-32-characters' };
  expect([await signIn(withPbkdf2, otherPepper), await signIn(withScrypt, otherPepper)]).toEqual([401, 200]);
  expect(await signIn(`nobody${crypto.randomUUID()}@example.com`, PBKDF2_VARS)).toBe(401);

  await api('/v1/password/reset/send', { email: withScrypt }, { vars: PBKDF2_VARS });
  const { code } = await mailTo(withScrypt, 2);
  expect((await api('/v1/password/reset/confirm', { oobCode: code, newPassword: NEW }, { vars: PBKDF2_VARS })).status).toBe(200);
  expect([await signIn(withScrypt, PBKDF2_VARS, NEW), await signIn(withScrypt, otherPepper, NEW)]).toEqual([200, 401]);
});

it('turns email sign-in off when pbkdf2 has no strong pepper', async () => {
  for (const PASSWORD_PEPPER of ['', 'p'.repeat(31)]) {
    const vars = { PASSWORD_HASH: 'pbkdf2', PASSWORD_PEPPER };
    for (const path of ['/v1/signup', '/v1/signin']) {
      const answer = await api(path, { email: 'a@b.co', password: PASSWORD }, { vars });
      expect([answer.status, answer.body.data.errors]).toEqual([503, 'email sign-in is not configured: set PASSWORD_PEPPER']);
    }
    expect((await api('/v1/status', undefined, { vars })).body.data.email).toBe(false);
  }
  expect((await api('/v1/status', undefined, { vars: PBKDF2_VARS })).body.data.email).toBe(true);
  const { passwords, needsPepper } = serviceConfig({} as Env);
  expect([passwords, needsPepper]).toEqual([{ algorithm: 'scrypt', pepper: undefined }, false]);
});
