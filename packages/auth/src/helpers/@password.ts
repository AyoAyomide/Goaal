// Slow scrypt password hashing. Runs outside the store so other requests never wait on it,
// and caps in-flight derivations so concurrent sign-ins cannot exhaust Worker/Node memory.
import { scrypt, timingSafeEqual } from 'node:crypto';
import { fromBase64Url, randomBytes, toBase64Url } from './@crypto.ts';

// OWASP scrypt recommendation at 16 MB (fits comfortably inside a 128 MB Cloudflare Worker).
const COST = { N: 2 ** 14, r: 8, p: 5 };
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

const derive = (password: string, salt: Uint8Array, { N, r, p }: typeof COST): Promise<Uint8Array> =>
  withSlot(() => new Promise((resolve, reject) =>
    scrypt(password.normalize('NFKC'), salt, KEY_BYTES, { N, r, p, maxmem: 256 * N * r }, (error, key) => (error ? reject(error) : resolve(new Uint8Array(key)))),
  ));

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  return ['scrypt', COST.N, COST.r, COST.p, toBase64Url(salt), toBase64Url(await derive(password, salt, COST))].join('$');
}

// Always runs a full scrypt derivation even when no hash exists so response timing never leaks account existence.
export async function isPassword(password: string, hash: string | undefined): Promise<boolean> {
  const [, N, r, p, salt, key] = (hash ?? '').split('$');
  if (!salt || !key) {
    await derive(password, new Uint8Array(16), COST);
    return false;
  }
  const given = await derive(password, fromBase64Url(salt), { N: Number(N), r: Number(r), p: Number(p) });
  const expected = fromBase64Url(key);
  return given.byteLength === expected.byteLength && timingSafeEqual(given, expected);
}
