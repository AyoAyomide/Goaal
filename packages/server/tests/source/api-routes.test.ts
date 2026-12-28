// The /api routes: what each path and method answers, and bodies that are too large or cut off.
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, request as httpRequest } from 'node:http';
import { once } from 'node:events';
import { connect } from 'node:net';
import type { AddressInfo } from 'node:net';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApi, createEnv } from '../../src/node/api.ts';
import { createAppHandler } from '../../src/node/app-server.ts';
import { openOwnGoals } from '../../src/node/own-goals.ts';
import createRoutes, { boardRoutes } from '../../src/routes/routes.ts';
import { bindings, createRouter, hasPath } from '../../src/routes/router.ts';
import Echo from '../../src/helpers/@response.ts';

async function setup(t: TestContext, trusted = false) {
  const directory = await mkdtemp(join(tmpdir(), 'goaal-routes-'));
  const goals = await openOwnGoals(directory);
  const env = createEnv(goals);
  await env.repository.update(workspace => workspace.tabs.push({ id: 'tab_a', tree: { id: 'node_a', title: 'A' } }));
  const api = createApi(createRoutes(), env);
  const server = createServer((req, res) => { void api(req, res, { paired: true, trusted }); });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => { server.closeAllConnections(); server.close(); goals.close(); await rm(directory, { recursive: true, force: true }); });
  const { port } = server.address() as AddressInfo;
  const ask = (path: string, init?: RequestInit) => fetch(`http://127.0.0.1:${port}/api${path}`, init);
  return { env, port, ask };
}

const json = (body: unknown, headers: Record<string, string> = {}): RequestInit => ({ method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });

test('a path without a route is not found, and a wrong method says what to use', async t => {
  const { ask } = await setup(t);
  for (const path of ['/nope', '/', '/workspace/', '/attachments/a/b', '/shares/x']) assert.equal((await ask(path)).status, 404, path);
  const wrong = await ask('/workspace', { method: 'DELETE' });
  assert.deepEqual([wrong.status, await wrong.json()], [405, { error: 'Use GET or PUT.' }]);
  // Names that every object has are not actions.
  assert.deepEqual(await (await ask('/shares', json({ action: 'constructor' }))).json(), { error: 'Unknown action.' });
});

test('a body that is too large gets an answer, and the connection keeps working', async t => {
  const { ask } = await setup(t);
  for (let i = 0; i < 3; i++) {
    const large = await ask('/shares', json({ action: 'join', code: 'x'.repeat(5_000_000) }));
    assert.deepEqual([large.status, await large.json()], [413, { error: 'Request too large.' }]);
    assert.equal((await ask('/workspace')).status, 200);
  }
});

test('a save that is cut off changes nothing, and later saves go on', async t => {
  const { env, port, ask } = await setup(t);
  const { revision, workspace } = await env.repository.read();
  t.mock.method(console, 'error', () => {});
  const socket = connect(port, '127.0.0.1');
  await once(socket, 'connect');
  socket.write(`PUT /api/workspace HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nContent-Type: application/json\r\nContent-Length: 5000\r\n\r\n{"revision":`);
  await new Promise(resolve => setTimeout(resolve, 100));
  socket.destroy();
  const saved = await ask('/workspace', { ...json({ revision, workspace }), method: 'PUT' });
  assert.equal(saved.status, 200);
  assert.deepEqual((await env.repository.read()).workspace, workspace);
});

test('another site may write only when the server trusts it', async t => {
  const change = json({ action: 'dismiss' }, { Origin: 'https://goaal.app' });
  assert.equal((await (await setup(t)).ask('/shares', change)).status, 403);
  assert.equal((await (await setup(t, true)).ask('/shares', change)).status, 200);
});

test('an unexpected error is logged, and its details are not sent', async t => {
  const logged = t.mock.method(console, 'error', () => {});
  const { env } = await setup(t);
  const route = createRouter();
  route.get('/broken', () => { throw new Error('secret path'); });
  route.post('/ok', async () => Echo.Error(403, 'Stop.'), () => Echo.Passed({}));
  const all = bindings(env, { paired: true, trusted: false });
  const answer = await route.fetch(new Request('http://localhost/api/broken'), all);
  assert.deepEqual([answer.status, await answer.json()], [500, { error: 'Goaal could not answer.' }]);
  assert.equal(logged.mock.callCount(), 1);
  assert.equal((await route.fetch(new Request('http://localhost/api/ok', { method: 'POST' }), all)).status, 403);
});

test('the app server checks the host and the site before any route, however the address is written', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'goaal-app-'));
  const server = createServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;
  const goals = await openOwnGoals(directory);
  server.on('request', createAppHandler({ goals, distDirectory: directory, port }));
  t.after(async () => { server.closeAllConnections(); server.close(); goals.close(); await rm(directory, { recursive: true, force: true }); });
  // Sent as they are: fetch would tidy the address first.
  const status = (path: string, headers: Record<string, string> = {}) => new Promise<number>((resolve, reject) => {
    httpRequest({ port, host: '127.0.0.1', path, headers }, answer => { answer.resume(); resolve(answer.statusCode!); }).on('error', reject).end();
  });
  for (const path of ['/api/workspace', '/x/../api/workspace', '/api/%77orkspace', '//evil.example/api/workspace', 'http://evil.example/api/workspace']) {
    assert.equal(await status(path), 200, path);
    assert.equal(await status(path, { Host: `evil.example:${port}` }), 421, path);
    assert.equal(await status(path, { Origin: 'https://evil.example' }), 403, path);
    assert.equal(await status(path, { Origin: 'https://goaal.app' }), 401, path);
  }
  assert.equal(await status('/api/info', { Origin: 'https://goaal.app' }), 200);
  assert.equal(await status('//'), 400);
});

test('Vite serves only goals, chats and images', () => {
  const route = boardRoutes();
  for (const path of ['/api/workspace', '/api/chats', '/api/goal-history', '/api/attachments', '/api/attachments/x']) assert.ok(hasPath(route, path), path);
  for (const path of ['/api/shares', '/api/settings', '/api/info', '/src/main.ts', '/']) assert.ok(!hasPath(route, path), path);
});
