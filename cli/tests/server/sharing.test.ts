import { test } from 'node:test';
import type { TestContext } from 'node:test';
import type { AddressInfo } from 'node:net';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createWorkspaceRepository } from '../../server/workspace-repository.ts';
import type { WorkspaceRepository } from '../../server/workspace-repository.ts';
import { callGoalTool } from '../../server/goal-tools.ts';
import { callAttachmentTool } from '../../server/attachment-tools.ts';
import { createShares } from '../../server/share-sync.ts';
import { startRelay } from '../../server/relay.ts';
import { parseLink } from '../../server/share-crypto.ts';

const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

async function computer(t: TestContext, name: string) {
  const directory = await mkdtemp(join(tmpdir(), `goaal-${name}-`));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const repository = createWorkspaceRepository(directory);
  return { directory, repository, shares: createShares(repository), call: (tool: string, args: Record<string, unknown> = {}) => callGoalTool(repository, tool, args) as Promise<{ tabId: string }> };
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

test('two people share one goal: edits merge both ways and the host sees who joined', async t => {
  const hub = await relay(t);
  const ada = await computer(t, 'ada');
  const ben = await computer(t, 'ben');
  const goal = await ada.call('create_goal', { title: 'Launch together' });
  await ada.call('create_goal', { title: 'Private goal' });
  await ada.call('add_task', { tabId: goal.tabId, title: 'Write plan' });

  const shared = await ada.shares.share(goal.tabId, hub.url);
  assert.equal(shared.role, 'host');
  assert.ok(parseLink(shared.link));
  assert.deepEqual((await ada.shares.status()).shares[0].members, { joined: 0, online: 0 });

  const joined = await ben.shares.join(shared.link);
  assert.deepEqual(await titles(ben.repository, joined.tabId), ['Write plan']);
  assert.equal((await ben.repository.read()).workspace!.tabs.length, 1, 'only the shared goal reaches Ben');
  assert.deepEqual((await ada.shares.status()).shares[0].members, { joined: 1, online: 1 });

  // Both edit the same goal before syncing; both tasks survive.
  await ada.call('add_task', { tabId: goal.tabId, title: 'Ada task' });
  await ben.call('add_task', { tabId: joined.tabId, title: 'Ben task' });
  const image = await callAttachmentTool(ben.repository, 'add_attachment', { targetId: joined.tabId, name: 'pixel.png', encoding: 'base64', content: png }) as { attachment: { id: string } };
  await ada.shares.sync();
  await ben.shares.sync();
  await ada.shares.sync();
  assert.deepEqual(await titles(ada.repository, goal.tabId), ['Ada task', 'Ben task', 'Write plan']);
  assert.deepEqual(await titles(ben.repository, joined.tabId), ['Ada task', 'Ben task', 'Write plan']);
  // Images travel with the goal and are stored as files on the other computer.
  const adaImage = (await callAttachmentTool(ada.repository, 'get_attachment', { targetId: goal.tabId, attachmentId: image.attachment.id })).attachment;
  assert.equal(adaImage.content, png);

  // The relay only ever stores ciphertext.
  if (hub.directory) {
    const [file] = await readdir(join(hub.directory, 'shares'));
    const stored = await readFile(join(hub.directory, 'shares', file), 'utf8');
    for (const secret of ['Launch together', 'Ben task', 'Write plan', png.slice(0, 40)]) assert.ok(!stored.includes(secret));
  }
  if (process.platform !== 'win32') assert.equal((await stat(ada.shares.file)).mode & 0o777, 0o600, 'share keys are private');

  // Only the host can stop sharing; Ben keeps his copy and sees why it stopped.
  await assert.rejects(ben.shares.stop(joined.tabId), /Only the person who shared/);
  await ada.shares.stop(goal.tabId);
  await ben.shares.sync();
  const status = await ben.shares.status();
  assert.equal(status.shares.length, 0);
  assert.match(status.notices[0].reason, /stopped sharing/);
  assert.deepEqual(await titles(ben.repository, joined.tabId), ['Ada task', 'Ben task', 'Write plan']);
  await assert.rejects(ben.shares.join(shared.link), /no longer works|already shared/);
});

test('a member can leave, and the host count drops', async t => {
  const hub = await relay(t);
  const ada = await computer(t, 'ada');
  const ben = await computer(t, 'ben');
  const cy = await computer(t, 'cy');
  const goal = await ada.call('create_goal', { title: 'Team goal' });
  const { link } = await ada.shares.share(goal.tabId, hub.url);
  const benGoal = await ben.shares.join(link);
  await cy.shares.join(link);
  assert.equal((await ada.shares.status()).shares[0]!.members!.joined, 2);
  await assert.rejects(ada.shares.leave(goal.tabId), /Use stop/);
  await ben.shares.leave(benGoal.tabId);
  assert.equal((await ada.shares.status()).shares[0]!.members!.joined, 1);
  assert.ok(await titles(ben.repository, benGoal.tabId), 'Ben keeps his copy after leaving');
});

test('a wrong key, a tampered payload, or an http relay on another host is refused', async t => {
  const hub = await relay(t);
  const ada = await computer(t, 'ada');
  const ben = await computer(t, 'ben');
  const goal = await ada.call('create_goal', { title: 'Secret' });
  const { link } = await ada.shares.share(goal.tabId, hub.url);
  const wrongKey = link.replace(/#k=.*/, `#k=${'A'.repeat(43)}`);
  await assert.rejects(ben.shares.join(wrongKey), /Could not decrypt/);
  await assert.rejects(ben.shares.join(link.replace(/#.*/, '')), /complete Goaal share link/);
  await assert.rejects(ada.shares.share((await ada.call('create_goal', { title: 'Other' })).tabId, 'http://relay.example.com'), /https/);
});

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
  const { link } = await ada.shares.share(goal.tabId);
  assert.ok(link.startsWith(`${hub.url}/v2/s/`));
  assert.equal(parseLink(link).relay, hub.url);
  assert.equal((await ada.shares.setRelay('')).relay, null);
});
