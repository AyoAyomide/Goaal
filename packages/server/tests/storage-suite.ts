// Tests of how much a workspace can store. tests/source/one-server.test.ts runs them.
// With guests, because their limit is small: 0.5 MB here.
import assert from 'node:assert/strict';
import { goal, guestOf } from './guest-suite.ts';
import type { GuestServer } from './guest-suite.ts';
import { image } from './goal-suite.ts';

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
};
