import { test } from 'node:test';
import type { TestContext } from 'node:test';
import type { AddressInfo } from 'node:net';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createWorkspaceRepository } from '../src/models/workspace-repository.ts';
import type { WorkspaceRepository } from '../src/models/workspace-repository.ts';
import { callGoalTool } from '../src/tools/goal-tools.ts';
import { callAttachmentTool } from '../src/tools/attachment-tools.ts';
import { createShares, DEFAULT_RELAY_URL, startShareWatcher } from '../src/local/share-sync.ts';
import { startRelay } from '../src/local/relay.ts';
import { encryptName, generateKey, makeCode, makeLink, parseCode, parseLink } from '../src/local/share-crypto.ts';
import { createSettings } from '../src/local/settings.ts';

const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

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

test('two people share one goal: edits merge both ways and the host sees who joined', async t => {
  const hub = await relay(t);
  const ada = await computer(t, 'ada');
  const ben = await computer(t, 'ben');
  const goal = await ada.call('create_goal', { title: 'Launch together' });
  await ada.call('create_goal', { title: 'Private goal' });
  await ada.call('add_task', { tabId: goal.tabId, title: 'Write plan' });

  const shared = await ada.shares.share(goal.tabId, hub.url);
  assert.equal(shared.role, 'host');
  assert.match(shared.code, /^GOAAL-/);
  assert.equal(parseCode(shared.code).relay, hub.url);
  assert.deepEqual((await ada.shares.status()).shares[0].members, { joined: 0, online: 0 });

  const joined = await ben.shares.join(shared.code);
  assert.deepEqual(await titles(ben.repository, joined.tabId), ['Write plan']);
  assert.equal((await ben.repository.read()).workspace!.tabs.length, 1, 'only the shared goal reaches Ben');
  assert.deepEqual((await ada.shares.status()).shares[0].members, { joined: 1, online: 1 });

  // Both edit the same goal before syncing; both tasks survive.
  const root = (await ada.repository.read()).workspace!.tabs.find(tab => tab.id === goal.tabId)!.tree;
  assert.equal(root.shortId, (await ben.repository.read()).workspace!.tabs[0].tree.shortId);
  const add = async (repository: WorkspaceRepository, title: string) =>
    (await callGoalTool(repository, 'add_task', { parentId: root.shortId, title }) as { added: { id: string; shortId: string } }).added;
  const [a, b] = await Promise.all([add(ada.repository, 'Ada task'), add(ben.repository, 'Ben task')]);
  assert.match(root.shortId!, /^gl_[a-z]{3}$/);
  assert.equal(a.shortId, `${root.shortId}2`);
  assert.equal(b.shortId, a.shortId, 'offline, both get the same number');
  const image = await callAttachmentTool(ben.repository, 'add_attachment', { targetId: root.shortId, name: 'pixel.png', encoding: 'base64', content: png }) as { attachment: { id: string } };
  await ada.shares.sync();
  await ben.shares.sync();
  await ada.shares.sync();
  assert.deepEqual(await titles(ada.repository, goal.tabId), ['Ada task', 'Ben task', 'Write plan']);
  assert.deepEqual(await titles(ben.repository, joined.tabId), ['Ada task', 'Ben task', 'Write plan']);
  for (const member of [ada, ben]) {
    const { tree } = await callGoalTool(member.repository, 'get_goal_map', { tabId: `${root.shortId}3` });
    const ids = Object.fromEntries(tree.children.map(node => [node.title, node.shortId]));
    assert.deepEqual(ids, { 'Write plan': `${root.shortId}1`, 'Ada task': `${root.shortId}2`, 'Ben task': `${root.shortId}3` }, 'the first to sync keeps its number');
  }
  // Ben may have used the first ID of his task somewhere. It now fits two tasks, so Goaal asks.
  await assert.rejects(callGoalTool(ben.repository, 'toggle_task', { nodeId: a.shortId }), /fits more than one task: .*which is now gl_/);
  // Images travel with the goal and are stored as files on the other computer.
  const adaImage = (await callAttachmentTool(ada.repository, 'get_attachment', { targetId: root.shortId, attachmentId: image.attachment.id })).attachment;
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
  assert.equal((await ben.repository.read()).workspace!.tabs[0].tree.shortId, root.shortId);
  await assert.rejects(ben.shares.join(shared.code), /no longer works|already shared/);
});

