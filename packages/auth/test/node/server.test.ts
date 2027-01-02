// Node.js-only runtime tests: SQLite storage & rollback, HTTP server, rate limiting, and startup validation.
import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { request } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { limiter, nodeEnv } from '../../src/node/env.ts';
import { authServer } from '../../src/node/http.ts';
import { problemsOf } from '../../src/node/settings.ts';
import { Storage } from '../../src/node/storage.ts';

let folder: string;
const open: (() => void)[] = [];
beforeEach(() => { folder = mkdtempSync(join(tmpdir(), 'goaal-auth-')); });
afterEach(() => { for (const close of open.splice(0)) close(); rmSync(folder, { recursive: true, force: true }); vi.useRealTimers(); vi.restoreAllMocks(); });
const storageAt = (): Storage => { const storage = new Storage(join(folder, 'auth.db')); open.push(() => { try { storage.close(); } catch { /* Closed by the test. */ } }); return storage; };

it('keeps what it stores, lists in order, locks exclusively, and rolls back aborted writes', async () => {
  const one = storageAt();
  for (const key of ['b:2', 'a:1', 'b:1', 'b;', 'b:10']) one.kv.put(key, { key, nothing: undefined });
  expect(one.kv.list({ prefix: 'b:' }).map(([key]) => key)).toEqual(['b:1', 'b:10', 'b:2']);
  expect(one.kv.list({ prefix: 'b:', limit: 1 })).toEqual([['b:1', { key: 'b:1' }]]);
  expect(one.kv.list({ start: 'a:', end: 'b:10' }).map(([key]) => key)).toEqual(['a:1', 'b:1']);
  expect([one.kv.delete('a:1'), one.kv.delete('a:1'), one.kv.get('a:1')]).toEqual([true, false, undefined]);
  await Promise.resolve();
  expect(() => storageAt()).toThrow(/locked/);
  if (process.platform !== 'win32') expect(statSync(join(folder, 'auth.db')).mode & 0o077).toBe(0);

  // Rolling back discards uncommitted writes from the current batch.
  one.kv.put('temp:1', { ok: true });
  one.rollback();
  await Promise.resolve();
  expect(one.kv.get('temp:1')).toBeUndefined();

  one.close();
  expect(storageAt().kv.get('b:2')).toEqual({ key: 'b:2' });
});

it('runs persisted alarms after restart and retries failed alarms', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const one = storageAt();
  await one.setAlarm(Date.now() + 30);
  one.close();
  const two = storageAt();
  let runs = 0;
  two.startAlarms(async () => { runs++; throw new Error('once'); });
  await vi.waitFor(() => expect(runs).toBe(1));
  await vi.waitFor(async () => expect(await two.getAlarm()).toBeGreaterThan(Date.now() + 50_000));
});

it('uses LRU eviction in limiter() and sets HTTP timeouts on authServer', async () => {
  vi.useFakeTimers({ now: 1_800_000_000_000, toFake: ['Date'] });
  const { env } = nodeEnv({ GOOGLE_CLIENT_ID: 'x', ALLOWED_ORIGINS: 'https://app.test' }, new Storage(':memory:'));
  const { server } = authServer(env);
  expect([server.headersTimeout, server.requestTimeout, server.keepAliveTimeout]).toEqual([10_000, 15_000, 5_000]);

  const minute = limiter(1);
  expect([(await minute.limit({ key: 'a' })).success, (await minute.limit({ key: 'a' })).success]).toEqual([true, false]);
  vi.setSystemTime(Date.now() + 60_000);
  expect((await minute.limit({ key: 'a' })).success).toBe(true);

  // LRU eviction drops the oldest key instead of failing closed globally, refreshing recency on update.
  const lru = limiter(2, 2);
  expect((await lru.limit({ key: 'a' })).success).toBe(true);
  expect((await lru.limit({ key: 'b' })).success).toBe(true);
  expect((await lru.limit({ key: 'a' })).success).toBe(true); // refreshes 'a', so 'b' is oldest
  expect((await lru.limit({ key: 'c' })).success).toBe(true); // evicts 'b', keeps 'a' and 'c'
  expect((await lru.limit({ key: 'a' })).success).toBe(false); // 'a' kept its count (now 3 > 2)
  expect((await lru.limit({ key: 'b' })).success).toBe(true); // 'b' was evicted so it starts fresh
});

