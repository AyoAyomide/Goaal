// Tests of moving a workspace to another shard. tests/source/move.test.ts runs them.
import assert from 'node:assert/strict';
import { createGateway } from '../src/models/gateway.ts';
import type { Databases } from '../src/models/gateway.ts';
import type { Identity } from '../src/models/sqlite/control-tables.ts';

export interface MoveServer {
  // With two shards. Other tests may use them too.
  databases: Databases;
  sql(database: string, text: string): Promise<any[]>;
}
type Around = (method: string, call: (...args: any[]) => any, args: any[]) => any;

const SHARDS = ['shard_0', 'shard_1'];
const other = (shardId: string): string => SHARDS.find(id => id !== shardId)!;
const goal = (id: string, title = id, notes = '') => ({ id: `tab_${id}`, tree: { id: `node_${id}`, title, notes, children: [{ id: `task_${id}`, title: `Task of ${title}`, notes: 'Bring apples', assignee: 'Zoë 👍' }] } });

// Every call to a database goes through `around`.
function watched({ control, shard, listen }: Databases, around: Around): Databases {
  const watch = (target: any): any => new Proxy({}, { get: (_, method: string) => async (...args: any[]) => around(method, (...parts) => target[method](...parts), args) });
  return { control: () => watch(control()), shard: id => watch(shard(id)), listen };
}

// Like a server that ends after `count` calls to a database.
function stopsAfter(databases: Databases, count: number) {
  const state = { stopped: false };
  const gateway = createGateway(watched(databases, (_, call, args) => {
    if (!count--) state.stopped = true;
    if (state.stopped) throw new Error('stopped');
    return call(...args);
  }));
  return { gateway, state };
}

export async function setUpMove({ databases, sql }: MoveServer) {
  const gateway = createGateway(databases);
  async function person() {
    const identity: Identity = { provider: 'https://sign-in.test', subject: crypto.randomUUID() };
    const call = async (method: string, body?: object) => {
      try {
        const response = await gateway.answer(identity, new Request('http://goaal.test/api/workspace', { method, ...(body ? { body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } } : {}) }));
        return { status: response.status, body: await response.json() as any };
      } catch (error) { return { status: (error as { status?: number }).status, body: null }; }
    };
    await call('GET');
    const [{ id }] = await sql('control', `SELECT workspace_id AS id FROM members JOIN sign_ins ON sign_ins.user_id = members.user_id WHERE provider_subject = '${identity.subject}'`);
    const place = async (): Promise<string> => (await sql('control', `SELECT shard_id AS shard FROM workspaces WHERE id = '${id}'`))[0].shard;
    const run = async (text: string) => sql(await place(), text.replaceAll(':id', `'${id}'`));

    await call('PUT', { revision: 0, workspace: { tabs: [goal('a'), goal('b'), goal('c')] } });
    await call('PUT', { revision: 1, workspace: { tabs: [goal('a', 'Changed'), goal('c')] } });
    await run("INSERT INTO work VALUES (:id, 'tab_a', 'task_a', 'work_1', 'Work', 'ready', 1, 1, NULL, '{}', '{}', '{}', '[]')");
    await run("INSERT INTO claims VALUES (:id, 'tab_a', 'task_a', 'claim_1', 'agent', 1, 1)");
    await run("INSERT INTO goal_chats VALUES (:id, 'tab_a', 1, 1, 2, NULL, NULL)");
    for (const number of [1, 2]) await run(`INSERT INTO messages VALUES (:id, 'tab_a', 'task_a', ${number}, 'message_${number}', 'request_${number}', 'agent', 'agent', 'note', 1, NULL, 'Hello')`);
    await run("INSERT INTO files VALUES (:id, 'abc', 5, 1, NULL)");
    await run("INSERT INTO attachments VALUES (:id, 'tab_a', 'task_a', 'file_1', 'abc', 5, '{}')");
    for (const number of [1, 2, 3]) await run(`INSERT INTO versions (workspace_id, goal_id, id, title, saved_at, tasks, images, goal) VALUES (:id, 'tab_c', 'version_${number}', 'C', 5, 1, '[]', x'00ff${number}0')`);

    // One that is in a file already, and the file of one that is gone. The server must not remove that during the test.
    const [stored, unused] = ['a'.repeat(64), 'b'.repeat(64)];
    await run(`INSERT INTO versions (workspace_id, goal_id, id, title, saved_at, tasks, images, file) VALUES (:id, 'tab_c', 'version_4', 'C', 5, 1, '[]', '${stored}')`);
    await run(`INSERT INTO history_files VALUES (:id, '${stored}', 10, NULL), (:id, '${unused}', 10, 9000000000000000)`);

    // All that a shard has of them, without what may differ after a move.
    async function rows(shardId: string): Promise<Record<string, unknown[]>> {
      const found: Record<string, unknown[]> = {};
      for (const { name } of await sql(shardId, "SELECT name FROM sqlite_master WHERE type = 'table' AND sql LIKE '%workspace_id%' ORDER BY name")) {
        const all = await sql(shardId, `SELECT * FROM ${name} WHERE workspace_id = '${id}' ORDER BY ${{ tasks: 'row_id', versions: 'number' }[name as string] ?? '1, 2'}`);
        if (all.length) found[name] = all.map(({ row_id: _row, number: _number, move_run: _run, ...row }) => JSON.stringify(Object.values(row).map(value =>
          value instanceof ArrayBuffer || value instanceof Uint8Array ? Buffer.from(new Uint8Array(value)).toString('base64') : value)));
      }
      const words = await sql(shardId, `SELECT tasks.id FROM task_search LEFT JOIN tasks ON tasks.row_id = task_search.rowid WHERE task_search MATCH 'workspace:${id} AND notes:apples' ORDER BY tasks.id`);
      if (words.length) found.task_search = words.map(row => row.id);
      return found;
    }
    // In use in one shard, with nothing left in the other or in the list of moves.
    async function settled(shardId: string, expected: Record<string, unknown[]>, message?: string) {
      assert.equal(await place(), shardId, message);
      assert.deepEqual(await rows(shardId), expected, message);
      assert.deepEqual(await rows(other(shardId)), {}, message);
      assert.deepEqual(await sql('control', `SELECT * FROM moves WHERE workspace_id = '${id}'`), [], message);
      assert.equal((await call('GET')).status, 200, message);
    }
    return { id, call, place, run, rows, settled };
  }
  return { gateway, person };
}

