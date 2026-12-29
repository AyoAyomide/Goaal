import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { goaal } from './program.ts';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

interface Status { running: boolean; pid: number; url: string; token?: string }
function fixture(t: TestContext, env?: Record<string, string>) {
  const one = goaal(t, { name: 'preview', env });
  const start = (...args: string[]) => one.run(['start', '--no-open', ...args]);
  const status = () => one.cli<Status>('status');
  return { ...one, start, status };
}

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
