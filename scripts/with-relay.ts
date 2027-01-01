#!/usr/bin/env node
// Runs a command while Goaal's relay (packages/relay) runs on this computer, with empty data:
//
//   node scripts/with-relay.ts node --test 'packages/server/tests/*.test.ts'
//
// The command finds it at GOAAL_TEST_RELAY_URL. A server that wants to hear from the relay when a shared goal changed
// listens on GOAAL_TEST_SERVER_PORT. A relay that is already set there is used as it is.
import { spawn, spawnSync } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const RELAY = resolve(import.meta.dirname, '../packages/relay');
const [command, ...args] = process.argv.slice(2);
if (!command) throw new Error('Give the command to run.');

const run = async (env: NodeJS.ProcessEnv): Promise<number> => {
  const child = spawn(command === 'node' ? process.execPath : command, args, { stdio: 'inherit', env });
  const [code] = await once(child, 'exit') as [number | null];
  return code ?? 1;
};

if (process.env.GOAAL_TEST_RELAY_URL) process.exit(await run(process.env));
if (!existsSync(join(RELAY, 'node_modules/wrangler'))) {
  console.error('The tests share goals through packages/relay. Install it first: npm ci --prefix packages/relay');
  process.exit(1);
}
const data = mkdtempSync(join(tmpdir(), 'goaal-relay-'));

async function freePort(): Promise<number> {
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;
  await new Promise(done => server.close(done));
  return port;
}

async function start(): Promise<{ relay: ChildProcess; url: string; serverPort: number } | null> {
  const [port, serverPort] = [await freePort(), await freePort()];
  const relay = spawn(process.execPath, [join(RELAY, 'scripts/start.mjs'), '--port', String(port), '--data', data], {
    stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, CREATE_LIMIT_PER_HOUR: '1000000', SERVER_URL: `http://127.0.0.1:${serverPort}` },
  });
  let errors = '';
  relay.stderr!.on('data', text => { errors += text; });
  const isUp = await Promise.race([
    new Promise<boolean>(done => relay.stdout!.on('data', text => { if (String(text).includes('relay runs at')) done(true); })),
    once(relay, 'exit').then(() => false),
    new Promise<boolean>(done => setTimeout(done, 60_000, false).unref()),
  ]);
  if (isUp) return { relay, url: `http://127.0.0.1:${port}`, serverPort };
  console.error(`The relay did not start.\n${errors}`);
  await stop(relay);
  return null;
}

async function stop(relay: ChildProcess): Promise<void> {
  if (relay.exitCode !== null || relay.signalCode !== null) return;
  const ended = once(relay, 'exit');
  // On Windows a signal ends only that one process, and not those it started.
  if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(relay.pid), '/T', '/F']);
  else relay.kill('SIGTERM');
  await ended;
}

let code = 1;
try {
  // Another program may take the free port first.
  const started = await start() ?? await start() ?? await start();
  if (started) {
    try { code = await run({ ...process.env, GOAAL_TEST_RELAY_URL: started.url, GOAAL_TEST_SERVER_PORT: String(started.serverPort) }); } finally { await stop(started.relay); }
  }
} finally {
  try { rmSync(data, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } catch (error) { console.error(`Could not delete ${data}: ${(error as Error).message}`); }
}
process.exit(code);
