import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, get } from 'node:http';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { goaal } from './program.ts';
import { readFile, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

interface Status { running: boolean; pid: number; url: string; token?: string }
function fixture(t: TestContext, env?: Record<string, string>) {
  const one = goaal(t, { name: 'preview', env });
  const start = (...args: string[]) => one.run(['start', '--no-open', ...args]);
  const status = () => one.cli<Status>('status');
  return { ...one, start, status };
}

test('background preview serves files, shares CLI/browser edits, reuses one process, and stops', async t => {
  const options = fixture(t);
  const { directory, cli } = options;
  const both = await Promise.all([options.start(), options.start()]);
  for (const { code, err } of both) assert.equal(code, 0, err);
  assert.equal(both.filter(({ out }) => out.includes('is already running')).length, 1);
  const status = await options.status();
  assert.equal(status.running, true);
  assert.equal(status.token, undefined);
  const page = await (await fetch(status.url)).text();
  assert.match(page, /id="app"/);
  const script = /src="\.?\/?([^"]+\.js)"/.exec(page)![1];
  assert.match((await fetch(`${status.url}/${script}`)).headers.get('content-type')!, /javascript/);
  assert.equal((await fetch(`${status.url}/missing.js`)).status, 404);
  assert.equal((await fetch(`${status.url}/preview.json`)).status, 404);

  await cli('goal', 'create', 'From the terminal');
  const saved = await (await fetch(`${status.url}/api/workspace`)).json();
  assert.equal(saved.workspace.tabs[0].tree.title, 'From the terminal');
  saved.workspace.tabs[0].tree.title = 'From the browser';
  const update = await fetch(`${status.url}/api/workspace`, {
    method: 'PUT', headers: { 'Content-Type': 'application/json', Origin: status.url }, body: JSON.stringify(saved),
  });
  assert.equal(update.status, 200);
  assert.equal((await cli('list')).goals[0].title, 'From the browser');

  const state = JSON.parse(await readFile(join(directory, 'preview.json'), 'utf8'));
  if (process.platform !== 'win32') assert.equal((await stat(join(directory, 'preview.json'))).mode & 0o777, 0o600);
  assert.equal((await fetch(`${status.url}/api/goaal/stop`, { method: 'POST' })).status, 403);
  assert.equal((await fetch(`${status.url}/api/goaal/stop`, {
    method: 'POST', headers: { Authorization: `Bearer ${state.token}`, Origin: 'https://untrusted.example' },
  })).status, 403);
  const rejectedHost = await new Promise((resolve, reject) => {
    get(status.url, { headers: { Host: 'untrusted.example' } }, response => {
      response.resume();
      resolve(response.statusCode);
    }).on('error', reject);
  });
  assert.equal(rejectedHost, 421);
  assert.equal((await options.status()).running, true);

  assert.equal((await cli('stop')).running, false);
  await assert.rejects(fetch(status.url));
  assert.equal((await cli('status')).running, false);
  assert.equal((await cli('list')).goals[0].title, 'From the browser');
  assert.equal((await cli('stop')).running, false);
  await options.start();
  assert.notEqual((await options.status()).pid, status.pid);
});

test('stale state never stops an unrelated server and can be replaced', async t => {
  const options = fixture(t);
  const server = createServer((req, res) => res.end('{}'));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  await writeFile(join(options.directory, 'preview.json'), JSON.stringify({
    pid: process.pid, port: (server.address() as AddressInfo).port, token: 'stale', directory: options.directory,
  }));
  assert.equal((await options.status()).running, false);
  await options.run(['stop']);
  assert.equal((await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}`)).status, 200);
  await writeFile(join(options.directory, 'preview.json'), '{broken');
  assert.equal((await options.start()).code, 0);
  assert.equal((await options.status()).running, true);
});

test('busy ports and invalid ports are reported without starting', async t => {
  const options = fixture(t);
  const server = createServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  const busy = await options.start('--port', String((server.address() as AddressInfo).port));
  assert.equal(busy.code, 1);
  assert.match(busy.err, /already in use/);
  assert.equal((await options.status()).running, false);
  for (const value of ['0', '65536', 'bad', '4.5']) {
    await assert.rejects(options.cli('start', '--no-open', '--port', value), /Port must be/);
  }
});

test('starting Goaal after an update replaces an older running copy, at the same address', async t => {
  const options = fixture(t);
  // No port is asked for, so the running copy's is used.
  options.env.GOAAL_APP_PORT = undefined!;
  const { directory } = options;
  // A stand-in for 1.4.0, whose worker reports no version.
  const token = 'old-worker';
  let state: { pid: number; port: number; directory: string; startedAt: string };
  const old = createServer((req, res) => {
    if (req.headers.authorization !== `Bearer ${token}`) { res.writeHead(403).end(); return; }
    if (req.url === '/api/goaal/stop') res.end('{}', () => { old.close(); old.closeAllConnections(); });
    else res.end(JSON.stringify({ app: 'goaal', ...state }));
  });
  old.listen(0, '127.0.0.1');
  await once(old, 'listening');
  t.after(() => { old.close(); });
  state = { pid: process.pid, port: (old.address() as AddressInfo).port, directory, startedAt: new Date().toISOString() };
  await writeFile(join(directory, 'preview.json'), JSON.stringify({ ...state, token }));

  const started = await options.start();
  assert.equal(started.code, 0, started.err);
  assert.match(started.out, /An older Goaal was still running\. This version replaced it\./);
  const now = await options.status();
  assert.notEqual(now.pid, process.pid);
  assert.equal(new URL(now.url).port, String(state.port));

  assert.match((await options.start()).out, /is already running/);
  assert.equal((await options.status()).pid, now.pid);
});
