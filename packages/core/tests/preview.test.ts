import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createServer, get } from 'node:http';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { isOlderVersion, startPreview, stopPreview, previewStatus } from '../src/local/preview.ts';

const exec = promisify(execFile);
const cliPath = fileURLToPath(new URL('../../cli/bin/goaal.ts', import.meta.url));

async function fixture(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'goaal preview '));
  const directory = join(root, 'goals');
  const distDirectory = join(root, 'dist');
  await mkdir(distDirectory);
  await writeFile(join(distDirectory, 'index.html'), '<h1>Goaal preview</h1>');
  await writeFile(join(distDirectory, 'app.js'), 'console.log("Goaal");');
  const env = { ...process.env, GOAAL_DATA_DIR: directory, GOAAL_APP_SERVER: '0' };
  const cli = async (...args: string[]) => {
    const result = await exec(process.execPath, [cliPath, ...args], { env, cwd: tmpdir(), timeout: 20000 });
    return result.stdout;
  };
  t.after(async () => {
    await stopPreview({ directory });
    await rm(root, { recursive: true, force: true });
  });
  return { directory, distDirectory, cli };
}

test('background preview serves files, shares CLI/browser edits, reuses one process, and stops', async t => {
  const options = await fixture(t);
  const { directory, cli } = options;
  const [first, second] = await Promise.all([
    startPreview({ ...options, port: 0 }), startPreview({ ...options, port: 0 }),
  ]);
  assert.equal(first.pid, second.pid);
  assert.equal(Number(first.alreadyRunning) + Number(second.alreadyRunning), 1);
  assert.notEqual(first.pid, process.pid);
  const status = JSON.parse(await cli('status'));
  assert.equal(status.running, true);
  assert.equal(status.token, undefined);
  assert.equal(await (await fetch(status.url)).text(), '<h1>Goaal preview</h1>');
  assert.match((await fetch(`${status.url}/app.js`)).headers.get('content-type')!, /javascript/);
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
  assert.equal(JSON.parse(await cli('list')).goals[0].title, 'From the browser');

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
  assert.equal((await previewStatus({ directory })).running, true);

  assert.equal(JSON.parse(await cli('stop')).running, false);
  await assert.rejects(fetch(status.url));
  assert.equal(JSON.parse(await cli('status')).running, false);
  assert.equal(JSON.parse(await cli('list')).goals[0].title, 'From the browser');
  assert.equal(JSON.parse(await cli('stop')).running, false);
  const restarted = await startPreview({ ...options, port: 0 });
  assert.notEqual(restarted.pid, first.pid);
});

test('stale state never stops an unrelated server and can be replaced', async t => {
  const options = await fixture(t);
  const server = createServer((req, res) => res.end('{}'));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  await mkdir(options.directory);
  await writeFile(join(options.directory, 'preview.json'), JSON.stringify({
    pid: process.pid, port: (server.address() as AddressInfo).port, token: 'stale', directory: options.directory,
  }));
  assert.equal((await previewStatus(options)).running, false);
  await stopPreview(options);
  assert.equal((await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}`)).status, 200);
  await writeFile(join(options.directory, 'preview.json'), '{broken');
  assert.equal((await startPreview({ ...options, port: 0 })).running, true);
});

test('preview reports busy ports, missing assets, and invalid CLI ports without starting', async t => {
  const options = await fixture(t);
  const server = createServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  await assert.rejects(startPreview({ ...options, port: (server.address() as AddressInfo).port }), /already in use/);
  assert.equal((await previewStatus(options)).running, false);
  await assert.rejects(startPreview({ ...options, port: 0, distDirectory: join(options.directory, 'missing') }), /preview is missing/);
  for (const value of ['0', '65536', 'bad', '4.5']) {
    await assert.rejects(options.cli('start', '--no-open', '--port', value), /Port must be/);
  }
});

test('starting Goaal after an update replaces an older running copy, at the same address', async t => {
  const options = await fixture(t);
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
  await mkdir(directory, { recursive: true });
  await writeFile(join(directory, 'preview.json'), JSON.stringify({ ...state, token }));

  const started = await startPreview(options);
  assert.equal(started.updated, true);
  assert.equal(started.alreadyRunning, false);
  assert.notEqual(started.pid, process.pid);
  assert.equal(new URL(started.url).port, String(state.port));

  const again = await startPreview(options);
  assert.equal(again.pid, started.pid);
  assert.equal(again.alreadyRunning, true);
  assert.equal(again.updated, false);
});

test('only an older running Goaal is replaced', () => {
  assert.equal(isOlderVersion(undefined, '2.0.0'), true);
  assert.equal(isOlderVersion('1.9.10', '1.10.0'), true);
  assert.equal(isOlderVersion('2.0.0', '2.0.0'), false);
  assert.equal(isOlderVersion('2.1.0', '2.0.0'), false);
});
