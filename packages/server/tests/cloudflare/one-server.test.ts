// The server on Cloudflare's runtime: the shared tests, and what only Cloudflare has.
import { SELF, env, runInDurableObject } from 'cloudflare:test';
import { afterEach, describe, expect, it, vi } from 'vitest';
import worker from '../../src/cloudflare/index.ts';
import type { WorkerEnv } from '../../src/cloudflare/index.ts';
import { goalTests, request, signedIn, signInTests } from '../goal-suite.ts';
import type { SignInServer } from '../goal-suite.ts';

const stubOf = (user: string) => env.USERS.get(env.USERS.idFromName(`user:${user}`));
const server: SignInServer = {
  keys: { trusted: env.TEST_PRIVATE_KEY, other: env.OTHER_PRIVATE_KEY },
  call: (...parts) => request(asked => SELF.fetch(asked), 'https://goaal.test', ...parts),
  tool: async (user, name, args) => await stubOf(user).callTool(name, args),
  sql: (user, text) => runInDurableObject(stubOf(user), (_, state) => state.storage.sql.exec(text).toArray()),
};
const statusWith = async (changes: Partial<WorkerEnv>): Promise<number> => {
  const { token } = await signedIn(server);
  return (await worker.fetch(new Request('https://goaal.test/api/workspace', { headers: { Authorization: `Bearer ${token}` } }), { ...env, ...changes })).status;
};

afterEach(() => vi.restoreAllMocks());

describe('goals', () => { for (const [name, run] of Object.entries(goalTests)) it(name, () => run(() => signedIn(server))); });
describe('sign-in', () => { for (const [name, run] of Object.entries(signInTests)) it(name, () => run(server)); });

describe('on Cloudflare', () => {
  it('answers nobody while sign-in is off or not set up', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(await statusWith({})).toBe(200);
    for (const name of ['GOAAL_AUTH_ISSUER', 'GOAAL_AUTH_AUDIENCE', 'GOAAL_AUTH_KEYS'] as const) expect(await statusWith({ [name]: '' }), name).toBe(503);
    const off = { GOAAL_AUTH: 'none', GOAAL_AUTH_ISSUER: '', GOAAL_AUTH_AUDIENCE: '', GOAAL_AUTH_KEYS: '' };
    for (const auth of ['none', '', 'opnid']) expect(await statusWith({ ...off, GOAAL_AUTH: auth }), auth).toBe(503);
  });

  it('does not call a sign-in wrong when its keys cannot be loaded', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response('down', { status: 500 }));
    expect(await statusWith({ GOAAL_AUTH_KEYS: '', GOAAL_AUTH_KEYS_URL: 'https://sign-in.test/keys' })).toBe(503);
  });

  it('answers 429 for a user or an address with too many requests', async () => {
    const full = { limit: async () => ({ success: false }) } as RateLimit;
    expect(await statusWith({ USER_LIMITER: full })).toBe(429);
    expect(await statusWith({ REQUEST_LIMITER: full })).toBe(429);
  });
});
