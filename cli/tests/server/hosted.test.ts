// The hosted site talking to this computer's goaal: CORS, pairing, settings, and that no
// other site can read or write the workspace.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { once } from 'node:events';
import { createAppHandler, type AppHandler } from '../../server/app-server.ts';
import { createPairing, CODE_TTL_MS } from '../../server/pairing.ts';
import { createSettings, DEFAULT_HOSTED_URL, validHostedUrl } from '../../server/settings.ts';

const SITE = 'https://goals.example';

interface CallInit extends RequestInit { origin?: string; token?: string }

async function fixture(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'goaal hosted '));
  const directory = join(root, 'data');
  const distDirectory = join(root, 'dist');
  await mkdir(distDirectory, { recursive: true });
  await writeFile(join(distDirectory, 'index.html'), '<div id="app"></div>');
  await createSettings(directory).write({ hostedUrl: `${SITE}/app/` });
  let handler!: AppHandler;
  const server = createServer((req, res) => handler(req, res));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;
  handler = createAppHandler({ directory, distDirectory, port });
  t.after(async () => { server.closeAllConnections(); server.close(); await rm(root, { recursive: true, force: true }); });
  const call = (path: string, { origin, token, ...init }: CallInit = {}) => fetch(`http://127.0.0.1:${port}${path}`, {
    ...init,
    headers: { ...(origin && { Origin: origin }), ...(token && { Authorization: `Bearer ${token}` }), ...(init.headers as Record<string, string> | undefined) },
  });
  return { directory, port, call, pairing: createPairing(directory) };
}

async function pair(f: Awaited<ReturnType<typeof fixture>>): Promise<string> {
  const { code } = await f.pairing.createCode();
  const response = await f.call('/api/pair', { origin: SITE, method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code }) });
  assert.equal(response.status, 200);
  return (await response.json()).token;
}

test('the hosted site needs a pairing token for data, and other sites are refused', async t => {
  const f = await fixture(t);
  const preflight = await f.call('/api/workspace', { origin: SITE, method: 'OPTIONS', headers: { 'Access-Control-Request-Method': 'PUT', 'Access-Control-Request-Private-Network': 'true' } });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('access-control-allow-origin'), SITE);
  assert.equal(preflight.headers.get('access-control-allow-private-network'), 'true');
  assert.match(preflight.headers.get('access-control-allow-headers')!, /Authorization/);

  const info = await f.call('/api/info', { origin: SITE });
  assert.equal(info.status, 200);
  assert.deepEqual({ ...(await info.json()), version: 'x' }, { app: 'goaal', version: 'x', apiVersion: 1, paired: false });
  assert.equal((await f.call('/api/workspace', { origin: SITE })).status, 401);
  assert.equal((await f.call('/api/workspace', { origin: SITE, token: 'made-up' })).status, 401);

  for (const origin of ['https://evil.example', 'http://goals.example', 'https://goals.example.evil']) {
    const response = await f.call('/api/info', { origin });
    assert.equal(response.status, 403, origin);
    assert.equal(response.headers.get('access-control-allow-origin'), null);
  }
  // Static files are never served to another site.
  assert.equal((await f.call('/', { origin: SITE })).status, 403);
  // This computer's own pages are unchanged.
  assert.equal((await f.call('/api/workspace')).status, 200);
  assert.equal((await f.call('/api/workspace', { origin: `http://127.0.0.1:${f.port}` })).status, 200);
});

test('a pairing code works once; the token reads and writes until goaal unpair', async t => {
  const f = await fixture(t);
  const { code } = await f.pairing.createCode();
  const redeem = (value: string) => f.call('/api/pair', { origin: SITE, method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code: value }) });
  assert.equal((await redeem('WRONGCODE')).status, 403);
  const first = await redeem(code.toLowerCase().replace(/(.{4})/, '$1-'));
  assert.equal(first.status, 200, 'codes are case- and dash-insensitive');
  const { token } = await first.json();
  assert.equal((await redeem(code)).status, 403, 'a code works only once');

  assert.equal((await (await f.call('/api/info', { origin: SITE, token })).json()).paired, true);
  const read = await f.call('/api/workspace', { origin: SITE, token });
  assert.equal(read.status, 200);
  const { revision } = await read.json();
  const workspace = { tabs: [{ id: 'tab_hosted', tree: { id: 'node_hosted', title: 'From the hosted site', completed: false, children: [] } }] };
  const write = await f.call('/api/workspace', { origin: SITE, token, method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ revision, workspace }) });
  assert.equal(write.status, 200, await write.clone().text());
  const image = await f.call('/api/attachments', { origin: SITE, token, method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8ffff3f0005fe02fea7d6a4a40000000049454e44ae426082', 'hex') });
  assert.equal(image.status, 200, await image.clone().text());
  assert.equal((await f.call('/api/shares', { origin: SITE, token })).status, 200);

  assert.equal(await f.pairing.revokeAll(), 1);
  assert.equal((await f.call('/api/workspace', { origin: SITE, token })).status, 401);
});

test('pairing codes expire', async t => {
  const root = await mkdtemp(join(tmpdir(), 'goaal pairing '));
  t.after(() => rm(root, { recursive: true, force: true }));
  let now = Date.now();
  const pairing = createPairing(root, { now: () => now });
  const { code } = await pairing.createCode();
  now += CODE_TTL_MS + 1;
  assert.equal(await pairing.redeem(code, SITE), null);
});

test('the open setting is shared with the web app, but the hosted address is not writable from it', async t => {
  const f = await fixture(t);
  const token = await pair(f);
  const read = await (await f.call('/api/settings', { origin: SITE, token })).json();
  assert.deepEqual(read, { open: 'local', hostedUrl: `${SITE}/app/` });
  const put = (body: Record<string, unknown>, origin?: string) => f.call('/api/settings', { origin, token: origin && token, method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  assert.equal((await (await put({ open: 'hosted' }, SITE)).json()).open, 'hosted');
  assert.equal((await put({ open: 'sideways' })).status, 400);
  const changed = await (await put({ open: 'local', hostedUrl: 'https://evil.example/' })).json();
  assert.equal(changed.hostedUrl, `${SITE}/app/`, 'web pages cannot move the trusted origin');
  assert.equal((await createSettings(f.directory).read()).open, 'local');
});

test('hosted addresses must be https, except on localhost', () => {
  assert.equal(validHostedUrl('https://goals.example/app'), 'https://goals.example/app/');
  assert.equal(validHostedUrl('http://site.localhost:4396/Goaal/#x'), 'http://site.localhost:4396/Goaal/');
  assert.throws(() => validHostedUrl('http://goals.example/'), /https/);
  assert.throws(() => validHostedUrl('not a url'), /valid/);
  assert.match(DEFAULT_HOSTED_URL, /^https:\/\/.+\/$/);
});
