// The same tests of guests on Node.js (tests/source/one-server.test.ts) and on Cloudflare's runtime
// (tests/cloudflare/one-server.test.ts): people who use Goaal without a sign-in.
import assert from 'node:assert/strict';
import { hashToken } from '../src/helpers/@accessToken.ts';
import type { ToolAnswer } from '../src/models/shard.ts';
import type { Who } from '../src/models/sqlite/control-tables.ts';
import { identityOf, image, imageRecord, SITE, tokenFor } from './goal-suite.ts';
import type { SignInServer } from './goal-suite.ts';

export interface GuestServer extends SignInServer {
  toolWith(who: Who, name: string, args?: Record<string, unknown>): Promise<ToolAnswer>;
  // `name`: control or shard_0. Others have rows there too.
  database(name: string, text: string): Promise<any[]>;
  fileNames(workspaceId: string): Promise<string[]>;
  removeGuests(): Promise<void>;
}

const DAY = 24 * 60 * 60 * 1000;
export const goal = (id: string, title = id, children: object[] = []) => ({ id: `tab_${id}`, tree: { id: `node_${id}`, title, children } });
const newAddress = (): string => `10.${[1, 2, 3].map(() => crypto.getRandomValues(new Uint8Array(1))[0]).join('.')}`;
const start = (server: GuestServer, address: string) => server.call(null, 'POST', 'guest', undefined, { 'CF-Connecting-IP': address });

export async function guestOf(server: GuestServer) {
  const { status, body: { token, expiresAt } } = await start(server, newAddress());
  assert.equal(status, 200);
  const hash = hashToken(token);
  const [{ id, workspaceId, shardId }] = await server.database('control', `SELECT users.id, workspaces.id AS workspaceId, shard_id AS shardId FROM access_tokens
    JOIN users ON users.id = access_tokens.user_id JOIN members ON members.user_id = users.id JOIN workspaces ON workspaces.id = members.workspace_id WHERE token_hash = '${hash}'`);
  return {
    token, expiresAt, workspaceId, shardId: shardId as string,
    api: (method: string, path: string, body?: unknown, headers?: Record<string, string>) => server.call(token, method, path, body, headers),
    // An agent that got the guest's access.
    async tool(name: string, args?: Record<string, unknown>) {
      const { result, error } = await server.toolWith({ tokenHash: hash }, name, args);
      if (error !== undefined) throw new Error(error);
      return JSON.parse(result!);
    },
    save: (revision: number, ...tabs: object[]) => server.call(token, 'PUT', 'workspace', { revision, workspace: { tabs } }),
    rows: async () => (await Promise.all(['shard_workspaces', 'goals', 'tasks', 'versions', 'files', 'attachments', 'work', 'messages'].map(table => server.database(shardId, `SELECT 1 FROM ${table} WHERE workspace_id = '${workspaceId}'`)))).map(rows => rows.length),
    // How long the goals stay, in days.
    async daysLeft(): Promise<number> { return ((await server.database('control', `SELECT expires_at AS end FROM users WHERE id = '${id}'`))[0].end - Date.now()) / DAY; },
    waitDays: (days: number) => server.database('control', `UPDATE users SET expires_at = expires_at - ${days * DAY} WHERE id = '${id}'`),
    isKnown: async () => (await server.database('control', `SELECT 1 FROM users WHERE id = '${id}' UNION ALL SELECT 1 FROM workspaces WHERE id = '${workspaceId}'`)).length > 0,
  };
}
export async function newUser(server: GuestServer) {
  const user = `user_${crypto.randomUUID()}`;
  const token = await tokenFor(server, user);
  return { user, token, api: (method: string, path: string, body?: unknown, headers?: Record<string, string>) => server.call(token, method, path, body, headers) };
}
type Asks = { api: (method: string, path: string, body?: unknown, headers?: Record<string, string>) => Promise<{ status: number; body: any }> };
const titles = async ({ api }: Asks, workspaceId?: string) => (await api('GET', 'workspace', undefined, workspaceId ? { 'Goaal-Workspace': workspaceId } : {})).body.workspace?.tabs.map((tab: any) => tab.tree.title) ?? [];
const refused = (status: number) => (error: Error & { status?: number }) => error.status === status || /ended/.test(error.message);