it('limits by client IP and enforces TRUSTED_PROXIES', async () => {
  vi.spyOn(console, 'log').mockImplementation(() => {});
  const serve = async (header?: string, trustedProxies?: string) => {
    const { env } = nodeEnv({ GOOGLE_CLIENT_ID: 'x', ALLOWED_ORIGINS: 'https://app.test', MAX_REQUESTS_PER_MINUTE: '2' }, new Storage(':memory:'));
    const { server } = authServer(env, header, trustedProxies);
    await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
    open.push(() => { server.closeAllConnections(); server.close(); });
    const { port } = server.address() as AddressInfo;
    return (headers: Record<string, string>) => fetch(`http://127.0.0.1:${port}/v1/status`, { headers }).then(answer => answer.status);
  };
  vi.useFakeTimers({ now: 1_800_000_000_000, toFake: ['Date'] });
  const direct = await serve();
  const madeUp = (n: number) => ({ 'cf-connecting-ip': `1.1.1.${n}`, 'x-forwarded-for': `1.1.1.${n}` });
  expect([await direct(madeUp(1)), await direct(madeUp(2)), await direct(madeUp(3))]).toEqual([200, 200, 429]);
  const proxied = await serve('X-Forwarded-For');
  const from = (n: number, address: string) => ({ 'x-forwarded-for': `1.1.1.${n}, ${address}` });
  expect([await proxied(from(1, '2.2.2.2')), await proxied(from(2, '2.2.2.2')), await proxied(from(3, '2.2.2.2')), await proxied(from(4, '3.3.3.3'))]).toEqual([200, 200, 429, 200]);

  // When TRUSTED_PROXIES does not include 127.0.0.1, X-Forwarded-For is ignored and peer IP is rate-limited.
  const untrusted = await serve('X-Forwarded-For', '10.0.0.99');
  expect([await untrusted(from(1, '4.4.4.1')), await untrusted(from(2, '4.4.4.2')), await untrusted(from(3, '4.4.4.3'))]).toEqual([200, 200, 429]);

  // Explicit '*' trusts all peers.
  const wildcard = await serve('X-Forwarded-For', '*');
  expect([await wildcard(from(1, '5.5.5.1')), await wildcard(from(2, '5.5.5.2')), await wildcard(from(3, '5.5.5.3'))]).toEqual([200, 200, 200]);
});

it('serializes concurrent guardedStore calls and isolates SQLite rollbacks', async () => {
  const storage = storageAt();
  const { store, rawStore } = nodeEnv({ GOOGLE_CLIENT_ID: 'x', ALLOWED_ORIGINS: 'https://app.test' }, storage);
  // Inject a slow failing write method on rawStore to simulate concurrent async failure.
  (rawStore as any).slowFail = async () => {
    storage.kv.put('bad:1', { ok: false });
    await new Promise(resolve => setTimeout(resolve, 20));
    throw new Error('boom');
  };
  (rawStore as any).goodWrite = async () => {
    storage.kv.put('good:1', { ok: true });
    return 'saved';
  };
  const [failed, succeeded] = await Promise.allSettled([(store as any).slowFail(), (store as any).goodWrite()]);
  expect(failed.status).toBe('rejected');
  expect(succeeded).toEqual({ status: 'fulfilled', value: 'saved' });
  expect(storage.kv.get('bad:1')).toBeUndefined();
  expect(storage.kv.get('good:1')).toEqual({ ok: true });
});

