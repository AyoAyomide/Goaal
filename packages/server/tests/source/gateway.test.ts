// The gateway and the databases behind it: who may reach which workspace, and what a shard keeps.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readSettings } from '../../src/config.ts';
import { createGateway } from '../../src/models/gateway.ts';
import { createShard } from '../../src/models/shard.ts';
import type { Shard } from '../../src/models/shard.ts';
import { createControlTables } from '../../src/models/sqlite/control-tables.ts';
import type { ControlTables } from '../../src/models/sqlite/control-tables.ts';
import { openDatabase } from '../../src/models/sqlite/database.ts';
import type { SqlDatabase } from '../../src/models/sqlite/database.ts';
import { KEPT_DELETED_GOALS } from '../../src/models/sqlite/shard-tables.ts';

const DAY = 24 * 60 * 60 * 1000;
const person = (subject: string, provider = 'https://sign-in.test') => ({ provider, subject });
const [ann, ben] = [person('ann'), person('ben')];
const tab = (id: string, title = id) => ({ id: `tab_${id}`, tree: { id: `node_${id}`, title, children: [] } });

function setUp(t: TestContext, shardCount = 1, change: (control: ControlTables) => Partial<ControlTables> = () => ({})) {
  const folder = mkdtempSync(join(tmpdir(), 'goaal-gateway-'));
  const databases: Record<string, SqlDatabase> = {};
  const open = (name: string) => databases[name] ??= openDatabase(join(folder, `${name}.db`));
  t.after(() => {
    for (const database of Object.values(databases)) database.close();
    rmSync(folder, { recursive: true, force: true, maxRetries: 5 });
  });
  const settings = readSettings({ GOAAL_MAX_GOALS: '500' });
  const tables = createControlTables(open('control'), shardCount);
  const shards: Record<string, Shard> = {};
  const shard = (id: string) => shards[id] ??= createShard(open(id), settings);
  const gateway = createGateway({ control: () => ({ ...tables, ...change(tables) }), shard });
  const call = async (who: typeof ann, method: string, body?: object, workspaceId?: string) => {
    const response = await gateway.answer(who, new Request('http://goaal.test/api/workspace', {
      method, ...(body ? { body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } } : {}),
    }), workspaceId);
    return { status: response.status, body: await response.json() };
  };
  const save = (who: typeof ann, revision: number, tabs: object[], changes?: object, workspaceId?: string) => call(who, 'PUT', { revision, workspace: { tabs }, changes }, workspaceId);
  const read = async (who: typeof ann, workspaceId?: string) => (await call(who, 'GET', undefined, workspaceId)).body;
  const workspaceOf = (who: typeof ann): string => {
    const place = tables.find(who);
    assert.ok(place.no === undefined);
    return place.access.workspaceId;
  };
  return { gateway, tables, shard, open, call, save, read, workspaceOf };
}
const refused = (status: number) => (error: Error & { status?: number }) => error.status === status;

test('someone new gets one workspace, also when they ask many times at once', async t => {
  const { open, read, workspaceOf } = setUp(t, 3);
  assert.deepEqual(await Promise.all(Array.from({ length: 20 }, () => read(ann))), Array.from({ length: 20 }, () => ({ revision: 0, workspace: null })));
  for (const table of ['users', 'sign_ins', 'workspaces', 'members']) assert.equal(open('control').all(`SELECT * FROM ${table}`).length, 1, table);
  const held = ['shard_0', 'shard_1', 'shard_2'].flatMap(id => open(id).all("SELECT name FROM sqlite_master WHERE name = 'shard_workspaces'").length ? open(id).all('SELECT workspace_id FROM shard_workspaces') : []);
  assert.deepEqual(held.map(row => row.workspace_id), [workspaceOf(ann)]);
});

test('someone new can try again when adding them stopped halfway', async t => {
  let broken = true;
  const { read, save } = setUp(t, 1, control => ({ add: (...parts) => { if (broken) throw new Error('stopped'); return control.add(...parts); } }));
  await assert.rejects(read(ann), /stopped/);
  broken = false;
  assert.equal((await save(ann, 0, [tab('a')])).status, 200);
});

test('the same ID at two sign-in services is two people', async t => {
  const { save, read } = setUp(t);
  await save(ann, 0, [tab('a')]);
  assert.equal((await read(person('ann', 'https://other.test'))).workspace, null);
});

