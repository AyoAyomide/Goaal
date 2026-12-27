// Goaal's sharing flow against the Cloudflare relay (packages/relay) running in `wrangler dev`.
// Slow and needs the Worker's own packages, so it runs only when asked:
//   (cd packages/relay && npm install) && GOAAL_WORKER_E2E=1 node --test packages/core/tests/cloudflare-relay.test.ts
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createWorkspaceRepository } from '../../src/models/workspace-repository.ts';
import type { WorkspaceRepository } from '../../src/models/workspace-repository.ts';
import { callGoalTool } from '../../src/tools/goal-tools.ts';
import { createShares, startShareWatcher } from '../../src/local/share-sync.ts';
import { createSettings } from '../../src/local/settings.ts';

const WORKER = resolve(import.meta.dirname, '../../../relay');
const WRANGLER = join(WORKER, 'node_modules/.bin/wrangler');
const enabled = process.env.GOAAL_WORKER_E2E === '1';
const skip = !enabled ? 'set GOAAL_WORKER_E2E=1 to run' : !existsSync(WRANGLER) ? 'run npm install in packages/relay first' : false;

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
  const { port } = server.address() as { port: number };
  await new Promise(done => server.close(done));
  return port;
}

async function startWorker(t: TestContext): Promise<string> {
  const port = await freePort();
  const state = await mkdtemp(join(tmpdir(), 'goaal-worker-'));
  const child = spawn(WRANGLER, ['dev', '--ip', '127.0.0.1', '--port', String(port), '--persist-to', state, '--log-level', 'warn'], {
    cwd: WORKER, env: { ...process.env, CI: '1', WRANGLER_SEND_METRICS: 'false', NO_D1_WARNING: 'true' }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.on('data', chunk => { output += chunk; });
  child.stderr.on('data', chunk => { output += chunk; });
  t.after(async () => {
    child.kill('SIGTERM');
    await new Promise(done => child.once('exit', done));
    await rm(state, { recursive: true, force: true });
  });
  const url = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 60000;
  while (Date.now() < deadline) {
    try {
      const body = await (await fetch(`${url}/v2/status`)).json() as { data?: { sockets?: boolean } };
      if (body.data?.sockets) return url;
    } catch { /* Not up yet. */ }
    if (child.exitCode !== null) break;
    await new Promise(done => setTimeout(done, 250));
  }
  throw new Error(`wrangler dev did not start:\n${output}`);
}

async function computer(t: TestContext, name: string) {
  const directory = await mkdtemp(join(tmpdir(), `goaal-${name}-`));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const repository = createWorkspaceRepository(directory);
  // Counts calls to the relay, to show that nothing polls.
  const calls: string[] = [];
  const counted: typeof fetch = (input, init) => { calls.push(new URL(String(input)).pathname.split('/').slice(2).join('/')); return fetch(input, init); };
  return { directory, repository, calls, shares: createShares(repository, { fetch: counted, defaultRelay: '' }), call: (tool: string, args: Record<string, unknown> = {}) => callGoalTool(repository, tool, args) as Promise<{ tabId: string }> };
}

const titles = async (repository: WorkspaceRepository, tabId: string): Promise<string[]> => {
  const tab = (await repository.read()).workspace!.tabs.find(item => item.id === tabId);
  return (tab?.tree.children ?? []).map(node => node.title);
};

async function until(check: () => Promise<boolean> | boolean, message: string, ms = 10000): Promise<number> {
  const started = Date.now();
  while (!(await check())) {
    assert.ok(Date.now() - started < ms, message);
    await new Promise(done => setTimeout(done, 20));
  }
  return Date.now() - started;
}

test('two Goaal apps sync a shared goal through the Cloudflare relay over sockets, with no polling', { skip, timeout: 120000 }, async t => {
  const url = await startWorker(t);
  const ada = await computer(t, 'ada');
  const ben = await computer(t, 'ben');
  const goal = await ada.call('create_goal', { title: 'Live together' });
  await createSettings(ben.directory).write({ name: 'Ben' });
  const { code } = await ada.shares.share(goal.tabId, url);
  const joined = await ben.shares.join(code);

  // Polling would run every 10 minutes, so anything sooner came from a socket message.
  const slow = { pollMs: 600_000, fallbackMs: 600_000 };
  const adaWatcher = startShareWatcher(ada.shares, slow);
  const benWatcher = startShareWatcher(ben.shares, slow);
  t.after(() => Promise.all([adaWatcher.stop(), benWatcher.stop()]));
  await until(() => adaWatcher.openSockets().length === 1 && benWatcher.openSockets().length === 1, 'both apps open a room socket');
  await Promise.all([adaWatcher.idle(), benWatcher.idle()]);

  // Ada edits; her app pushes the change (as the file watcher would) and Ben's app hears of it.
  const benReadsBefore = ben.calls.filter(call => call === 'share/read').length;
  await ada.call('add_task', { tabId: goal.tabId, title: 'Ada task' });
  await adaWatcher.localChange();
  const tookMs = await until(async () => (await titles(ben.repository, joined.tabId)).includes('Ada task'), 'Ben gets Ada\'s task over the socket', 5000);
  await benWatcher.idle();
  const benReads = ben.calls.filter(call => call === 'share/read').length - benReadsBefore;
  console.log(`Ben received Ada's change in ${tookMs} ms with ${benReads} read(s) after the socket message.`);
  assert.equal(benReads, 1, 'Ben reads once, when told; he does not poll');

  // And back the other way.
  await ben.call('add_task', { tabId: joined.tabId, title: 'Ben task' });
  await benWatcher.localChange();
  await until(async () => (await titles(ada.repository, goal.tabId)).includes('Ben task'), 'Ada gets Ben\'s task over the socket', 5000);

  // The host sees Ben online, removes him, and Ben's app hears of it at once.
  const members = await ada.shares.members(goal.tabId);
  assert.equal(members.joined, 1);
  assert.equal(members.online, 1);
  assert.equal(members.members![0].name, 'Ben', 'the host sees Ben by name');
  // A new name reaches the host on Ben's next local check.
  await createSettings(ben.directory).write({ name: 'Benjamin' });
  await benWatcher.localChange();
  assert.equal((await ada.shares.members(goal.tabId)).members![0].name, 'Benjamin');
  await ada.shares.remove(goal.tabId, members.members![0].memberId);
  const removedMs = await until(async () => (await ben.shares.status()).shares.length === 0, 'Ben\'s app ends the share when removed', 5000);
  console.log(`Ben's app ended the share ${removedMs} ms after the host removed him.`);
  assert.match((await ben.shares.status()).notices[0].reason, /removed you/);
  assert.ok((await titles(ben.repository, joined.tabId)).includes('Ada task'), 'Ben keeps his copy');

  // Stop closes the room for everyone and deletes it.
  const [room] = await ada.shares.connections();
  await ada.shares.stop(goal.tabId);
  await adaWatcher.tick();
  assert.deepEqual(adaWatcher.openSockets(), []);
  const read = await fetch(`${url}/v2/share/read`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Goaal ${room.auth}` },
    body: JSON.stringify({ shareId: room.shareId, memberId: room.memberId, knownVersion: 0 }),
  });
  assert.equal(read.status, 404, 'the share is gone');
  // Stop the apps before wrangler goes away.
  await Promise.all([adaWatcher.stop(), benWatcher.stop()]);
});
