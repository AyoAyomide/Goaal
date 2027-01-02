// Slow password hashing with scrypt or PBKDF2. Runs outside the store so other requests never wait on it,
// and caps in-flight derivations so concurrent sign-ins cannot exhaust Worker/Node memory.
// Each hash starts with its algorithm, so both kinds keep working after PASSWORD_HASH changes.
import { scrypt, timingSafeEqual } from 'node:crypto';
import type { ServiceConfigShape } from '../constants/config.ts';
import { PASSWORD_HASH } from '../types/_enums.ts';
import { fromBase64Url, randomBytes, toBase64Url } from './@crypto.ts';
import { logger } from './@logger.ts';

type Settings = ServiceConfigShape['passwords'];

// OWASP scrypt recommendation at 16 MB (fits comfortably inside a 128 MB Cloudflare Worker).
const COST = { N: 2 ** 14, r: 8, p: 5 };
// Kept low for the 10 ms of CPU on Cloudflare Workers Free. The pepper makes up for it: a stolen
// database is of no use without it.
const ITERATIONS = 100_000;
const KEY_BYTES = 32;
const MAX_CONCURRENT = 4;
const MAX_QUEUED = 16;

export class PasswordBusyError extends Error {
  constructor() {
    super('too busy, try again shortly');
    this.name = 'PasswordBusyError';
  }
}

let active = 0;
const waiters: (() => void)[] = [];

async function withSlot<T>(work: () => Promise<T>): Promise<T> {
  if (active >= MAX_CONCURRENT) {
    if (waiters.length >= MAX_QUEUED) throw new PasswordBusyError();
    await new Promise<void>(resolve => waiters.push(resolve));
  } else {
    active++;
  }
  try {
    return await work();
  } finally {
    const next = waiters.shift();
    if (next) next();
    else active--;
  }
}

const scryptKey = (password: string, salt: Uint8Array, { N, r, p }: typeof COST): Promise<Uint8Array> =>
  withSlot(() => new Promise((resolve, reject) =>
    scrypt(password.normalize('NFKC'), salt, KEY_BYTES, { N, r, p, maxmem: 256 * N * r }, (error, key) => (error ? reject(error) : resolve(new Uint8Array(key)))),
  ));

// PBKDF2-HMAC-SHA256 over HMAC-SHA256(pepper, password).
const pbkdf2Key = (password: string, salt: Uint8Array<ArrayBuffer>, iterations: number, pepper: string): Promise<Uint8Array> =>
  withSlot(async () => {
    const text = new TextEncoder();
    const pepperKey = await crypto.subtle.importKey('raw', text.encode(pepper), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    const peppered = await crypto.subtle.sign('HMAC', pepperKey, text.encode(password.normalize('NFKC')));
    const key = await crypto.subtle.importKey('raw', peppered, 'PBKDF2', false, ['deriveBits']);
    return new Uint8Array(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, key, KEY_BYTES * 8));
  });

export async function hashPassword(password: string, { algorithm, pepper }: Settings): Promise<string> {
  const salt = randomBytes(16);
  if (algorithm === PASSWORD_HASH.pbkdf2) {
    // Never save a PBKDF2 hash without a pepper.
    if (!pepper) throw new Error('PASSWORD_PEPPER is missing or too short');
    return [algorithm, ITERATIONS, toBase64Url(salt), toBase64Url(await pbkdf2Key(password, salt, ITERATIONS, pepper))].join('$');
  }
  return [algorithm, COST.N, COST.r, COST.p, toBase64Url(salt), toBase64Url(await scryptKey(password, salt, COST))].join('$');
}

// The key that this password gives with the salt and cost of the hash. Undefined if the hash can't be checked.
async function keyFor(password: string, hash: string, pepper: string | undefined): Promise<{ given: Uint8Array; expected: Uint8Array } | undefined> {
  const [algorithm, ...parts] = hash.split('$');
  if (algorithm === PASSWORD_HASH.scrypt && parts.length === 5) {
    const [N, r, p, salt, key] = parts as [string, string, string, string, string];
    return { given: await scryptKey(password, fromBase64Url(salt), { N: Number(N), r: Number(r), p: Number(p) }), expected: fromBase64Url(key) };
  }
  if (algorithm === PASSWORD_HASH.pbkdf2 && parts.length === 3) {
    if (!pepper) {
      logger.error({ route: 'password', error: 'PASSWORD_PEPPER is needed for saved pbkdf2 passwords' });
      return undefined;
    }
    const [iterations, salt, key] = parts as [string, string, string];
    return { given: await pbkdf2Key(password, fromBase64Url(salt), Number(iterations), pepper), expected: fromBase64Url(key) };
  }
  return undefined;
}

// Always runs a full derivation, with the algorithm in use when no hash exists, so response timing never leaks account existence.
export async function isPassword(password: string, hash: string | undefined, settings: Settings): Promise<boolean> {
  const keys = hash ? await keyFor(password, hash, settings.pepper) : undefined;
  if (!keys) {
    await hashPassword(password, settings);
    return false;
  }
  return keys.given.byteLength === keys.expected.byteLength && timingSafeEqual(keys.given, keys.expected);
}
