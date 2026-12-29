import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { goaal, onRelay, relay } from './program.ts';
import type { Goaal } from './program.ts';
import { readFile, stat } from 'node:fs/promises';
import { deriveRoomAuth, encryptName, generateKey, makeCode, makeLink, parseCode, parseLink } from '../src/node/share-crypto.ts';

const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

const computer = (t: TestContext, name: string, env?: Record<string, string>) => goaal(t, { name, env });

const titles = async (who: Goaal, tabId: string) => {
  const tab = (await who.read()).workspace.tabs.find(item => item.id === tabId);
  // New goals start with template milestones; compare only the tasks the tests add.
  return tab ? (tab.tree.children ?? []).map(node => node.title).filter(title => !title.startsWith('Milestone')).sort() : null;
};

// The members of a share, as the relay sends them to its host.
async function listed(host: Goaal, code: string): Promise<string> {
  const { shareId, key, relay: address } = parseCode(code);
  const { hostToken } = JSON.parse(await readFile(host.shares.file, 'utf8')).shares.find((share: { shareId: string }) => share.shareId === shareId);
  const response = await fetch(`${address}/v2/share/members`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'x-host-token': hostToken, Authorization: `Goaal ${await deriveRoomAuth(key, shareId)}` }, body: JSON.stringify({ shareId }),
  });
  return response.text();
}

test('two people share one goal: edits merge both ways and the host sees who joined', async t => {
  const hub = await relay(t);
  const ada = computer(t, 'ada');
  const ben = computer(t, 'ben');
  const goal = await ada.tool('create_goal', { title: 'Launch together' });
  await ada.tool('create_goal', { title: 'Private goal' });
  await ada.tool('add_task', { tabId: goal.tabId, title: 'Write plan' });

  const shared = await ada.shares.share(goal.tabId, hub.url);
  assert.equal(shared.role, 'host');
  assert.match(shared.code, /^GOAAL-/);
  assert.equal(parseCode(shared.code).relay, hub.url);
  assert.deepEqual((await ada.shares.status()).shares[0].members, { joined: 0, online: 0 });

  const joined = await ben.shares.join(shared.code);
  assert.deepEqual(await titles(ben, joined.tabId), ['Write plan']);
  assert.equal((await ben.read()).workspace.tabs.length, 1, 'only the shared goal reaches Ben');
  assert.deepEqual((await ada.shares.status()).shares[0].members, { joined: 1, online: 1 });

  // Both edit the same goal before syncing; both tasks survive.
  const root = (await ada.read()).workspace.tabs.find(tab => tab.id === goal.tabId)!.tree;
  assert.equal(root.shortId, (await ben.read()).workspace.tabs[0].tree.shortId);
  const add = async (who: Goaal, title: string) =>
    (await who.tool<{ added: { id: string; shortId: string } }>('add_task', { parentId: root.shortId, title })).added;
  const [a, b] = await Promise.all([add(ada, 'Ada task'), add(ben, 'Ben task')]);
  assert.match(root.shortId!, /^gl_[a-z]{3}$/);
  assert.equal(a.shortId, `${root.shortId}2`);
  assert.equal(b.shortId, a.shortId, 'offline, both get the same number');
  const image = await ben.tool<{ attachment: { id: string } }>('add_attachment', { targetId: root.shortId, name: 'pixel.png', encoding: 'base64', content: png });
  await ada.shares.sync();
  await ben.shares.sync();
  await ada.shares.sync();
  assert.deepEqual(await titles(ada, goal.tabId), ['Ada task', 'Ben task', 'Write plan']);
  assert.deepEqual(await titles(ben, joined.tabId), ['Ada task', 'Ben task', 'Write plan']);
  for (const member of [ada, ben]) {
    const { tree } = await member.tool<{ tree: { children: { title: string; shortId: string }[] } }>('get_goal_map', { tabId: `${root.shortId}3` });
    const ids = Object.fromEntries(tree.children.map(node => [node.title, node.shortId]));
    assert.deepEqual(ids, { 'Write plan': `${root.shortId}1`, 'Ada task': `${root.shortId}2`, 'Ben task': `${root.shortId}3` }, 'the first to sync keeps its number');
  }
  // Ben may have used the first ID of his task somewhere. It now fits two tasks, so Goaal asks.
  await assert.rejects(ben.tool('toggle_task', { nodeId: a.shortId }), /fits more than one task: .*which is now gl_/);
  // Images travel with the goal and are stored as files on the other computer.
  const { result: image64 } = await (await ada.mcp()).call('get_attachment', { targetId: root.shortId, attachmentId: image.attachment.id });
  const adaImage = image64!.content.find(part => part.type === 'image') as { data?: string } | undefined;
  assert.equal(adaImage?.data, png);

  // The relay only ever stores ciphertext.
  const stored = await onRelay(ada, shared.code);
  assert.ok(stored.payload.data.length > 100);
  for (const secret of ['Launch together', 'Ben task', 'Write plan', png.slice(0, 40)]) assert.ok(!stored.text.includes(secret));
  if (process.platform !== 'win32') assert.equal((await stat(ada.shares.file)).mode & 0o777, 0o600, 'share keys are private');

  // Only the host can stop sharing; Ben keeps his copy and sees why it stopped.
  await assert.rejects(ben.shares.stop(joined.tabId), /Only the person who shared/);
  await ada.shares.stop(goal.tabId);
  await ben.shares.sync();
  const status = await ben.shares.status();
  assert.equal(status.shares.length, 0);
  assert.match(status.notices[0].reason, /stopped sharing/);
  assert.deepEqual(await titles(ben, joined.tabId), ['Ada task', 'Ben task', 'Write plan']);
  assert.equal((await ben.read()).workspace.tabs[0].tree.shortId, root.shortId);
  await assert.rejects(ben.shares.join(shared.code), /no longer works|already shared/);
});

