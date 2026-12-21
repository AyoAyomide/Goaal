// /api/shares members and remove: the host lists who joined and removes one person;
// a member is refused; a relay that cannot be reached gives a plain message.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createWorkspaceRepository } from '../../server/workspace-repository.ts';
import { callGoalTool } from '../../server/goal-tools.ts';
import { createShares } from '../../server/share-sync.ts';
import { createShareApi } from '../../server/share-api.ts';
import { startRelay } from '../../server/relay.ts';
import { createSettings } from '../../server/settings.ts';

async function relay(t: TestContext) {
  if (process.env.GOAAL_TEST_RELAY_URL) return process.env.GOAAL_TEST_RELAY_URL;
  const directory = await mkdtemp(join(tmpdir(), 'goaal-relay-'));
  const server = await startRelay({ port: 0, directory });
  t.after(async () => { server.close(); await rm(directory, { recursive: true, force: true }); });
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

// One computer: its workspace, its shares, and its /api/shares served over HTTP.
async function computer(t: TestContext, name: string) {
  const directory = await mkdtemp(join(tmpdir(), `goaal-${name}-`));
  const repository = createWorkspaceRepository(directory);
  const handle = createShareApi({ directory });
  const server = createServer((req, res) => { void handle(req, res); });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;
  t.after(async () => { server.closeAllConnections(); server.close(); await rm(directory, { recursive: true, force: true }); });
  const post = async (body: Record<string, unknown>) => {
    const response = await fetch(`http://127.0.0.1:${port}/api/shares`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    return { status: response.status, data: await response.json() };
  };
  const createGoal = async (title: string) => (await callGoalTool(repository, 'create_goal', { title }) as { tabId: string }).tabId;
  return { directory, shares: createShares(repository, { defaultRelay: '' }), post, createGoal };
}

test('the host lists who joined and removes one person; that copy stops syncing', async t => {
  const hub = await relay(t);
  const ada = await computer(t, 'ada');
  const ben = await computer(t, 'ben');
  const tabId = await ada.createGoal('Team goal');
  const { code } = await ada.shares.share(tabId, hub);
  const joined = await ben.shares.join(code);

  const listed = await ada.post({ action: 'members', tabId });
  assert.equal(listed.status, 200);
  assert.equal(listed.data.joined, 1);
  if (!listed.data.members) return t.skip('this relay does not list members');
  assert.equal(listed.data.members.length, 1);
  const [member] = listed.data.members;
  assert.equal(typeof member.memberId, 'string');
  assert.equal(typeof member.online, 'boolean');
  assert.equal(typeof member.joinedAt, 'number');
  assert.equal(member.name, null, 'with no name set, the app shows the member ID');

  // A member cannot list or remove people.
  const refusedList = await ben.post({ action: 'members', tabId: joined.tabId });
  assert.equal(refusedList.status, 400);
  assert.match(refusedList.data.error, /Only the person who shared/);
  const refusedRemove = await ben.post({ action: 'remove', tabId: joined.tabId, memberId: member.memberId });
  assert.equal(refusedRemove.status, 400);
  assert.match(refusedRemove.data.error, /Only the person who shared/);

  // A remove without a member ID is refused before the relay is asked.
  assert.equal((await ada.post({ action: 'remove', tabId })).status, 400);

  const removed = await ada.post({ action: 'remove', tabId, memberId: member.memberId });
  assert.equal(removed.status, 200);
  assert.deepEqual(removed.data, { tabId, memberId: member.memberId, removed: true });
  assert.deepEqual((await ada.post({ action: 'members', tabId })).data.members, []);

  // Ben's copy stops syncing, just like after `goaal share remove`.
  await ben.shares.sync();
  const status = await ben.shares.status();
  assert.equal(status.shares.length, 0);
  assert.match(status.notices[0].reason, /removed you/);
});

test('members of a goal that is not shared, or on a relay that is down, give a plain error', async t => {
  const ada = await computer(t, 'ada');
  const tabId = await ada.createGoal('Alone');
  const notShared = await ada.post({ action: 'members', tabId });
  assert.equal(notShared.status, 400);
  assert.match(notShared.data.error, /not shared/);

  // Share on a live relay, then point the share at a port where nothing listens.
  const hub = await relay(t);
  if (process.env.GOAAL_TEST_RELAY_URL) return;
  await ada.shares.share(tabId, hub);
  const probe = createServer();
  probe.listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const closedPort = (probe.address() as AddressInfo).port;
  probe.close();
  const file = ada.shares.file;
  const saved = JSON.parse(await readFile(file, 'utf8'));
  saved.shares[0].relay = `http://127.0.0.1:${closedPort}`;
  await writeFile(file, JSON.stringify(saved));
  const offline = await ada.post({ action: 'members', tabId });
  assert.equal(offline.status, 400);
  assert.match(offline.data.error, /relay cannot be reached/);
});

test('the members list shows the name a member set, decrypted on the host', async t => {
  const hub = await relay(t);
  const ada = await computer(t, 'ada');
  const ben = await computer(t, 'ben');
  await createSettings(ben.directory).write({ name: 'Ben' });
  const tabId = await ada.createGoal('Named goal');
  const { code } = await ada.shares.share(tabId, hub);
  await ben.shares.join(code);
  const listed = await ada.post({ action: 'members', tabId });
  if (!listed.data.members) return t.skip('this relay does not list members');
  assert.deepEqual(listed.data.members.map((member: { name: string | null }) => member.name), ['Ben']);
  assert.ok(!('iv' in listed.data.members[0]) && typeof listed.data.members[0].name === 'string', 'the app gets plain text, not the blob');
});
