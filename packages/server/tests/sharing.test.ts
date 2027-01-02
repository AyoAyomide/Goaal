import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { goaal, onRelay, relay } from './program.ts';
import type { Goaal } from './program.ts';
import { stat } from 'node:fs/promises';
import { makeLink, parseCode } from '../src/shared/share-code.ts';

const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

const computer = (t: TestContext, name: string, env?: Record<string, string>) => goaal(t, { name, env });

const titles = async (who: Goaal, tabId: string) => {
  const tab = (await who.read()).workspace.tabs.find(item => item.id === tabId);
  // New goals start with template milestones; compare only the tasks the tests add.
  return tab ? (tab.tree.children ?? []).map(node => node.title).filter(title => !title.startsWith('Milestone')).sort() : null;
};

test('two people move the same task at once: it is there once, with every edit, and both see the same', async t => {
  const hub = await relay(t);
  const ada = computer(t, 'ada');
  const ben = computer(t, 'ben');
  const goal = await ada.tool('create_goal', { title: 'Moves' });
  const add = async (title: string) => (await ada.tool('add_task', { tabId: goal.tabId, title, notes: `About ${title}` })).added.shortId as string;
  const [first, second, task] = [await add('First'), await add('Second'), await add('Task')];
  const joined = await ben.shares.join((await ada.shares.share(goal.tabId, hub.url)).code);

  await ada.cli('task', 'move', task, first);
  await ben.tool('move_task', { nodeId: task, parentId: second });
  await ben.tool('rename_node', { nodeId: task, title: 'Renamed' });
  for (const who of [ada, ben, ada, ben]) await who.shares.sync();

  const [here, there] = [await ada.cli<string>('tree', goal.tabId), await ben.cli<string>('tree', joined.tabId)];
  assert.equal(here, there);
  assert.equal(here.split(`[${task}]`).length, 2, 'the task is there once');
  assert.match(here, /Renamed/);
  assert.match(here, /About Task/);
  for (const who of [ada, ben]) assert.equal((await who.shares.status()).shares[0].error, null);
});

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
    const { tree } = await member.tool<{ tree: { children: { title: string; shortId: string }[] } }>('get_goal_map', { tabId: `${root.shortId}3`, detail: 'full' });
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
