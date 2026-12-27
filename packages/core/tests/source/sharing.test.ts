// Sharing with another default relay than the real one, and the watcher's sockets: only the code can
// be given those.
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import type { AddressInfo } from 'node:net';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createWorkspaceRepository } from '../../src/models/workspace-repository.ts';
import type { WorkspaceRepository } from '../../src/models/workspace-repository.ts';
import { callGoalTool } from '../../src/tools/goal-tools.ts';
import { createShares, DEFAULT_RELAY_URL, startShareWatcher } from '../../src/local/share-sync.ts';
import { startRelay } from '../../src/local/relay.ts';
import { makeCode, parseCode } from '../../src/local/share-crypto.ts';

async function computer(t: TestContext, name: string, defaultRelay = '') {
  const directory = await mkdtemp(join(tmpdir(), `goaal-${name}-`));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const repository = createWorkspaceRepository(directory);
  return { directory, repository, shares: createShares(repository, { defaultRelay }), call: (tool: string, args: Record<string, unknown> = {}) => callGoalTool(repository, tool, args) as Promise<{ tabId: string }> };
}

// GOAAL_TEST_RELAY_URL runs these tests against another relay, such as the relay/ service.
async function relay(t: TestContext) {
  if (process.env.GOAAL_TEST_RELAY_URL) return { url: process.env.GOAAL_TEST_RELAY_URL, directory: null };
  const directory = await mkdtemp(join(tmpdir(), 'goaal-relay-'));
  const server = await startRelay({ port: 0, directory });
  t.after(async () => { server.close(); await rm(directory, { recursive: true, force: true }); });
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, directory };
}

const titles = async (repository: WorkspaceRepository, tabId: string) => {
  const tab = (await repository.read()).workspace!.tabs.find(item => item.id === tabId);
  // New goals start with template milestones; compare only the tasks the tests add.
  return tab ? (tab.tree.children ?? []).map(node => node.title).filter(title => !title.startsWith('Milestone')).sort() : null;
};

test('the relay for new shares can be set, and a share needs one', async t => {
  const hub = await relay(t);
  const ada = await computer(t, 'ada');
  const goal = await ada.call('create_goal', { title: 'Needs a relay' });
  const saved = process.env.GOAAL_RELAY_URL;
  delete process.env.GOAAL_RELAY_URL;
  t.after(() => { if (saved !== undefined) process.env.GOAAL_RELAY_URL = saved; });
  await assert.rejects(ada.shares.share(goal.tabId), /No relay is set/);
  await assert.rejects(ada.shares.setRelay('http://relay.example.com'), /https/);
  assert.equal((await ada.shares.setRelay(hub.url)).relay, hub.url);
  assert.equal((await ada.shares.status()).relay, hub.url);
  const { code } = await ada.shares.share(goal.tabId);
  assert.equal(parseCode(code).relay, hub.url, 'with no default relay, the code holds the relay');
  assert.equal((await ada.shares.setRelay('')).relay, null);
});

test('new shares use the default relay, and its codes leave the address out', async t => {
  assert.equal(DEFAULT_RELAY_URL, 'https://relay.goaal.app', 'share codes depend on this address: never change it');
  const hub = await relay(t);
  const saved = process.env.GOAAL_RELAY_URL;
  delete process.env.GOAAL_RELAY_URL;
  t.after(() => { if (saved !== undefined) process.env.GOAAL_RELAY_URL = saved; });
  const ada = await computer(t, 'ada', hub.url);
  const ben = await computer(t, 'ben', hub.url);
  assert.deepEqual(await ada.shares.setRelay(''), { relay: hub.url, default: hub.url });
  const goal = await ada.call('create_goal', { title: 'On the default relay' });
  const { code, relay: used } = await ada.shares.share(goal.tabId);
  assert.equal(used, hub.url);
  const withAddress = makeCode({ relay: hub.url, shareId: parseCode(code, hub.url).shareId, key: parseCode(code, hub.url).key });
  assert.ok(code.length < withAddress.length, 'the code leaves the default relay out');
  assert.equal((await ben.shares.join(code)).role, 'member');
  // A Goaal with another default cannot tell where the share is, and says so.
  const old = await computer(t, 'old');
  await assert.rejects(old.shares.join(code), /relay/i);
});

test('the background watcher keeps a shared goal in sync (by polling on relays without sockets)', async t => {
  const hub = await relay(t);
  const ada = await computer(t, 'ada');
  const ben = await computer(t, 'ben');
  const goal = await ada.call('create_goal', { title: 'Polled' });
  const { code } = await ada.shares.share(goal.tabId, hub.url);
  const joined = await ben.shares.join(code);
  const watchers = [startShareWatcher(ada.shares, { pollMs: 50 }), startShareWatcher(ben.shares, { pollMs: 50 })];
  t.after(() => Promise.all(watchers.map(watcher => watcher.stop())));
  await ada.call('add_task', { tabId: goal.tabId, title: 'From Ada' });
  const deadline = Date.now() + 10000;
  while (!(await titles(ben.repository, joined.tabId))!.includes('From Ada')) {
    assert.ok(Date.now() < deadline, 'Ben gets Ada\'s task by polling');
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  const sockets = await ada.shares.relaySupportsSockets(hub.url) ? 1 : 0;
  assert.deepEqual(watchers.map(watcher => watcher.openSockets().length), [sockets, sockets], 'a socket per share only where the relay supports them');
  // Stop before the folders are deleted (after hooks run in order, and those were added first).
  await Promise.all(watchers.map(watcher => watcher.stop()));
});
