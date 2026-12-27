// /api/shares members and remove: the host lists who joined and removes one person;
// a member is refused; a relay that cannot be reached gives a plain message.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { createWorkspaceRepository } from '../src/models/workspace-repository.ts';
import { callGoalTool } from '../src/tools/goal-tools.ts';
import { createShares } from '../src/local/share-sync.ts';
import { createApi, createEnv } from '../src/local/api.ts';
import createRoutes from '../src/routes/routes.ts';
import { startRelay } from '../src/local/relay.ts';
import { createSettings } from '../src/local/settings.ts';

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
  const handle = createApi(createRoutes(), createEnv(directory));
  const server = createServer((req, res) => { void handle(req, res, { paired: true, trusted: false }); });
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

test('goaal share remove takes a member ID that starts with a dash', async t => {
  const hub = await relay(t);
  const ada = await computer(t, 'ada');
  const ben = await computer(t, 'ben');
  const tabId = await ada.createGoal('Team goal');
  const { code } = await ada.shares.share(tabId, hub);
  await ben.shares.join(code);
  const joined = JSON.parse(await readFile(ben.shares.file, 'utf8'));
  await ada.shares.remove(tabId, joined.shares[0].memberId);
  const cli = fileURLToPath(new URL('../../cli/bin/goaal.ts', import.meta.url));
  const goaal = (...args: string[]) => promisify(execFile)(process.execPath, [cli, ...args], { env: { ...process.env, GOAAL_DATA_DIR: ada.directory } });
  const rest = 'bcdefghijklmnopqrstuv';
  // -V and -h are also options, and --port takes a value.
  for (const [memberId, ...args] of [[`-xy${rest}`], [`-V_${rest}`, tabId], [`-hy${rest}`, '--data-dir', ada.directory], [`--p${rest}`, tabId], [`-y-${rest}`, '--separator'], [`ab-${rest}`]]) {
    // Ben joins again, with this ID.
    joined.shares[0].memberId = memberId;
    await writeFile(ben.shares.file, JSON.stringify(joined));
    await ben.shares.sync();
    const { members } = await ada.shares.members(tabId);
    if (!members) return t.skip('this relay does not list members');
    assert.deepEqual(members.map(member => member.memberId), [memberId]);
    const { stdout } = await goaal('share', 'remove', ...(args[0] === '--separator' ? ['--', memberId] : [memberId, ...args]));
    assert.deepEqual(JSON.parse(stdout), { tabId, memberId, removed: true });
    assert.deepEqual((await ada.shares.members(tabId)).members, []);
  }
  await assert.rejects(goaal('share', 'remove', '--nope'), /unknown option '--nope'/);
  assert.match((await goaal('share', 'remove', '--help')).stdout, /<memberId> \[goalId\]/);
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

test('people and agents can share a name, edit their own profile and keep the same member ID', async t => {
  const hub = await relay(t);
  const host = await computer(t, 'profile-host');
  const person = await computer(t, 'profile-person');
  const agent = await computer(t, 'profile-agent');
  const tabId = await host.createGoal('Profiles');
  const { code } = await host.shares.share(tabId, hub);
  const join = (profile: unknown) => agent.post({ action: 'join', code, profile });
  for (const invalid of [null, {}, { kind: 'person', name: '   ' }, { kind: 'agent', name: 'Max' },
    { kind: 'agent', name: 'Max', providerHandle: 'bad handle' }, { kind: 'unknown', name: 'Max' }]) {
    assert.equal((await join(invalid)).status, 400);
  }
  assert.equal((await host.shares.members(tabId)).joined, 0);
  const sam = await person.post({ action: 'join', code, profile: { kind: 'person', name: '  Sam  ' } });
  const bot = await join({ kind: 'agent', name: 'Sam', providerHandle: '@Codex' });
  assert.equal(sam.status, 200);
  assert.equal(bot.status, 200);
  assert.notEqual(sam.data.memberId, bot.data.memberId);
  const list = async () => (await host.shares.members(tabId)).members;
  const members = await list();
  if (!members) return t.skip('this relay does not list members');
  const user = members.find(m => m.memberId === sam.data.memberId)!;
  const ai = members.find(m => m.memberId === bot.data.memberId)!;
  assert.deepEqual([user.name, user.kind, user.providerHandle], ['Sam', 'person', undefined]);
  assert.deepEqual([ai.name, ai.kind, ai.providerHandle], ['Sam', 'agent', 'codex']);
  const profile = { kind: 'agent', name: 'Sam', providerHandle: 'claude' };
  assert.equal((await host.post({ action: 'profile', tabId, profile })).status, 400);
  assert.equal((await agent.post({ action: 'profile', tabId: bot.data.tabId, profile: { ...profile, name: '' } })).status, 400);
  // Profile updates must not advance the saved goal version or drop pending edits.
  await callGoalTool(createWorkspaceRepository(host.directory), 'add_task', { tabId, title: 'While editing' });
  await host.shares.sync();
  const update = await agent.post({ action: 'profile', tabId: bot.data.tabId, memberId: user.memberId, profile });
  assert.equal(update.status, 200);
  assert.equal(update.data.memberId, ai.memberId);
  assert.deepEqual(update.data.profile, profile);
  await createSettings(agent.directory).write({ name: 'Computer name' });
  const restarted = createShares(createWorkspaceRepository(agent.directory));
  await restarted.sync();
  const [saved] = (await restarted.status()).shares;
  assert.deepEqual(saved.profile, profile);
  assert.equal(saved.memberId, ai.memberId);
  const tree = (await callGoalTool(createWorkspaceRepository(agent.directory), 'get_goal_map', { tabId: saved.tabId })).tree;
  assert.ok(tree.children.some(child => child.title === 'While editing'));
  assert.ok(!JSON.stringify(tree).includes('claude'));
  const updated = (await list())!;
  assert.equal(updated.find(m => m.memberId === ai.memberId)?.providerHandle, 'claude');
  assert.equal(updated.find(m => m.memberId === user.memberId)?.kind, 'person');
  await restarted.updateProfile(saved.tabId, { kind: 'person', name: 'Sam Rivera' });
  const changed = (await list())!.find(m => m.memberId === ai.memberId)!;
  assert.deepEqual([changed.name, changed.kind, changed.providerHandle], ['Sam Rivera', 'person', undefined]);
});