export const moveTests: Record<string, (server: MoveServer) => Promise<void>> = {
  async 'moves everything of a workspace, and nothing of others'(server) {
    const { gateway, person } = await setUpMove(server);
    const [sam, ...neighbours] = [await person(), await person(), await person()];
    const from = await sam.place();
    // More than one page: of goals, of versions, and of tasks.
    await sam.run("UPDATE goals SET data = json_set(data, '$.future', hex(zeroblob(700000))) WHERE workspace_id = :id AND deleted_at IS NULL");
    await sam.run("INSERT INTO versions (workspace_id, goal_id, id, title, saved_at, tasks, images, goal) WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 4) SELECT :id, 'tab_c', 'large_' || i, 'C', 5, 1, '[]', randomblob(1500000) FROM n");
    await sam.run("INSERT INTO tasks (workspace_id, goal_id, id, title, state) WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 1100) SELECT :id, 'tab_a', 'many_' || i, 'T', 'open' FROM n");
    const before = await sam.rows(from);
    for (const table of ['shard_workspaces', 'goals', 'tasks', 'versions', 'history_files', 'work', 'claims', 'goal_chats', 'messages', 'files', 'attachments', 'task_search']) assert.ok(before[table]?.length, table);
    assert.equal(before.goals!.length, 3, 'with the deleted one');
    const others = await Promise.all(neighbours.map(async one => one.rows(await one.place())));

    await gateway.moveWorkspace(sam.id, other(from));
    await sam.settled(other(from), before);
    for (const [index, one] of neighbours.entries()) await one.settled(await one.place(), others[index]!);
    // They go on where they were, and the way back works too.
    assert.equal((await sam.call('PUT', { revision: 2, workspace: { tabs: [goal('c', 'New')] } })).body.revision, 3);
    const now = await sam.rows(other(from));
    await gateway.moveWorkspace(sam.id, from);
    await sam.settled(from, now);
    // Already there.
    await gateway.moveWorkspace(sam.id, from);
    await sam.settled(from, now);
  },

  async 'can stop after any step, and a second run finishes it'(server) {
    const { gateway, person } = await setUpMove(server);
    const sam = await person();
    const before = await sam.rows(await sam.place());
    let steps = 0;
    for (; ; steps++) {
      const to = other(await sam.place());
      const { gateway: ending, state } = stopsAfter(server.databases, steps);
      await ending.moveWorkspace(sam.id, to).catch(error => assert.match(error.message, /stopped/));
      if (!state.stopped) { await sam.settled(to, before); break; }
      const during = await sam.call('PUT', { revision: 1, workspace: { tabs: [goal('late')] } });
      const isOpen = !steps || await sam.place() === to;
      assert.equal(during.status, isOpen ? 409 : 503, `step ${steps}`);
      await gateway.moveWorkspace(sam.id, to);
      await sam.settled(to, before, `step ${steps}`);
    }
    assert.ok(steps > 20);
  },
};