test('new workspaces go to the shard with the fewest, and not to a closed one', async t => {
  const { open, read, tables } = setUp(t, 2);
  const shardsOf = async (names: string[]) => { for (const name of names) await read(person(name)); return names.map(name => { const place = tables.find(person(name)); return place.no === undefined && place.shardId; }); };
  assert.deepEqual((await shardsOf(['a', 'b', 'c', 'd'])).sort(), ['shard_0', 'shard_0', 'shard_1', 'shard_1']);
  open('control').run("UPDATE shards SET accepts_new = 0 WHERE id = 'shard_0'");
  assert.deepEqual(await shardsOf(['e', 'f', 'g']), ['shard_1', 'shard_1', 'shard_1']);
  open('control').run('UPDATE shards SET accepts_new = 0');
  await assert.rejects(read(person('h')), /No shard takes new workspaces/);
});

test('only members reach a workspace, and a viewer can not change it', async t => {
  const { gateway, open, save, read, workspaceOf } = setUp(t, 2);
  await save(ann, 0, [tab('a', 'Team plan')]);
  await read(ben);
  const team = workspaceOf(ann);
  for (const workspaceId of [team, 'w_made_up']) await assert.rejects(read(ben, workspaceId), refused(404));
  await assert.rejects(gateway.callTool(ben, 'list_goals', {}, team), refused(404));
  // Naming a workspace does not make an account.
  await assert.rejects(read(person('stranger'), team), refused(404));
  assert.equal(open('control').all('SELECT * FROM users').length, 2);

  const [{ user_id: benId }] = open('control').all("SELECT user_id FROM sign_ins WHERE provider_subject = 'ben'");
  open('control').run("INSERT INTO members (workspace_id, user_id, role, joined_at) VALUES (?, ?, 'viewer', 1)", team, benId);
  assert.equal((await read(ben, team)).workspace.tabs[0].tree.title, 'Team plan');
  assert.equal((await save(ben, 1, [tab('a', 'Changed')], undefined, team)).status, 403);
  assert.match((await gateway.callTool(ben, 'rename_goal', { title: 'Changed' }, team)).error!, /not change/);

  // A viewer reads the chats and the work, and changes none of it.
  const ask = async (who: typeof ann, name: string, args: object = {}) => {
    const { result, error } = await gateway.callTool(who, name, { ...args }, team);
    return error ?? JSON.parse(result!);
  };
  const max = { taskId: 'node_a', providerHandle: 'claude', agentName: 'max' };
  await ask(ann, 'goaal_chat_create_thread', { taskId: 'node_a', userId: 'ann', request: 'Do it', acceptanceCriteria: ['Done'] });
  const { agentId } = await ask(ann, 'claim_task', max);
  assert.equal((await ask(ben, 'goaal_chat_get_thread', { taskId: 'node_a' })).thread.messages.length, 2);
  assert.equal((await ask(ben, 'get_task_work', { taskId: 'node_a' })).workingNow, 'max');
  for (const [name, args] of [
    ['claim_task', max], ['set_work_status', { taskId: 'node_a', status: 'paused', reason: 'Wait' }], ['goaal_chat_join', max],
    ['goaal_chat_append_message', { taskId: 'node_a', authorKind: 'user', authorId: 'ben', clientRequestId: 'r', body: 'Hi' }],
    ['goaal_chat_inbox', { agentId, goalId: 'tab_a' }], ['goaal_chat_on_call', { ...max, taskId: undefined, action: 'start', goalId: 'tab_a' }],
  ] as const) assert.match(await ask(ben, name, args), /not change/, name);
  assert.equal((await ask(ann, 'goaal_chat_get_thread', { taskId: 'node_a' })).thread.messages.length, 2);
  open('control').run("UPDATE members SET role = 'member' WHERE user_id = ? AND workspace_id = ?", benId, team);
  const { revision } = await read(ben, team);
  assert.equal((await save(ben, revision, [tab('a', 'Changed')], undefined, team)).status, 200);
  assert.equal((await read(ben)).workspace, null, 'their own workspace is still the one without a name');
  // Out at once.
  open('control').run('DELETE FROM members WHERE user_id = ? AND workspace_id = ?', benId, team);
  await assert.rejects(read(ben, team), refused(404));
});