export const guestTests: Record<string, (server: GuestServer) => Promise<void>> = {
  async 'a guest saves a goal, and an agent with their access changes it'(server) {
    const sam = await guestOf(server);
    assert.match(sam.token, /^goaal_[\w-]{43}$/);
    assert.equal((await sam.save(0, goal('a', 'Trip', [{ id: 'node_x', title: 'Pack' }]))).status, 200);
    await sam.tool('rename_node', { nodeId: 'node_x', title: 'Pack light' });
    const { claim } = await sam.tool('claim_task', { taskId: 'node_x', providerHandle: 'claude', agentName: 'max' });
    assert.ok(claim.id);
    assert.equal((await sam.api('GET', 'workspace')).body.workspace.tabs[0].tree.children[0].title, 'Pack light');
    assert.equal((await sam.api('GET', 'work?goalId=tab_a')).body.work.length, 1);
    assert.deepEqual((await sam.api('GET', 'account')).body, { guest: true, expiresAt: sam.expiresAt, workspaces: [{ id: sam.workspaceId, name: '', role: 'owner' }] });
    // Only the hash of the token is stored.
    assert.ok(!JSON.stringify(await server.database('control', 'SELECT * FROM access_tokens')).includes(sam.token));
  },

  async 'guests can not reach the goals of each other, or of someone who signed in'(server) {
    const [ann, ben, cat] = [await guestOf(server), await guestOf(server), await newUser(server)];
    await ann.save(0, goal('a', 'Secret'));
    const sha256 = (await ann.api('POST', 'attachments', image())).body.sha256;
    for (const other of [ben, cat]) {
      assert.deepEqual(await titles(other), []);
      assert.equal((await other.api('GET', `attachments/${sha256}`)).status, 404);
      // Also when they know the ID.
      for (const [method, path] of [['GET', 'workspace'], ['PUT', 'workspace'], ['GET', 'goal-history?goalId=tab_a'], ['GET', 'chats?goalId=tab_a']] as const) {
        assert.equal((await other.api(method, path, method === 'PUT' ? { revision: 1, workspace: { tabs: [goal('b')] } } : undefined, { 'Goaal-Workspace': ann.workspaceId })).status, 404, path);
      }
    }
    assert.deepEqual(await titles(ann), ['Secret']);
    const wrong = [`${ann.token}x`, ann.token.slice(0, -1), 'goaal_', hashToken(ann.token), `goaal_${hashToken(ann.token)}`];
    for (const token of wrong) assert.equal((await server.call(token, 'GET', 'workspace')).status, 401, token);
  },

  async 'the end date moves when the guest or their agent does something, at most once a day'(server) {
    const sam = await guestOf(server);
    const isFull = async () => { const days = await sam.daysLeft(); return days > 7.99 && days <= 8; };
    assert.ok(await isFull());
    assert.ok(Math.abs(Date.parse(sam.expiresAt) - Date.now() - 8 * DAY) < 60_000);
    await sam.waitDays(0.5);
    await sam.api('GET', 'workspace');
    assert.ok(Math.abs(await sam.daysLeft() - 7.5) < 0.01, 'not twice in one day');
    await sam.waitDays(1);
    await sam.api('GET', 'workspace');
    assert.ok(await isFull(), 'the guest');
    await sam.waitDays(7.9);
    await sam.tool('list_goals');
    assert.ok(await isFull(), 'the agent');
  },

  async 'old guests are gone with everything they had, and others stay'(server) {
    const [old, active] = [await guestOf(server), await guestOf(server)];
    const user = await newUser(server);
    await user.api('PUT', 'workspace', { revision: 0, workspace: { tabs: [goal('u', 'Signed in')] } });
    for (const guest of [old, active]) {
      const { body: { sha256 } } = await guest.api('POST', 'attachments', image());
      await guest.save(0, { id: 'tab_a', tree: { id: 'node_a', title: 'Trip', attachments: [imageRecord(sha256)], children: [{ id: 'node_x', title: 'Pack' }] } });
      await guest.tool('goaal_chat_create_thread', { taskId: 'node_x', userId: 'me', request: 'Help', acceptanceCriteria: ['Done'] });
      await guest.tool('rename_goal', { title: 'Trip 2' });
      assert.ok((await guest.rows()).every(count => count > 0));
    }
    await old.waitDays(8);
    // At once, also before anything is removed.
    for (const path of ['workspace', 'account']) {
      const { status, body } = await old.api('GET', path);
      assert.deepEqual([status, /has ended/.test(body.error)], [401, true]);
    }
    await assert.rejects(old.tool('list_goals'), refused(401));
    assert.ok(await old.isKnown());

    await server.removeGuests();
    assert.ok(!await old.isKnown());
    assert.ok((await old.rows()).every(count => count === 0));
    assert.deepEqual(await server.fileNames(old.workspaceId), []);
    assert.equal((await old.api('GET', 'workspace')).status, 401);
    assert.deepEqual(await titles(active), ['Trip 2']);
    assert.equal((await server.fileNames(active.workspaceId)).length, 1);
    assert.deepEqual(await titles(user), ['Signed in']);
  },

  async 'a guest can delete everything at once, and only their own'(server) {
    const [sam, other, user] = [await guestOf(server), await guestOf(server), await newUser(server)];
    await user.api('PUT', 'workspace', { revision: 0, workspace: { tabs: [goal('u', 'Signed in')] } });
    for (const guest of [sam, other]) {
      const { body: { sha256 } } = await guest.api('POST', 'attachments', image());
      await guest.save(0, { id: 'tab_a', tree: { id: 'node_a', title: 'Trip', attachments: [imageRecord(sha256)], children: [{ id: 'node_x', title: 'Pack' }] } });
      await guest.tool('goaal_chat_create_thread', { taskId: 'node_x', userId: 'me', request: 'Help', acceptanceCriteria: ['Done'] });
      await guest.tool('rename_goal', { title: 'Trip 2' });
    }
    assert.equal((await server.call(null, 'DELETE', 'account')).status, 401);
    assert.equal((await user.api('DELETE', 'account')).status, 403);
    const { status, body } = await sam.api('DELETE', 'account');
    assert.deepEqual([status, body], [200, { deleted: true }]);
    assert.ok(!await sam.isKnown());
    assert.ok((await sam.rows()).every(count => count === 0));
    assert.deepEqual(await server.fileNames(sam.workspaceId), []);
    for (const [method, path] of [['GET', 'workspace'], ['DELETE', 'account']] as const) assert.equal((await sam.api(method, path)).status, 401);
    await assert.rejects(sam.tool('list_goals'), refused(401));
    assert.deepEqual([await titles(other), await titles(user)], [['Trip 2'], ['Signed in']]);
    assert.equal((await server.fileNames(other.workspaceId)).length, 1);
    assert.match((await server.call(null, 'OPTIONS', 'account', undefined, { Origin: SITE })).headers.get('access-control-allow-methods')!, /DELETE/);
  },

  async 'a removal that stopped halfway is finished the next time'(server) {
    const [first, second] = [await guestOf(server), await guestOf(server)];
    for (const guest of [first, second]) { await guest.save(0, goal('a')); await guest.waitDays(8); }
    // Closed, and one of them is cleared in its shard already.
    await server.database('control', `UPDATE users SET status = 'deleting' WHERE id IN (SELECT user_id FROM members WHERE workspace_id IN ('${first.workspaceId}', '${second.workspaceId}'))`);
    await server.database('control', `UPDATE workspaces SET status = 'deleting' WHERE id = '${first.workspaceId}'`);
    for (const shard of await server.database('control', 'SELECT id FROM shards')) await server.database(shard.id, `DELETE FROM goals WHERE workspace_id = '${first.workspaceId}'`);
    await server.removeGuests();
    for (const guest of [first, second]) assert.deepEqual([await guest.isKnown(), (await guest.rows()).every(count => count === 0)], [false, true]);
  },

  async 'a guest who signs up keeps everything, in the same place'(server) {
    const [guest, user] = [await guestOf(server), await newUser(server)];
    const { body: { sha256 } } = await guest.api('POST', 'attachments', image());
    await guest.save(0, goal('a', 'Trip'));
    const keep = () => user.api('POST', 'guest/keep', { token: guest.token });
    assert.deepEqual([(await keep()).body, await titles(user)], [{ kept: true }, ['Trip']]);
    assert.equal((await user.api('GET', `attachments/${sha256}`)).status, 200);
    assert.deepEqual((await user.api('GET', 'account')).body, { guest: false, expiresAt: null, workspaces: [{ id: guest.workspaceId, name: '', role: 'owner' }] });
    // The guest's token is over, and asking again is fine: the first answer can get lost.
    assert.equal((await guest.api('GET', 'workspace')).status, 401);
    assert.equal((await keep()).status, 200);
    assert.equal((await (await newUser(server)).api('POST', 'guest/keep', { token: guest.token })).status, 401);
    // They have the limits of a user now, and do not go away.
    assert.equal((await user.api('PUT', 'workspace', { revision: 1, workspace: { tabs: ['a', 'b', 'c', 'd', 'e'].map(id => goal(id)) } })).status, 200);
    await guestOf(server);
    await server.removeGuests();
    assert.equal((await titles(user)).length, 5);
  },

  async 'a guest who signs in to an account finds the goals beside their own'(server) {
    const [guest, user] = [await guestOf(server), await newUser(server)];
    await guest.save(0, goal('a', 'As a guest'));
    await user.api('PUT', 'workspace', { revision: 0, workspace: { tabs: [goal('a', 'My own')] } });
    const own = (await user.api('GET', 'account')).body.workspaces[0].id;
    for (let index = 0; index < 2; index++) assert.equal((await user.api('POST', 'guest/keep', { token: guest.token })).status, 200);
    assert.deepEqual((await user.api('GET', 'account')).body.workspaces, [{ id: own, name: '', role: 'owner' }, { id: guest.workspaceId, name: 'Guest goals', role: 'owner' }]);
    assert.deepEqual([await titles(user), await titles(user, guest.workspaceId)], [['My own'], ['As a guest']]);
    const { result } = await server.toolWith(identityOf(user.user), 'list_goals');
    assert.deepEqual(JSON.parse(result!).goals.map((found: { title: string }) => found.title), ['My own']);
    assert.equal((await guest.api('GET', 'workspace')).status, 401);
  },

  async 'a guest who signs in to an account without goals sees their goals at once'(server) {
    // Signed in on a phone before, and saved nothing.
    const [guest, user] = [await guestOf(server), await newUser(server)];
    const [{ id: unused }] = (await user.api('GET', 'account')).body.workspaces;
    await guest.save(0, goal('a', 'Trip'));
    for (let index = 0; index < 2; index++) assert.equal((await user.api('POST', 'guest/keep', { token: guest.token })).status, 200);
    assert.deepEqual(await titles(user), ['Trip']);
    assert.deepEqual((await user.api('GET', 'account')).body.workspaces, [{ id: guest.workspaceId, name: '', role: 'owner' }]);
    assert.equal((await user.api('GET', 'workspace', undefined, { 'Goaal-Workspace': unused })).status, 404);
    for (const shard of await server.database('control', 'SELECT id FROM shards')) assert.deepEqual(await server.database(shard.id, `SELECT 1 FROM shard_workspaces WHERE workspace_id = '${unused}'`), []);

    // Something is in this one, such as an image for a goal that is not saved yet. It stays, as the second one.
    const [later, other] = [await guestOf(server), await newUser(server)];
    assert.equal((await other.api('POST', 'attachments', image())).status, 200);
    const [{ id: old }] = (await other.api('GET', 'account')).body.workspaces;
    await later.save(0, goal('a', 'New'));
    assert.equal((await other.api('POST', 'guest/keep', { token: later.token })).status, 200);
    assert.deepEqual(await titles(other), ['New']);
    assert.deepEqual((await other.api('GET', 'account')).body.workspaces, [{ id: later.workspaceId, name: '', role: 'owner' }, { id: old, name: 'Earlier goals', role: 'owner' }]);
  },

  async 'a guest without goals leaves nothing behind in the account'(server) {
    const [guest, user] = [await guestOf(server), await newUser(server)];
    await user.api('PUT', 'workspace', { revision: 0, workspace: { tabs: [goal('a', 'My own')] } });
    for (let index = 0; index < 2; index++) assert.equal((await user.api('POST', 'guest/keep', { token: guest.token })).status, 200);
    assert.equal((await user.api('GET', 'account')).body.workspaces.length, 1);
    await server.removeGuests();
    assert.ok(!await guest.isKnown());
    assert.deepEqual(await titles(user), ['My own']);
  },

  async 'only someone who signed in can keep the goals of a guest'(server) {
    const [guest, other, user] = [await guestOf(server), await guestOf(server), await newUser(server)];
    await guest.save(0, goal('a', 'Trip'));
    assert.equal((await other.api('POST', 'guest/keep', { token: guest.token })).status, 401);
    for (const body of [undefined, '{', 'null', {}, { token: 1 }, { token: 'x'.repeat(5000) }]) assert.equal((await user.api('POST', 'guest/keep', body)).status, 400, JSON.stringify(body)?.slice(0, 20));
    for (const token of ['goaal_wrong', user.token]) assert.equal((await user.api('POST', 'guest/keep', { token })).status, 401);
    // An account that is closed gets nothing, and the guest loses nothing. Also one without goals yet.
    await user.api('GET', 'workspace');
    await server.database('control', `UPDATE users SET status = 'deleting' WHERE id = (SELECT user_id FROM sign_ins WHERE provider_subject = '${user.user}')`);
    for (const { token } of [guest, other]) assert.equal((await user.api('POST', 'guest/keep', { token })).status, 403);
    assert.deepEqual([await titles(guest), (await other.save(0, goal('b'))).status], [['Trip'], 200]);
    await server.database('control', `UPDATE users SET status = 'active' WHERE id = (SELECT user_id FROM sign_ins WHERE provider_subject = '${user.user}')`);
  },

  async 'a guest can store less than someone who signed in'(server) {
    const sam = await guestOf(server);
    const goals = ['a', 'b', 'c'].map(id => goal(id));
    assert.equal((await sam.save(0, ...goals)).status, 200);
    const more = await sam.save(1, ...goals, goal('d'));
    assert.deepEqual([more.status, /3 goals/.test(more.body.error)], [413, true]);
    await assert.rejects(sam.tool('create_goal', { title: 'One more' }), /3 goals/);
    assert.match((await sam.save(1, goal('a', 'A', Array.from({ length: 11 }, (_, index) => ({ id: `node_t${index}`, title: 'Task' }))))).body.error, /10 tasks/);
    assert.equal((await sam.api('POST', 'attachments', image(900_000))).status, 200);
    assert.match((await sam.api('POST', 'attachments', image(900_000))).body.error, /1 MB of files/);
  },

  async 'one address can only start a few guests a day, and is not stored'(server) {
    const [address, other] = [newAddress(), newAddress()];
    for (let index = 0; index < 4; index++) assert.equal((await start(server, address)).status, 200);
    const refusedAnswer = await start(server, address);
    assert.deepEqual([refusedAnswer.status, /tomorrow/.test(refusedAnswer.body.error)], [429, true]);
    // What a visitor writes in the header is not the last part.
    assert.equal((await start(server, `${newAddress()}, ${address}`)).status, 429);
    assert.equal((await start(server, other)).status, 200);
    const stored = JSON.stringify([await server.database('control', 'SELECT * FROM new_guests'), await server.database('control', 'SELECT * FROM users')]);
    assert.ok(!stored.includes(address));
    // A new day.
    await server.database('control', 'DELETE FROM new_guests');
    assert.equal((await start(server, address)).status, 200);
  },

  async 'a web app on another site can start a guest only when it is allowed'(server) {
    const headers = (origin: string) => ({ Origin: origin, 'CF-Connecting-IP': newAddress() });
    const allowed = await server.call(null, 'POST', 'guest', undefined, headers(SITE));
    assert.deepEqual([allowed.status, allowed.headers.get('access-control-allow-origin'), allowed.headers.get('cache-control')], [200, SITE, 'no-store']);
    assert.equal((await server.call(null, 'POST', 'guest', undefined, headers('https://evil.test'))).status, 403);
    assert.match((await server.call(null, 'OPTIONS', 'account', undefined, { Origin: SITE })).headers.get('access-control-allow-headers')!, /Goaal-Workspace/);
    assert.equal((await server.call(null, 'GET', 'guest')).status, 404);
  },
};