test('a member can leave, and the host count drops', async t => {
  const hub = await relay(t);
  const ada = await computer(t, 'ada');
  const ben = await computer(t, 'ben');
  const cy = await computer(t, 'cy');
  const goal = await ada.call('create_goal', { title: 'Team goal' });
  const { code } = await ada.shares.share(goal.tabId, hub.url);
  const benGoal = await ben.shares.join(code);
  await cy.shares.join(code);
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
  const { code } = await ada.shares.share(goal.tabId, hub.url);
  const link = makeLink(hub.url, parseCode(code).shareId, parseCode(code).key);
  const wrongKey = link.replace(/#k=.*/, `#k=${'A'.repeat(43)}`);
  // Relays that check the room proof refuse a wrong key before sending anything; older relays
  // send the goal, which then does not decrypt.
  await assert.rejects(ben.shares.join(wrongKey), /no longer works|Could not decrypt/);
  await assert.rejects(ben.shares.join(link.replace(/#.*/, '')), /complete Goaal share link/);
  await assert.rejects(ben.shares.join(code.slice(0, 40)), /code is incomplete/);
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

test('a share code with the wrong key is refused, and nothing is saved', async t => {
  const hub = await relay(t);
  const ada = await computer(t, 'ada');
  const ben = await computer(t, 'ben');
  const goal = await ada.call('create_goal', { title: 'Locked' });
  const { code } = await ada.shares.share(goal.tabId, hub.url);
  // Another key with a correct check, so it passes the typo check and only the key is wrong.
  const wrongKey = makeCode({ ...parseCode(code), key: generateKey() });
  assert.notEqual(wrongKey, code);
  await assert.rejects(ben.shares.join(wrongKey), /no longer works|Could not decrypt the shared goal/);
  assert.equal((await ben.repository.read()).workspace?.tabs.length ?? 0, 0, 'no goal reaches Ben');
  assert.equal((await ben.shares.status()).shares.length, 0, 'no share is saved');
  if (!process.env.GOAAL_TEST_RELAY_URL) assert.equal((await ada.shares.status()).shares[0].members!.joined, 0, 'a wrong key does not add a member');
  // The right code still works afterwards.
  const joined = await ben.shares.join(code);
  assert.equal(joined.title, 'Locked');
});

test('a share link from an older version of Goaal still joins', async t => {
  const hub = await relay(t);
  const ada = await computer(t, 'ada');
  const ben = await computer(t, 'ben');
  const goal = await ada.call('create_goal', { title: 'Old link' });
  await ada.call('add_task', { tabId: goal.tabId, title: 'Still here' });
  const { code } = await ada.shares.share(goal.tabId, hub.url);
  const { relay: address, shareId, key } = parseCode(code);
  const link = makeLink(address, shareId, key);
  assert.deepEqual(parseLink(link), parseCode(code));
  const joined = await ben.shares.join(link);
  assert.deepEqual(await titles(ben.repository, joined.tabId), ['Still here']);
  assert.match(joined.code, /^GOAAL-/, 'joined goals show a code, not a link');
});

test('the host sees members by the name they set; the relay holds only ciphertext', async t => {
  const hub = await relay(t);
  const ada = await computer(t, 'ada');
  const ben = await computer(t, 'ben');
  const cara = await computer(t, 'cara');
  const goal = await ada.call('create_goal', { title: 'Named team' });
  // Ada's name is never sent: the host is not a member.
  await createSettings(ada.directory).write({ name: 'Ada Host' });
  await createSettings(ben.directory).write({ name: '  Ben\u0007   Okafor  ' });
  assert.equal(await createSettings(ben.directory).name(), 'Ben Okafor', 'names are trimmed and cleaned');
  const { code } = await ada.shares.share(goal.tabId, hub.url);
  const benJoined = await ben.shares.join(code);
  await cara.shares.join(code);

  const list = async () => {
    const { members } = await ada.shares.members(goal.tabId);
    return members && Object.fromEntries(members.map(member => [member.name ?? 'no name', member.memberId]));
  };
  const first = await list();
  if (!first) return t.skip('this relay does not list members');
  assert.deepEqual(Object.keys(first).sort(), ['Ben Okafor', 'no name']);

  // The relay data holds no name in plain text.
  const relayText = async () => hub.directory ? (await Promise.all((await readdir(join(hub.directory, 'shares'))).map(file => readFile(join(hub.directory!, 'shares', file), 'utf8')))).join('') : '';
  if (hub.directory) {
    const stored = await relayText();
    for (const secret of ['Ben Okafor', 'Ben', 'Okafor', 'Ada Host']) assert.ok(!stored.includes(secret), `the relay must not hold "${secret}"`);
    assert.match(stored, /"name":\{"iv":/, 'the relay holds the name as ciphertext');
  }

  // A new name reaches the host on Ben's next sync; a removed name falls back to the member ID.
  await createSettings(ben.directory).write({ name: 'Benny' });
  await ben.shares.sync();
  assert.deepEqual(Object.keys((await list())!).sort(), ['Benny', 'no name']);
  if (hub.directory) assert.ok(!(await relayText()).includes('Benny'));
  await createSettings(ben.directory).write({ name: '' });
  await ben.shares.sync();
  assert.deepEqual((await ada.shares.members(goal.tabId)).members!.map(member => member.name), [null, null]);

  // A name sealed for another member (or with another key) does not decrypt: no name is shown.
  const { shareId, key, relay: address } = parseCode(code);
  const benId = first['Ben Okafor'];
  const caraId = first['no name'];
  const auth = (await ben.shares.connections()).find(item => item.shareId === shareId)!.auth;
  const read = (memberId: string, name: unknown) => fetch(`${address}/v2/share/read`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Goaal ${auth}` },
    body: JSON.stringify({ shareId, memberId, knownVersion: 1, name }),
  });
  assert.equal((await read(caraId, await encryptName(key, shareId, benId, 'Not Cara'))).status, 200);
  assert.equal((await read(benId, await encryptName(generateKey(), shareId, benId, 'Wrong key'))).status, 200);
  assert.deepEqual((await ada.shares.members(goal.tabId)).members!.map(member => member.name), [null, null]);
  // An oversized name is refused.
  assert.equal((await read(benId, { iv: 'AAAAAAAAAAAAAAAA', data: 'A'.repeat(481) })).status, 400);
  assert.ok(benJoined.tabId);
});

test('the host can remove someone: they are told, keep their copy, and their member ID is refused', async t => {
  const hub = await relay(t);
  const ada = await computer(t, 'ada');
  const ben = await computer(t, 'ben');
  const goal = await ada.call('create_goal', { title: 'Small team' });
  const { code } = await ada.shares.share(goal.tabId, hub.url);
  const joined = await ben.shares.join(code);
  const { members } = await ada.shares.members(goal.tabId);
  if (!members) return t.skip('this relay does not list members');
  assert.equal(members.length, 1);
  await assert.rejects(ben.shares.remove(joined.tabId, members[0].memberId), /Only the person who shared/);
  assert.deepEqual(await ada.shares.remove(goal.tabId, members[0].memberId), { tabId: goal.tabId, memberId: members[0].memberId, removed: true });
  assert.equal((await ada.shares.members(goal.tabId)).joined, 0);
  await ben.shares.sync();
  const status = await ben.shares.status();
  assert.equal(status.shares.length, 0);
  assert.match(status.notices[0].reason, /removed you/);
  assert.ok(await titles(ben.repository, joined.tabId), 'Ben keeps his copy');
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

test('profiles stay encrypted, private to each goal and compatible with old member names', async t => {
  const hub = await relay(t);
  const host = await computer(t, 'profile-owner');
  const member = await computer(t, 'profile-guest');
  const first = await host.call('create_goal', { title: 'First profile' });
  const second = await host.call('create_goal', { title: 'Second profile' });
  const one = await host.shares.share(first.tabId, hub.url);
  const two = await host.shares.share(second.tabId, hub.url);
  const agent = { kind: 'agent', name: 'ProfileExample', providerHandle: 'sample-provider' };
  const a = await member.shares.join(one.code, agent);
  const b = await member.shares.join(two.code);
  const entries = (await host.shares.members(first.tabId)).members;
  if (!entries) return t.skip('this relay does not list members');
  assert.equal(entries[0].memberId, a.memberId);
  assert.equal(entries[0].providerHandle, agent.providerHandle);
  const [old] = (await host.shares.members(second.tabId)).members!;
  assert.equal(old.name, null);
  assert.equal(old.kind, undefined);
  if (hub.directory) {
    const folder = join(hub.directory, 'shares');
    const data = (await Promise.all((await readdir(folder)).map(file => readFile(join(folder, file), 'utf8')))).join('');
    assert.ok(!data.includes(agent.name) && !data.includes(agent.providerHandle));
  }
  const name = '🌍'.repeat(60);
  await member.shares.updateProfile(b.tabId, { kind: 'person', name });
  await member.shares.sync();
  const [person] = (await host.shares.members(second.tabId)).members!;
  assert.deepEqual([person.kind, person.memberId, person.name], ['person', old.memberId, name]);
  assert.equal((await host.shares.members(first.tabId)).members![0].providerHandle, agent.providerHandle);
});
