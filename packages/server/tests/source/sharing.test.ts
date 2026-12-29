// Goals that Goaal 2.0 shared through the hosted relay, and the watcher's sockets: only the code can be given a
// hosted relay that runs here.
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { GoalRepository } from '../../src/models/goal-rules.ts';
import { callGoalTool } from '../../src/tools/goal-tools.ts';
import { openOwnGoals } from '../../src/node/own-goals.ts';
import { createShares, HOSTED_RELAY_URL, startShareWatcher } from '../../src/node/share-sync.ts';
import { relay } from '../program.ts';
import { parseCode } from '../../src/node/share-crypto.ts';

async function computer(t: TestContext, name: string) {
  const directory = await mkdtemp(join(tmpdir(), `goaal-${name}-`));
  const goals = await openOwnGoals(directory);
  t.after(async () => { goals.close(); await rm(directory, { recursive: true, force: true }); });
  const { repository } = goals;
  return { directory, repository, goals, shares: createShares(goals), call: (tool: string, args: Record<string, unknown> = {}) => callGoalTool(repository, tool, args) as Promise<{ tabId: string }> };
}

const titles = async (repository: GoalRepository, tabId: string) => {
  const tab = (await repository.read()).workspace!.tabs.find(item => item.id === tabId);
  // New goals start with template milestones; compare only the tasks the tests add.
  return tab ? (tab.tree.children ?? []).map(node => node.title).filter(title => !title.startsWith('Milestone')).sort() : null;
};

test('a goal on the hosted relay stops syncing, says why, and can be shared again', async t => {
  assert.equal(HOSTED_RELAY_URL, 'https://relay.goaal.app', 'old share codes depend on this address: never change it');
  const saved = process.env.GOAAL_RELAY_URL;
  delete process.env.GOAAL_RELAY_URL;
  t.after(() => { if (saved !== undefined) process.env.GOAAL_RELAY_URL = saved; });
  const hub = await relay(t);
  const [ada, ben, cy] = [await computer(t, 'ada'), await computer(t, 'ben'), await computer(t, 'cy')];
  const goal = await ada.call('create_goal', { title: 'Shared with 2.0' });
  const joined = await ben.shares.join((await ada.shares.share(goal.tabId, hub.url)).code);

  // The same folders, opened by a Goaal for which that relay is the hosted one.
  const now = ({ goals }: { goals: Parameters<typeof createShares>[0] }) => createShares(goals, { hostedRelay: hub.url });
  const [host, member, other] = [now(ada), now(ben), now(cy)];
  const { shares: [share], relay: usual } = await host.status();
  assert.equal(usual, null, 'the relay of the last share is not offered again');
  assert.match(share!.error!, /stop sharing, then share it through your own relay/);
  assert.match((await member.status()).shares[0]!.error!, /The host can share it again/);
  assert.deepEqual(await host.connections(), []);
  await ada.call('add_task', { tabId: goal.tabId, title: 'Stays here' });
  assert.deepEqual(await host.sync(), { synced: 0 });
  await assert.rejects(host.members(goal.tabId), /does not sync anymore/);
  // Its codes leave the address out, as those of 2.0 did.
  await assert.rejects(other.join(share!.code), /Ask the host to share it again/);
  assert.throws(() => parseCode(share!.code), /relay/i);

  await member.leave(joined.tabId);
  assert.ok(await titles(ben.repository, joined.tabId), 'Ben keeps his copy');
  assert.deepEqual(await host.stop(goal.tabId), { tabId: goal.tabId, stopped: true });
  assert.deepEqual((await host.status()).shares, []);
  await assert.rejects(host.share(goal.tabId), /needs your own relay/);
});

test('a share on the hosted relay can be ended when that relay does not answer', async t => {
  const hub = await relay(t);
  const ada = await computer(t, 'ada');
  const goal = await ada.call('create_goal', { title: 'Closed' });
  await ada.shares.share(goal.tabId, hub.url);
  const closed = (async () => Response.json({ success: false, errors: 'no' }, { status: 403 })) as typeof fetch;
  await assert.rejects(createShares(ada.goals, { fetch: closed }).stop(goal.tabId));
  assert.equal((await createShares(ada.goals, { fetch: closed, hostedRelay: hub.url }).stop(goal.tabId)).stopped, true);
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