it('handles malformed and oversized HTTP requests cleanly', async () => {
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const { env } = nodeEnv({ SMTP_HOST: 'mail.test', SMTP_FROM: 'a@b.co', ALLOWED_ORIGINS: 'https://app.test' }, new Storage(':memory:'));
  const { server } = authServer(env);
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
  open.push(() => { server.closeAllConnections(); server.close(); });
  const { port } = server.address() as AddressInfo;
  const url = `http://127.0.0.1:${port}`;
  const post = (body: string, more = {}) => fetch(`${url}/v1/signin`, { method: 'POST', headers: { 'content-type': 'application/json', ...more }, body }).then(answer => answer.status, () => 'cut off');
  expect(await post('{')).toBe(400);
  expect(await post('{}', { 'content-type': 'application/json-patch+json' })).toBe(415);
  expect(await post('{}', { 'content-type': 'APPLICATION/JSON; charset=utf-8' })).toBe(400);
  expect(await post(JSON.stringify({ email: 'x'.repeat(100_000) }))).toBe(413);
  expect([413, 'cut off']).toContain(await post(JSON.stringify({ email: 'x'.repeat(5_000_000) })));
  expect(await post('{}', { origin: 'https://evil.test' })).toBe(403);
  const raw = (method: string, path: string) => new Promise<number>((done, fail) => request({ host: '127.0.0.1', port, method, path }, answer => { answer.resume(); done(answer.statusCode!); }).on('error', fail).end());
  expect([await raw('GET', '//evil.test/v1/status'), await raw('TRACE', '/v1/status'), await raw('OPTIONS', '*')].every(status => status >= 200 && status < 600)).toBe(true);
  const ask = await fetch(`${url}/v1/signin`, { method: 'OPTIONS', headers: { origin: 'https://app.test' } });
  expect([ask.status, ask.headers.get('access-control-allow-origin')]).toEqual([204, 'https://app.test']);
  expect((await fetch(`${url}/.well-known/jwks.json`)).status).toBe(200);
});

it('validates startup settings for email and Google', () => {
  const good = { AUTH_ISSUER: 'https://auth.example.com', APP_URL: 'https://app.example.com', SERVER_URL: 'https://api.example.com', GOOGLE_CLIENT_ID: 'x', GOOGLE_CLIENT_SECRET: 'y' };
  expect(problemsOf(good)).toEqual([]);
  const said = (change: Record<string, string | undefined>) => problemsOf({ ...good, ...change }).join('\n');
  expect(problemsOf({})).toHaveLength(4);
  expect(said({ GOOGLE_CLIENT_ID: '', GOOGLE_CLIENT_SECRET: '' })).toMatch(/SMTP_HOST and SMTP_FROM .* GOOGLE_CLIENT_ID/);
  expect(said({ GOOGLE_CLIENT_SECRET: '' })).toMatch(/Set both GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET/);
  expect(said({ SMTP_HOST: 'mail.example.com', SMTP_FROM: 'Goaal' })).toMatch(/SMTP_FROM/);
  expect(said({ SMTP_HOST: 'mail.example.com', SMTP_FROM: 'a@b.co', SMTP_USER: 'me' })).toMatch(/SMTP_USER and SMTP_PASS/);
  expect(said({ SMTP_HOST: 'mail.example.com', SMTP_FROM: 'a@b.co', SMTP_SECURITY: 'bogus' })).toMatch(/SMTP_SECURITY/);
  expect(said({ PASSWORD_HASH: 'bcrypt' })).toBe('PASSWORD_HASH must be scrypt, pbkdf2, or empty');
  for (const pepper of ['', 'p'.repeat(31), ` ${'p'.repeat(31)} `]) expect(said({ PASSWORD_HASH: 'pbkdf2', PASSWORD_PEPPER: pepper })).toMatch(/^PASSWORD_PEPPER must be a random secret of at least 32 characters/);
  expect(said({ PASSWORD_PEPPER: 'short' })).toMatch(/^PASSWORD_PEPPER/);
  expect([said({ PASSWORD_HASH: ' PBKDF2 ', PASSWORD_PEPPER: 'p'.repeat(32) }), said({ PASSWORD_HASH: 'scrypt' })]).toEqual(['', '']);
  expect(said({ ALLOWED_ORIGINS: 'https://app.example.com/' })).toMatch(/ALLOWED_ORIGINS/);
  expect(said({ AUTH_HOST: 'localhost', AUTH_PORT: '99999', ADDRESS_HEADER: 'a b' }).split('\n')).toHaveLength(3);
  expect(said({ TRUSTED_PROXIES: 'not-an-ip' })).toMatch(/TRUSTED_PROXIES/);
  expect(problemsOf({ ...good, TRUSTED_PROXIES: '127.0.0.1, ::1' })).toEqual([]);
  expect(problemsOf({ ...good, TRUSTED_PROXIES: '*' })).toEqual([]);
});