test('a member can leave, and the host count drops', async t => {
  const hub = await relay(t);
  const ada = computer(t, 'ada');
  const ben = computer(t, 'ben');
  const cy = computer(t, 'cy');
  const goal = await ada.tool('create_goal', { title: 'Team goal' });
  const { code } = await ada.shares.share(goal.tabId, hub.url);
  const benGoal = await ben.shares.join(code);
  await cy.shares.join(code);
  assert.equal((await ada.shares.status()).shares[0]!.members!.joined, 2);
  await assert.rejects(ada.shares.leave(goal.tabId), /Use stop/);
  await ben.shares.leave(benGoal.tabId);
  assert.equal((await ada.shares.status()).shares[0]!.members!.joined, 1);
  assert.ok(await titles(ben, benGoal.tabId), 'Ben keeps his copy after leaving');
});

test('a wrong key, a tampered payload, or an http relay on another host is refused', async t => {
  const hub = await relay(t);
  const ada = computer(t, 'ada');
  const ben = computer(t, 'ben');
  const goal = await ada.tool('create_goal', { title: 'Secret' });
  const { code } = await ada.shares.share(goal.tabId, hub.url);
  const link = makeLink(hub.url, parseCode(code).shareId, parseCode(code).key);
  const wrongKey = link.replace(/#k=.*/, `#k=${'A'.repeat(43)}`);
  // Relays that check the room proof refuse a wrong key before sending anything; older relays
  // send the goal, which then does not decrypt.
  await assert.rejects(ben.shares.join(wrongKey), /no longer works|Could not decrypt/);
  await assert.rejects(ben.shares.join(link.replace(/#.*/, '')), /complete Goaal share link/);
  await assert.rejects(ben.shares.join(code.slice(0, 40)), /code is incomplete/);
  await assert.rejects(ada.shares.share((await ada.tool('create_goal', { title: 'Other' })).tabId, 'http://relay.example.com'), /https/);
});

test('a share needs a relay of your own, and relay.goaal.app is refused', async t => {
  const hub = await relay(t);
  const ada = computer(t, 'ada', { GOAAL_RELAY_URL: '' });
  const goal = await ada.tool('create_goal', { title: 'Needs a relay' });
  await assert.rejects(ada.shares.share(goal.tabId), /needs your own relay/);
  for (const address of ['https://relay.goaal.app', 'https://RELAY.goaal.app/', 'https://relay.goaal.app/x']) {
    await assert.rejects(ada.shares.setRelay(address), /only for goals online/);
    await assert.rejects(ada.shares.share(goal.tabId, address), /only for goals online/);
  }
  assert.equal((await ada.shares.status()).relay, null);
  const theirs = computer(t, 'theirs', { GOAAL_RELAY_URL: 'https://relay.goaal.app' });
  assert.equal((await theirs.shares.status()).relay, null);
  await assert.rejects(ada.shares.setRelay('http://relay.example.com'), /https/);
  assert.equal((await ada.shares.setRelay(hub.url)).relay, hub.url);
  assert.equal((await ada.shares.status()).relay, hub.url);
  assert.equal(parseCode((await ada.shares.share(goal.tabId)).code).relay, hub.url, 'the code holds the relay');
  assert.deepEqual(await ada.shares.setRelay(''), { relay: null });
});

test('a share code with the wrong key is refused, and nothing is saved', async t => {
  const hub = await relay(t);
  const ada = computer(t, 'ada');
  const ben = computer(t, 'ben');
  const goal = await ada.tool('create_goal', { title: 'Locked' });
  const { code } = await ada.shares.share(goal.tabId, hub.url);
  // Another key with a correct check, so it passes the typo check and only the key is wrong.
  const wrongKey = makeCode({ ...parseCode(code), key: generateKey() });
  assert.notEqual(wrongKey, code);
  await assert.rejects(ben.shares.join(wrongKey), /no longer works|Could not decrypt the shared goal/);
  assert.equal((await ben.read()).workspace.tabs.length, 0, 'no goal reaches Ben');
  assert.equal((await ben.shares.status()).shares.length, 0, 'no share is saved');
  assert.equal((await ada.shares.status()).shares[0].members!.joined, 0, 'a wrong key does not add a member');
  // The right code still works afterwards.
  const joined = await ben.shares.join(code);
  assert.equal(joined.title, 'Locked');
});

test('a share link from an older version of Goaal still joins', async t => {
  const hub = await relay(t);
  const ada = computer(t, 'ada');
  const ben = computer(t, 'ben');
  const goal = await ada.tool('create_goal', { title: 'Old link' });
  await ada.tool('add_task', { tabId: goal.tabId, title: 'Still here' });
  const { code } = await ada.shares.share(goal.tabId, hub.url);
  const { relay: address, shareId, key } = parseCode(code);
  const link = makeLink(address, shareId, key);
  assert.deepEqual(parseLink(link), parseCode(code));
  const joined = await ben.shares.join(link);
  assert.deepEqual(await titles(ben, joined.tabId), ['Still here']);
  assert.match(joined.code, /^GOAAL-/, 'joined goals show a code, not a link');
});

test('the host sees members by the name they set; the relay holds only ciphertext', async t => {
  const hub = await relay(t);
  const ada = computer(t, 'ada');
  const ben = computer(t, 'ben');
  const cara = computer(t, 'cara');
  const goal = await ada.tool('create_goal', { title: 'Named team' });
  // Ada's name is never sent: the host is not a member.
  await ada.cli('config', 'set', 'name', 'Ada Host');
  await ben.cli('config', 'set', 'name', '  Ben\u0007   Okafor  ');
  assert.equal((await ben.cli('config', 'get')).name, 'Ben Okafor', 'names are trimmed and cleaned');
  const { code } = await ada.shares.share(goal.tabId, hub.url);
  const benJoined = await ben.shares.join(code);
  await cara.shares.join(code);

  const list = async () => {
    const { members } = await ada.shares.members(goal.tabId);
    return members && Object.fromEntries(members.map(member => [member.name ?? 'no name', member.memberId]));
  };
  const first = await list();
  assert.ok(first, 'the relay lists members');
  assert.deepEqual(Object.keys(first).sort(), ['Ben Okafor', 'no name']);

  // The relay has no name in plain text.
  const stored = await listed(ada, code);
  for (const secret of ['Ben Okafor', 'Ben', 'Okafor', 'Ada Host']) assert.ok(!stored.includes(secret), `the relay must not hold "${secret}"`);
  assert.match(stored, /"name":\{"iv":/, 'the relay holds the name as ciphertext');

  // A new name reaches the host on Ben's next sync; a removed name falls back to the member ID.
  await ben.cli('config', 'set', 'name', 'Benny');
  await ben.shares.sync();
  assert.deepEqual(Object.keys((await list())!).sort(), ['Benny', 'no name']);
  assert.ok(!(await listed(ada, code)).includes('Benny'));
  await ben.cli('config', 'set', 'name', '');
  await ben.shares.sync();
  assert.deepEqual((await ada.shares.members(goal.tabId)).members!.map(member => member.name), [null, null]);

  // A name sealed for another member (or with another key) does not decrypt: no name is shown.
  const { shareId, key, relay: address } = parseCode(code);
  const benId = first['Ben Okafor'];
  const caraId = first['no name'];
  const auth = await deriveRoomAuth(key, shareId);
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
  const ada = computer(t, 'ada');
  const ben = computer(t, 'ben');
  const goal = await ada.tool('create_goal', { title: 'Small team' });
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
  assert.ok(await titles(ben, joined.tabId), 'Ben keeps his copy');
});

test('the background app keeps a shared goal in sync', async t => {
  const hub = await relay(t);
  const ada = computer(t, 'ada');
  const ben = computer(t, 'ben');
  const goal = await ada.tool('create_goal', { title: 'Polled' });
  const { code } = await ada.shares.share(goal.tabId, hub.url);
  const joined = await ben.shares.join(code);
  await Promise.all([ada.url(), ben.url()]);
  await ada.tool('add_task', { tabId: goal.tabId, title: 'From Ada' });
  const deadline = Date.now() + 20000;
  while (!(await titles(ben, joined.tabId))!.includes('From Ada')) {
    assert.ok(Date.now() < deadline, 'Ben gets Ada\'s task without a sync command');
    await new Promise(resolve => setTimeout(resolve, 200));
  }
});

test('profiles stay encrypted, private to each goal and compatible with old member names', async t => {
  const hub = await relay(t);
  const host = computer(t, 'profile-owner');
  const member = computer(t, 'profile-guest');
  const first = await host.tool('create_goal', { title: 'First profile' });
  const second = await host.tool('create_goal', { title: 'Second profile' });
  const one = await host.shares.share(first.tabId, hub.url);
  const two = await host.shares.share(second.tabId, hub.url);
  const agent = { kind: 'agent', name: 'ProfileExample', providerHandle: 'sample-provider' };
  const a = await member.shares.join(one.code, agent);
  const b = await member.shares.join(two.code);
  const entries = (await host.shares.members(first.tabId)).members;
  assert.ok(entries, 'the relay lists members');
  assert.equal(entries[0].memberId, a.memberId);
  assert.equal(entries[0].providerHandle, agent.providerHandle);
  const [old] = (await host.shares.members(second.tabId)).members!;
  assert.equal(old.name, null);
  assert.equal(old.kind, undefined);
  const data = await listed(host, one.code);
  assert.ok(data.includes(a.memberId!) && !data.includes(agent.name) && !data.includes(agent.providerHandle));
  const name = '🌍'.repeat(60);
  await member.shares.updateProfile(b.tabId, { kind: 'person', name });
  await member.shares.sync();
  const [person] = (await host.shares.members(second.tabId)).members!;
  assert.deepEqual([person.kind, person.memberId, person.name], ['person', old.memberId, name]);
  assert.equal((await host.shares.members(first.tabId)).members![0].providerHandle, agent.providerHandle);
});
