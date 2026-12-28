// The same tests of how much a workspace can store, on Node.js (tests/source/one-server.test.ts) and on Cloudflare's
// runtime (tests/cloudflare/one-server.test.ts). With guests, because their limit is small: 0.5 MB here.
import assert from 'node:assert/strict';
import { goal, guestOf, newUser } from './guest-suite.ts';
import type { GuestServer } from './guest-suite.ts';
import { image, imageRecord } from './goal-suite.ts';

export type Guest = Awaited<ReturnType<typeof guestOf>>;
const MAX = 0.5 * 1024 * 1024;
const KB = 1024;
// Text that hardly gets smaller in the history.
export const noise = (length: number): string => Array.from({ length: Math.ceil(length / 32) }, () => crypto.randomUUID().replaceAll('-', '')).join('').slice(0, length);
// A field that this Goaal does not know is saved too, and notes have a limit of their own.
export const withField = (id: string, text: string, title = id) => { const { tree, ...tab } = goal(id, title); return { ...tab, tree: { ...tree, future: text } }; };
const big = (id: string, bytes: number, title = id) => withField(id, noise(bytes), title);

async function usage(server: GuestServer, { workspaceId, shardId }: Guest): Promise<{ counted: number; real: number }> {
  const parts = {
    goals: '300 + octet_length(data)', versions: '300 + octet_length(title) + octet_length(images) + coalesce(octet_length(goal), 0)', history_files: '250',
    work: '500 + octet_length(title) + octet_length(request) + octet_length(context) + octet_length(checkpoint) + octet_length(agents)',
    messages: '600 + octet_length(body)', goal_chats: '300 + coalesce(octet_length(team), 0) + coalesce(octet_length(shared), 0)', files: '250',
  };
  const sums = Object.entries(parts).map(([table, size]) => `(SELECT coalesce(sum(${size}), 0) FROM ${table} WHERE workspace_id = '${workspaceId}')`);
  const [row] = await server.database(shardId, `SELECT data_bytes AS counted, ${sums.join(' + ')} AS real FROM shard_workspaces WHERE workspace_id = '${workspaceId}'`);
  return { counted: row.counted, real: row.real };
}
export const isExact = async (server: GuestServer, guest: Guest): Promise<number> => {
  const { counted, real } = await usage(server, guest);
  assert.equal(counted, real);
  return counted;
};
export const count = async (server: GuestServer, { workspaceId, shardId }: Guest, table: string, where = 'TRUE'): Promise<number> =>
  (await server.database(shardId, `SELECT count(*) AS count FROM ${table} WHERE workspace_id = '${workspaceId}' AND ${where}`))[0].count;
const isFull = ({ status, body }: { status: number; body: any }): void => assert.deepEqual([status, /fill the 0\.5 MB you can store here\. Delete goals/.test(body.error)], [413, true], JSON.stringify(body)?.slice(0, 200));
export const revisionOf = async (guest: Guest): Promise<number> => (await guest.api('GET', 'workspace')).body.revision;
const chat = (guest: Guest, taskId: string) => guest.tool('goaal_chat_create_thread', { taskId, userId: 'me', request: 'Help', acceptanceCriteria: ['Done'] });

