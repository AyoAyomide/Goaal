// The hosted site talking to this computer's goaal: CORS, pairing, settings, and that no
// other site can read or write the workspace.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { goaal } from './program.ts';

const SITE = 'https://goals.example';

interface CallInit extends RequestInit { origin?: string; token?: string }

async function fixture(t: TestContext) {
  const one = goaal(t, { name: 'hosted' });
  await one.cli('config', 'set', 'hosted-url', `${SITE}/app/`);
  const url = await one.url();
  const newCode = async () => /Pairing code: (\S+)/.exec(await one.cli('pair'))![1];
  const call = (path: string, { origin, token, ...init }: CallInit = {}) => fetch(url + path, {
    ...init,
    headers: { ...(origin && { Origin: origin }), ...(token && { Authorization: `Bearer ${token}` }), ...(init.headers as Record<string, string> | undefined) },
  });
  return { ...one, page: url, call, newCode };
}

async function pair(f: Awaited<ReturnType<typeof fixture>>): Promise<string> {
  const code = await f.newCode();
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
  assert.deepEqual({ ...(await info.json()), version: 'x' }, { app: 'goaal', version: 'x', apiVersion: 3, paired: false });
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
  assert.equal((await f.call('/api/workspace', { origin: f.page })).status, 200);
});

test('a pairing code works once; the token reads and writes until goaal unpair', async t => {
  const f = await fixture(t);
  const code = await f.newCode();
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

  assert.match(await f.cli('unpair'), /Unpaired 1 browser\./);
  assert.equal((await f.call('/api/workspace', { origin: SITE, token })).status, 401);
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
  assert.equal((await f.cli('config', 'get')).open, 'local');
});

test('a hosted address must be https, except on localhost', async t => {
  const { cli } = goaal(t);
  const set = async (url: string) => (await cli('config', 'set', 'hosted-url', url)).hostedUrl;
  assert.match((await cli('config', 'get')).hostedUrl, /^https:\/\/.+\/$/);
  assert.equal(await set('https://goals.example/app'), 'https://goals.example/app/');
  assert.equal(await set('http://site.localhost:4396/Goaal/#x'), 'http://site.localhost:4396/Goaal/');
  await assert.rejects(set('http://goals.example/'), /https/);
  await assert.rejects(set('not a url'), /valid/);
});