test('nobody reaches a workspace that is moving or closed, in either database', async t => {
  const { open, call, save, read } = setUp(t);
  await save(ann, 0, [tab('a')]);
  const inBoth = async (table: string, database: string, status: string) => {
    open(database).run(`UPDATE ${table} SET status = ?`, status);
    const answer = await call(ann, 'GET').then(result => result.status, (error: { status: number }) => error.status);
    open(database).run(`UPDATE ${table} SET status = 'active'`);
    return answer;
  };
  assert.equal(await inBoth('workspaces', 'control', 'moving'), 503);
  for (const status of ['deleting', 'archived']) assert.equal(await inBoth('workspaces', 'control', status), 403);
  assert.equal(await inBoth('users', 'control', 'deleting'), 403);
  // The control database was asked just before the move began.
  for (const status of ['moving', 'deleting']) assert.equal(await inBoth('shard_workspaces', 'shard_0', status), 503);
  assert.equal((await read(ann)).revision, 1);
});

test('seq finds every goal that changed or moved, and revision only new content', async t => {
  const { open, save } = setUp(t);
  const goals = () => Object.fromEntries(open('shard_0').all('SELECT id, revision, seq FROM goals').map(row => [row.id, [row.revision, row.seq]]));
  await save(ann, 0, [tab('a'), tab('b'), tab('c')]);
  await save(ann, 1, [tab('a'), tab('c'), tab('b')], undefined);
  assert.deepEqual(goals(), { tab_a: [1, 1], tab_b: [1, 2], tab_c: [1, 2] });
  // So a page that did not see the new order can still change a goal that moved.
  const late = await save(ann, 1, [tab('a'), tab('b', 'Changed'), tab('c')], { goals: ['tab_b'], order: false });
  assert.equal(late.status, 200);
  assert.deepEqual(late.body.workspace.tabs.map((saved: { id: string }) => saved.id), ['tab_a', 'tab_c', 'tab_b']);
  assert.equal((await save(ann, 1, [tab('c'), tab('b'), tab('a')], { goals: [], order: true })).status, 409);
  await save(ann, 3, [tab('c'), tab('b', 'Changed')]);
  assert.deepEqual(goals(), { tab_a: [1, 4], tab_b: [3, 4], tab_c: [1, 4] });
});

test('a deleted goal is kept for 30 days, and then nothing of it is left', async t => {
  const { open, shard, save, workspaceOf } = setUp(t);
  const database = open('shard_0');
  const count = (table: string) => database.all<{ count: number }>(`SELECT COUNT(*) AS count FROM ${table}`)[0]!.count;
  await save(ann, 0, [tab('a'), tab('b')]);
  await save(ann, 1, [tab('a', 'Changed'), tab('b')]);
  const work = [workspaceOf(ann), 'tab_a', 'node_a'];
  database.run("INSERT INTO work VALUES (?, ?, ?, 'work_1', '', 'ready', 1, 1, NULL, '{}', '{}', '{}', '[]')", ...work);
  database.run("INSERT INTO claims VALUES (?, ?, ?, 'claim_1', 'agent', 1, 1)", ...work);
  database.run("INSERT INTO messages VALUES (?, ?, ?, 1, 'message_1', 'request_1', 'agent', 'agent', 'note', 1, NULL, '')", ...work);
  await save(ann, 2, [tab('b')]);
  shard('shard_0').cleanUp(Date.now() + 29 * DAY);
  assert.deepEqual(['goals', 'versions', 'work', 'claims', 'messages'].map(count), [2, 1, 1, 1, 1]);
  // Not while it is being copied to another shard.
  database.run("UPDATE shard_workspaces SET status = 'moving'");
  shard('shard_0').cleanUp(Date.now() + 31 * DAY);
  assert.equal(count('goals'), 2);
  database.run("UPDATE shard_workspaces SET status = 'active'");
  shard('shard_0').cleanUp(Date.now() + 31 * DAY);
  assert.deepEqual(['goals', 'versions', 'work', 'claims', 'messages'].map(count), [1, 0, 0, 0, 0]);
  // A page that was closed since before the deletion can not bring the goal back by accident.
  assert.equal((await save(ann, 2, [tab('a', 'Old page'), tab('b')], { goals: ['tab_a'], order: false })).status, 409);
  assert.equal((await save(ann, 3, [tab('b', 'New page')], { goals: ['tab_b'], order: false })).status, 200);
});

test('only the newest deleted goals are kept', async t => {
  const { open, save } = setUp(t);
  await save(ann, 0, [tab('kept'), ...Array.from({ length: KEPT_DELETED_GOALS + 5 }, (_, index) => tab(`g${index}`))]);
  await save(ann, 1, [tab('kept')]);
  assert.equal(open('shard_0').all('SELECT id FROM goals WHERE deleted_at IS NOT NULL').length, KEPT_DELETED_GOALS);
  assert.deepEqual(open('shard_0').all('SELECT oldest_seq FROM shard_workspaces').map(row => row.oldest_seq), [2]);
});