export const storageTests: Record<string, (server: GuestServer) => Promise<void>> = {
  async 'everything that is stored is counted, and not anymore once it is gone'(server) {
    const sam = await guestOf(server);
    assert.equal(await isExact(server, sam), 0);
    const { sha256 } = (await sam.api('POST', 'attachments', image())).body;
    const trip = { id: 'tab_a', tree: { id: 'node_a', title: 'Zoë 👍', attachments: [imageRecord(sha256)], children: [{ id: 'node_x', title: 'Pack', notes: '日本語' }] } };
    await sam.save(0, trip, goal('b'));
    const first = await isExact(server, sam);
    assert.ok(first > 1000);
    await sam.tool('rename_node', { nodeId: 'node_x', title: 'Pack light' });
    await chat(sam, 'node_x');
    await sam.tool('set_notes', { nodeId: 'node_x', notes: 'Short' });
    const { claim, agentId } = await sam.tool('claim_task', { taskId: 'node_x', providerHandle: 'claude', agentName: 'max' });
    await sam.tool('renew_claim', { taskId: 'node_x', claimId: claim.id, agentId });
    assert.ok(await isExact(server, sam) > first + 1000);
    // Deleted goals still take room, until they are gone for good.
    const before = await isExact(server, sam);
    assert.equal((await sam.save(await revisionOf(sam), goal('b'))).status, 200);
    assert.equal(await count(server, sam, 'goals', 'deleted_at IS NOT NULL'), 1);
    assert.ok(await isExact(server, sam) >= before);
    await server.database(sam.shardId, `DELETE FROM goals WHERE workspace_id = '${sam.workspaceId}'`);
    assert.equal(await isExact(server, sam), 250, 'only the file is left');
  },

  async 'the oldest history makes room first, and nothing else is lost'(server) {
    const sam = await guestOf(server);
    await sam.save(0, big('a', 120 * KB), goal('b'));
    await chat(sam, 'node_b');
    // Every save keeps an earlier version of about 60 KB, so there is no room for all of them.
    for (let index = 1; index <= 12; index++) assert.equal((await sam.save(await revisionOf(sam), big('a', 120 * KB, `A ${index}`), goal('b'))).status, 200);
    const used = await isExact(server, sam);
    assert.ok(used <= MAX && used > MAX * 0.7, String(used));
    const versions = (await sam.api('GET', 'goal-history?goalId=tab_a')).body.versions.map((version: { title: string }) => version.title);
    assert.ok(versions.length > 1 && versions.length < 12);
    assert.deepEqual(versions, Array.from({ length: versions.length }, (_, index) => `A ${11 - index}`), 'the newest are left');
    assert.deepEqual([await count(server, sam, 'goals'), await count(server, sam, 'work')], [2, 1]);
  },

  async 'then the goals that were deleted first go for good'(server) {
    const sam = await guestOf(server);
    for (const id of ['a', 'b', 'c']) {
      assert.equal((await sam.save(await revisionOf(sam), big(id, 160 * KB))).status, 200);
      await chat(sam, `node_${id}`);
    }
    // 'a' and 'b' are deleted, and all three still fit.
    assert.equal(await count(server, sam, 'goals'), 3);
    assert.equal((await sam.save(await revisionOf(sam), big('d', 160 * KB))).status, 200);
    assert.deepEqual((await server.database(sam.shardId, `SELECT id FROM goals WHERE workspace_id = '${sam.workspaceId}' ORDER BY id`)).map(row => row.id), ['tab_b', 'tab_c', 'tab_d']);
    assert.equal(await count(server, sam, 'work', "goal_id = 'tab_a'"), 0);
    assert.ok(await isExact(server, sam) <= MAX);
    // One goal for another of the same size also works, when there is nothing old left to remove.
    assert.equal((await sam.save(await revisionOf(sam), big('e', 250 * KB), big('f', 230 * KB))).status, 200);
    assert.equal((await sam.save(await revisionOf(sam), big('e', 250 * KB), big('g', 230 * KB))).status, 200);
    assert.equal(await count(server, sam, 'goals'), 2);
  },

  async 'someone at the limit can still read, edit, finish work and delete, but not add'(server) {
    const [sam, other] = [await guestOf(server), await guestOf(server)];
    const small = goal('b', 'Small', [{ id: 'node_x', title: 'Pack' }, { id: 'node_y', title: 'Book' }]);
    const goals = [big('a', 330 * KB), small];
    await sam.save(0, ...goals);
    await chat(sam, 'node_x');
    const { claim, agentId } = await sam.tool('claim_task', { taskId: 'node_x', providerHandle: 'claude', agentName: 'max' });
    // Fill the rest, up to the last 2 KB.
    const rest = MAX - await isExact(server, sam) - 2 * KB;
    const filled = big('c', rest - 1000);
    assert.equal((await sam.save(await revisionOf(sam), ...goals, filled)).status, 200);

    const { body: { revision, workspace } } = await sam.api('GET', 'workspace');
    const saved = JSON.stringify(workspace);
    const withTask = structuredClone(workspace);
    withTask.tabs[1].tree.children.push({ id: 'node_new', title: 'New', notes: noise(4 * KB) });
    isFull(await sam.save(revision, ...withTask.tabs));
    for (let index = 0; index < 20; index++) if ((await sam.api('POST', 'attachments', image())).status === 413) break;
    isFull(await sam.api('POST', 'attachments', image()));
    await assert.rejects(sam.tool('add_task', { parentId: 'node_b', title: 'New', notes: noise(4 * KB) }), /Delete goals/);
    await assert.rejects(chat(sam, 'node_y'), /Delete goals/);
    await assert.rejects(sam.tool('goaal_chat_append_message', { taskId: 'node_x', authorId: agentId, authorKind: 'agent', clientRequestId: 'one', body: noise(4 * KB), type: 'question' }), /Delete goals/);
    // What was refused left nothing.
    assert.equal(JSON.stringify((await sam.api('GET', 'workspace')).body.workspace), saved);
    assert.equal(await count(server, sam, 'work'), 1);

    await sam.tool('rename_node', { nodeId: 'node_y', title: 'Book the ferry' });
    await sam.tool('toggle_task', { nodeId: 'node_y' });
    await sam.tool('finish_task', { taskId: 'node_x', agentId, claimId: claim.id, summary: 'Packed everything.', checks: [{ name: 'Done', command: null, result: 'passed', evidence: 'Looked.' }] });
    assert.ok(await isExact(server, sam) <= MAX * 1.05);
    // Nobody else notices.
    assert.equal((await other.save(0, big('a', 300 * KB))).status, 200);

    const now = (await sam.api('GET', 'workspace')).body;
    assert.equal((await sam.save(now.revision, now.workspace.tabs[1])).status, 200);
    await sam.tool('add_task', { parentId: 'node_b', title: 'New', notes: noise(4 * KB) });
    await chat(sam, 'node_y');
    assert.ok(await isExact(server, sam) <= MAX);
  },

  async 'edits can go a little over the limit, and then only make things smaller'(server) {
    const sam = await guestOf(server);
    const notes = (kilobytes: number) => withField('a', 'x'.repeat(kilobytes * KB));
    assert.equal((await sam.save(0, notes(505))).status, 200);
    assert.equal((await sam.save(1, notes(530))).status, 200);
    isFull(await sam.save(2, notes(560)));
    isFull(await sam.save(2, notes(531), goal('b')));
    assert.equal((await sam.save(2, notes(525))).status, 200);
    assert.equal((await sam.save(3, notes(400), goal('b'))).status, 200);
    await isExact(server, sam);
  },

  async 'an account can only collect a few workspaces, and a guest who does not fit loses nothing'(server) {
    const user = await newUser(server);
    await user.api('PUT', 'workspace', { revision: 0, workspace: { tabs: [goal('a', 'My own')] } });
    const guests = [await guestOf(server), await guestOf(server), await guestOf(server)];
    for (const guest of guests) await guest.save(0, goal('a', 'As a guest'));
    const keep = ({ token }: Guest) => user.api('POST', 'guest/keep', { token });
    for (const guest of guests.slice(0, 2)) assert.equal((await keep(guest)).status, 200);
    const { status, body } = await keep(guests[2]!);
    assert.deepEqual([status, /too many workspaces/.test(body.error)], [413, true]);
    assert.equal((await user.api('GET', 'account')).body.workspaces.length, 3);
    assert.equal((await guests[2]!.api('GET', 'workspace')).body.workspace.tabs[0].tree.title, 'As a guest');
    // One that came along before is still fine to ask for again, and so is a guest without goals.
    assert.equal((await keep(guests[0]!)).status, 200);
    assert.equal((await keep(await guestOf(server))).status, 200);
  },
};
