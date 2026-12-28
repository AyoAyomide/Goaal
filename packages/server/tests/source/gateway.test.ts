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
import type { FileContents } from '../../src/models/workspace-files.ts';
import { createControlTables } from '../../src/models/sqlite/control-tables.ts';
import type { ControlTables } from '../../src/models/sqlite/control-tables.ts';
import { openDatabase } from '../../src/models/sqlite/database.ts';
import type { SqlDatabase, SqlInput } from '../../src/models/sqlite/database.ts';
import { hashToken } from '../../src/helpers/@accessToken.ts';
import { image, imageRecord } from '../goal-suite.ts';

const DAY = 24 * 60 * 60 * 1000;
const person = (subject: string, provider = 'https://sign-in.test') => ({ provider, subject });
const [ann, ben] = [person('ann'), person('ben')];
const tab = (id: string, title = id) => ({ id: `tab_${id}`, tree: { id: `node_${id}`, title, children: [] } });

function setUp(t: TestContext, shardCount = 1, change: (control: ControlTables) => Partial<ControlTables> = () => ({}), values: object = {}) {
  const folder = mkdtempSync(join(tmpdir(), 'goaal-gateway-'));
  const databases: Record<string, SqlDatabase> = {};
  const open = (name: string) => databases[name] ??= openDatabase(join(folder, `${name}.db`));
  t.after(() => {
    for (const database of Object.values(databases)) database.close();
    rmSync(folder, { recursive: true, force: true, maxRetries: 5 });
  });
  const settings = readSettings({ GOAAL_MAX_GOALS: '500', GOAAL_SHARDS: String(shardCount), ...values });
  const stored = new Map<string, Uint8Array>();
  const files: FileContents = {
    put: async (key, bytes) => { stored.set(key, bytes); },
    get: async key => stored.get(key) ?? null,
    delete: async key => { stored.delete(key); },
    deleteAll: async workspaceId => { for (const key of stored.keys()) if (key.startsWith(`${workspaceId}/`)) stored.delete(key); },
  };
  const tables = createControlTables(open('control'), settings);
  const shards: Record<string, Shard> = {};
  const shard = (id: string) => shards[id] ??= createShard(open(id), settings, files);
  const gateway = createGateway({ control: () => ({ ...tables, ...change(tables) }), shard });
  const call = async (who: typeof ann, method: string, body?: object, workspaceId?: string) => {
    const response = await gateway.answer(who, new Request('http://goaal.test/api/workspace', {
      method, ...(body ? { body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } } : {}),
    }), workspaceId);
    return { status: response.status, body: await response.json() };
  };
  const upload = async (who: typeof ann, bytes: Uint8Array<ArrayBuffer>, workspaceId?: string) => {
    const response = await gateway.answer(who, new Request('http://goaal.test/api/attachments', { method: 'POST', body: bytes, headers: { 'Content-Type': 'application/octet-stream' } }), workspaceId);
    return { status: response.status, ...await response.json() as { sha256: string } };
  };
  const download = async (who: typeof ann, sha256: string, workspaceId?: string) => (await gateway.answer(who, new Request(`http://goaal.test/api/attachments/${sha256}`), workspaceId)).status;
  const save = (who: typeof ann, revision: number, tabs: object[], changes?: object, workspaceId?: string) => call(who, 'PUT', { revision, workspace: { tabs }, changes }, workspaceId);
  const read = async (who: typeof ann, workspaceId?: string) => (await call(who, 'GET', undefined, workspaceId)).body;
  const workspaceOf = (who: typeof ann): string => {
    const place = tables.find(who);
    assert.ok(place.no === undefined);
    return place.access.workspaceId;
  };
  return { gateway, tables, shard, open, call, save, read, upload, download, files, stored, workspaceOf };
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

test('what changed since a save is found without reading the other goals', async t => {
  const { gateway, open, shard, save } = setUp(t);
  const since = async (revision: number) => (await gateway.answer(ann, new Request(`http://goaal.test/api/workspace?since=${revision}`))).json();
  await save(ann, 0, [tab('a'), tab('b'), tab('c')]);
  await save(ann, 1, [tab('a'), tab('b', 'Changed')]);
  // It would fail on this one.
  const [{ data }] = open('shard_0').all("SELECT data FROM goals WHERE id = 'tab_a'");
  open('shard_0').run("UPDATE goals SET data = '{' WHERE id = 'tab_a'");
  const { order, changed } = await since(1);
  assert.deepEqual([order, changed.map((goal: { id: string }) => goal.id)], [['tab_a', 'tab_b'], ['tab_b']]);
  assert.deepEqual((await since(2)).changed, []);
  open('shard_0').run("UPDATE goals SET data = ? WHERE id = 'tab_a'", data);
  // Once the deleted goal is gone for good, a page from before that gets everything.
  shard('shard_0').cleanUp(Date.now() + 31 * DAY);
  assert.equal((await since(1)).workspace.tabs.length, 2);
  assert.deepEqual((await since(2)).changed, []);
  const plans = open('shard_0').all<{ detail: string }>("EXPLAIN QUERY PLAN SELECT id, data FROM goals WHERE workspace_id = 'w' AND seq > 1 AND deleted_at IS NULL ORDER BY position");
  assert.match(plans[0]!.detail, /goals_seq/);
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
  await shard('shard_0').cleanUp(Date.now() + 29 * DAY);
  assert.deepEqual(['goals', 'versions', 'work', 'claims', 'messages'].map(count), [2, 1, 1, 1, 1]);
  // Not while it is being copied to another shard.
  database.run("UPDATE shard_workspaces SET status = 'moving'");
  await shard('shard_0').cleanUp(Date.now() + 31 * DAY);
  assert.equal(count('goals'), 2);
  database.run("UPDATE shard_workspaces SET status = 'active'");
  await shard('shard_0').cleanUp(Date.now() + 31 * DAY);
  assert.deepEqual(['goals', 'versions', 'work', 'claims', 'messages'].map(count), [1, 0, 0, 0, 0]);
  // A page that was closed since before the deletion can not bring the goal back by accident.
  assert.equal((await save(ann, 2, [tab('a', 'Old page'), tab('b')], { goals: ['tab_a'], order: false })).status, 409);
  assert.equal((await save(ann, 3, [tab('b', 'New page')], { goals: ['tab_b'], order: false })).status, 200);
});

test('only the newest deleted goals are kept', async t => {
  const { open, save } = setUp(t);
  const { deletedGoals } = readSettings({}).kept;
  await save(ann, 0, [tab('kept'), ...Array.from({ length: deletedGoals + 5 }, (_, index) => tab(`g${index}`))]);
  await save(ann, 1, [tab('kept')]);
  assert.equal(open('shard_0').all('SELECT id FROM goals WHERE deleted_at IS NOT NULL').length, deletedGoals);
  assert.deepEqual(open('shard_0').all('SELECT oldest_seq FROM shard_workspaces').map(row => row.oldest_seq), [2]);
});

test('the settings say how many versions and deleted goals are kept, and for how long', async t => {
  const { open, shard, save } = setUp(t, 1, undefined, { GOAAL_MAX_VERSIONS: '2', GOAAL_MAX_DELETED_GOALS: '1', GOAAL_DELETED_DAYS: '3' });
  const deleted = () => open('shard_0').all('SELECT id FROM goals WHERE deleted_at IS NOT NULL').length;
  for (let revision = 0; revision < 5; revision++) await save(ann, revision, [tab('a', `Title ${revision}`), tab('b'), tab('c')]);
  assert.deepEqual(open('shard_0').all('SELECT title FROM versions ORDER BY number').map(row => row.title), ['Title 2', 'Title 3']);
  await save(ann, 5, [tab('a', 'Title 4')]);
  assert.equal(deleted(), 1);
  await shard('shard_0').cleanUp(Date.now() + 2 * DAY);
  assert.equal(deleted(), 1);
  await shard('shard_0').cleanUp(Date.now() + 4 * DAY);
  assert.equal(deleted(), 0);
});

const withImage = (id: string, sha256: string) => ({ id: `tab_${id}`, tree: { id: `node_${id}`, title: id, children: [], attachments: [imageRecord(sha256)] } });

test('a viewer sees the files, and can not store one', async t => {
  const { open, save, read, upload, download, workspaceOf } = setUp(t, 2);
  const { sha256 } = await upload(ann, image());
  await save(ann, 0, [withImage('a', sha256)]);
  await read(ben);
  const team = workspaceOf(ann);
  await assert.rejects(download(ben, sha256, team), refused(404));
  const [{ user_id: benId }] = open('control').all("SELECT user_id FROM sign_ins WHERE provider_subject = 'ben'");
  open('control').run("INSERT INTO members (workspace_id, user_id, role, joined_at) VALUES (?, ?, 'viewer', 1)", team, benId);
  assert.deepEqual([await download(ben, sha256, team), await download(ben, sha256)], [200, 404]);
  assert.equal((await upload(ben, image(), team)).status, 403);
  open('control').run("UPDATE members SET role = 'member' WHERE user_id = ? AND workspace_id = ?", benId, team);
  assert.equal((await upload(ben, image(), team)).status, 200);
});

test('a file is removed a day after its last use, and not while anything can bring it back', async t => {
  const { open, shard, save, upload, download, stored, workspaceOf } = setUp(t);
  const [now, clean] = [Date.now(), (time: number) => shard('shard_0').cleanUp(time)];
  const [unused, removed, deleted] = await Promise.all([upload(ann, image()), upload(ann, image()), upload(ann, image())]);
  const kept = await upload(ben, image());
  await save(ben, 0, [withImage('b', kept.sha256)]);
  await save(ann, 0, [withImage('a', removed.sha256), withImage('b', deleted.sha256), tab('c')]);
  await clean(now + DAY / 2);
  assert.equal(stored.size, 4);
  await save(ann, 1, [tab('a'), tab('c')]);
  await clean(now + 2 * DAY);
  assert.equal(await download(ann, unused.sha256), 404);
  assert.equal(stored.size, 3, 'an earlier version and a deleted goal still have theirs');

  open('shard_0').run('DELETE FROM versions WHERE workspace_id = ?', workspaceOf(ann));
  await clean(now + 3 * DAY);
  assert.equal(stored.size, 3, 'from now on it is not used');
  await clean(now + 4 * DAY);
  assert.deepEqual([await download(ann, removed.sha256), await download(ann, deleted.sha256)], [404, 200]);
  await clean(now + 31 * DAY);
  await clean(now + 32 * DAY);
  assert.deepEqual([...stored.keys()], [`${workspaceOf(ben)}/${kept.sha256}`]);
  assert.equal(open('shard_0').all('SELECT * FROM files').length, 1);
});

// With many versions and files, reading all versions again for each file took more than 20 seconds.
test('looking for files that nothing uses reads the versions once, and not again for each file', async t => {
  const { open, shard, upload } = setUp(t);
  await upload(ann, image());
  const database = open('shard_0');
  const asked = new Set<string>();
  for (const name of ['run', 'all'] as const) {
    const original = database[name] as (sql: string, ...values: SqlInput[]) => unknown;
    t.mock.method(database, name, (sql: string, ...values: SqlInput[]) => { asked.add(sql); return original(sql, ...values); });
  }
  await shard('shard_0').cleanUp(Date.now() + 2 * DAY);
  const queries = [...asked].filter(sql => sql.includes('versions.images'));
  assert.equal(queries.length, 3);
  for (const sql of queries) {
    const plan = database.all<{ detail: string }>(`EXPLAIN QUERY PLAN ${sql}`, ...Array(sql.split('?').length - 1).fill(null)).map(row => row.detail).join('\n');
    assert.doesNotMatch(plan, /CORRELATED/, sql);
  }
});

test('a removal that fails is tried again, and never takes a file that is stored again', async t => {
  const { shard, save, upload, download, files, stored } = setUp(t);
  const [now, picture] = [Date.now(), image()];
  const { sha256 } = await upload(ann, picture);
  const other = await upload(ann, image());
  const remove = files.delete;
  files.delete = async key => { if (key.endsWith(sha256)) throw new Error('down'); await remove(key); };
  await assert.rejects(shard('shard_0').cleanUp(now + 2 * DAY), /down/);
  assert.deepEqual([await download(ann, sha256), stored.size], [404, 1], 'the other one is removed');
  assert.equal(await download(ann, other.sha256), 404);
  // A goal can not use what is half removed, until it is stored again.
  assert.equal((await save(ann, 0, [withImage('a', sha256)])).status, 422);

  // Someone stores it while it is being removed.
  let release = () => {};
  const held = new Promise<void>(resolve => { release = resolve; });
  let started = () => {};
  const removing = new Promise<void>(resolve => { started = resolve; });
  files.delete = async key => { started(); await held; await remove(key); };
  const cleaning = shard('shard_0').cleanUp(now + 2 * DAY);
  await removing;
  const again = upload(ann, picture);
  release();
  await cleaning;
  assert.equal((await again).status, 200);
  assert.equal(await download(ann, sha256), 200);
  assert.equal((await save(ann, 0, [withImage('a', sha256)])).status, 200);
});

test('an upload that stopped halfway is not a file, and the next one is', async t => {
  const { save, upload, download, files } = setUp(t);
  const [picture, put] = [image(), files.put];
  t.mock.method(console, 'error', () => {});
  let sha256 = '';
  files.put = async key => { sha256 = key.split('/')[1]!; throw new Error('down'); };
  assert.equal((await upload(ann, picture)).status, 500);
  assert.equal(await download(ann, sha256), 404);
  assert.equal((await save(ann, 0, [withImage('a', sha256)])).status, 422);
  files.put = put;
  assert.equal((await upload(ann, picture)).status, 200);
  assert.equal(await download(ann, sha256), 200);
});

test('files wait while their workspace is moving', async t => {
  const { open, shard, upload, download, stored } = setUp(t);
  const { sha256 } = await upload(ann, image());
  open('shard_0').run("UPDATE shard_workspaces SET status = 'moving'");
  assert.equal(await download(ann, sha256).catch((error: { status: number }) => error.status), 503);
  assert.equal(await upload(ann, image()).then(answer => answer.status, (error: { status: number }) => error.status), 503);
  await shard('shard_0').cleanUp(Date.now() + 2 * DAY);
  assert.equal(stored.size, 1);
});

test('an old guest whose workspace is being moved waits for that, and one that fails does not stop the others', async t => {
  t.mock.method(console, 'error', () => {});
  const signIn = { GOAAL_AUTH: 'openid', GOAAL_AUTH_ISSUER: 'https://sign-in.test', GOAAL_AUTH_AUDIENCE: 'test', GOAAL_AUTH_KEYS: '{"keys":[]}' };
  const { gateway, tables, shard, open, save } = setUp(t, 2, undefined, signIn);
  const guests = [];
  for (const address of ['a', 'b', 'c']) {
    const { token } = await gateway.addGuest(address);
    const who = { tokenHash: hashToken(token) };
    await save(who as never, 0, [tab(address)]);
    const { shardId, access: { workspaceId } } = await gateway.find(who);
    guests.push({ shardId, workspaceId });
  }
  const left = () => open('control').all<{ id: string }>('SELECT id FROM workspaces ORDER BY created_at, id').map(row => row.id);
  const [moving, failing, plain] = guests as [typeof guests[0], typeof guests[0], typeof guests[0]];
  const move = tables.startMove(moving.workspaceId, moving.shardId === 'shard_0' ? 'shard_1' : 'shard_0');
  assert.ok(move && 'run' in move);
  open('control').run('UPDATE users SET expires_at = 1');
  const real = shard(failing.shardId).deleteWorkspace;
  shard(failing.shardId).deleteWorkspace = async id => { if (id === failing.workspaceId) throw new Error('disk'); return real(id); };

  await gateway.removeGuests();
  assert.deepEqual(left().sort(), [moving.workspaceId, failing.workspaceId].sort());
  assert.ok(!left().includes(plain.workspaceId));
  shard(failing.shardId).deleteWorkspace = real;
  await gateway.finishMoves();
  await gateway.removeGuests();
  assert.deepEqual([left(), open('control').all('SELECT id FROM users'), open('control').all('SELECT run FROM moves')], [[], [], []]);
  for (const name of ['shard_0', 'shard_1']) assert.deepEqual(open(name).all('SELECT id FROM goals'), []);
});

test('a guest who deletes everything is out at once, also while their goals are moved or can not be removed', async t => {
  t.mock.method(console, 'error', () => {});
  const signIn = { GOAAL_AUTH: 'openid', GOAAL_AUTH_ISSUER: 'https://sign-in.test', GOAAL_AUTH_AUDIENCE: 'test', GOAAL_AUTH_KEYS: '{"keys":[]}' };
  const { gateway, tables, shard, open, save } = setUp(t, 2, undefined, signIn);
  const guests = [];
  for (const address of ['a', 'b']) {
    const who = { tokenHash: hashToken((await gateway.addGuest(address)).token) };
    await save(who as never, 0, [tab(address)]);
    const { shardId, access: { workspaceId } } = await gateway.find(who);
    guests.push({ who, shardId, workspaceId });
  }
  const [moving, failing] = guests as [typeof guests[0], typeof guests[0]];
  tables.startMove(moving.workspaceId, moving.shardId === 'shard_0' ? 'shard_1' : 'shard_0');
  const real = shard(failing.shardId).deleteWorkspace;
  shard(failing.shardId).deleteWorkspace = async () => { throw new Error('disk'); };
  for (const { who } of guests) {
    await gateway.deleteGuest(who);
    await assert.rejects(gateway.find(who), { status: 401 });
    await assert.rejects(gateway.deleteGuest(who), { status: 401 });
  }
  assert.equal(open('control').all('SELECT id FROM workspaces').length, 2);
  shard(failing.shardId).deleteWorkspace = real;
  await gateway.finishMoves();
  await gateway.removeGuests();
  assert.deepEqual([open('control').all('SELECT id FROM workspaces'), open('control').all('SELECT id FROM users')], [[], []]);
  for (const name of ['shard_0', 'shard_1']) assert.deepEqual(open(name).all('SELECT id FROM goals'), []);
});

test('old guests that can not be removed do not keep the others from going', async t => {
  t.mock.method(console, 'error', () => {});
  const signIn = { GOAAL_AUTH: 'openid', GOAAL_AUTH_ISSUER: 'https://sign-in.test', GOAAL_AUTH_AUDIENCE: 'test', GOAAL_AUTH_KEYS: '{"keys":[]}' };
  const { gateway, shard, open } = setUp(t, 1, undefined, signIn);
  for (let index = 0; index < 250; index++) await gateway.addGuest(`address ${index}`);
  open('control').run('UPDATE users SET expires_at = 1');
  const left = () => open('control').all<{ id: string }>('SELECT id FROM workspaces ORDER BY created_at, id').map(row => row.id);
  const stuck = left().slice(0, 2);
  const real = shard('shard_0').deleteWorkspace;
  let tries = 0;
  shard('shard_0').deleteWorkspace = async id => { tries++; if (stuck.includes(id)) throw new Error('disk'); return real(id); };
  // As the server does each day. It must also come to an end.
  while (await gateway.removeGuests()) assert.ok(tries < 1000);
  assert.deepEqual(left(), stuck);
  // All of them fail, such as when the storage is down.
  for (let index = 0; index < 150; index++) await gateway.addGuest(`other ${index}`);
  open('control').run('UPDATE users SET expires_at = 1');
  shard('shard_0').deleteWorkspace = async () => { throw new Error('disk'); };
  assert.equal(await gateway.removeGuests(), false);
  shard('shard_0').deleteWorkspace = real;
  while (await gateway.removeGuests()) { /* There are more. */ }
  assert.deepEqual(left(), []);
});

const versionTitles = async (gateway: ReturnType<typeof setUp>['gateway'], who: typeof ann): Promise<(string | number)[]> => {
  const ask = async (query: string) => gateway.answer(who, new Request(`http://goaal.test/api/goal-history?goalId=tab_a${query}`));
  const { versions } = await (await ask('')).json() as { versions: { id: string }[] };
  return Promise.all(versions.map(async ({ id }) => {
    const answer = await ask(`&version=${id}`);
    return answer.ok ? (await answer.json() as { tree: { title: string } }).tree.title : answer.status;
  }));
};
const saveMany = async (save: ReturnType<typeof setUp>['save'], who: typeof ann, count: number) => { for (let revision = 0; revision < count; revision++) await save(who, revision, [tab('a', String(revision))]); };

test('history that can not be stored stays in the database, does not stop the rest, and is tried again', async t => {
  const { gateway, shard, open, save, files, stored } = setUp(t);
  await saveMany(save, ann, 5);
  const waiting = () => open('shard_0').all<{ file: string }>('SELECT file FROM versions WHERE goal IS NOT NULL').map(row => row.file);
  const [bad] = waiting();
  const put = files.put;
  files.put = async (key, bytes) => { if (key.endsWith(bad!)) throw new Error('down'); await put(key, bytes); };
  await assert.rejects(shard('shard_0').storeHistory(), /down/);
  assert.deepEqual([waiting(), stored.size], [[bad], 3]);
  assert.deepEqual(await versionTitles(gateway, ann), ['3', '2', '1', '0']);
  // The file was written, and the server stopped before it noted that.
  files.put = async (key, bytes) => { await put(key, bytes); throw new Error('stopped'); };
  await assert.rejects(shard('shard_0').storeHistory(), /stopped/);
  assert.deepEqual([waiting(), stored.size], [[bad], 4]);
  files.put = put;
  assert.equal(await shard('shard_0').storeHistory(), false);
  assert.deepEqual([waiting(), stored.size], [[], 4]);
  assert.deepEqual(await versionTitles(gateway, ann), ['3', '2', '1', '0']);
  // A file that is missing is only that one version.
  stored.delete([...stored.keys()].find(key => key.endsWith(bad!))!);
  assert.equal((await versionTitles(gateway, ann)).filter(title => title === 404).length, 1);
});

test('more history than fits in one run goes on, and a removal that fails is tried again', async t => {
  const { shard, open, save, files, stored } = setUp(t, 1, undefined, { GOAAL_MAX_VERSIONS: '130' });
  await saveMany(save, ann, 121);
  assert.equal(await shard('shard_0').storeHistory(), true);
  assert.equal(await shard('shard_0').storeHistory(), false);
  assert.equal(stored.size, 120);
  open('shard_0').run("DELETE FROM versions WHERE title IN ('1', '2')");
  const remove = files.delete;
  files.delete = async () => { throw new Error('down'); };
  await assert.rejects(shard('shard_0').storeHistory(), /down/);
  assert.equal(stored.size, 120);
  files.delete = remove;
  await shard('shard_0').storeHistory();
  assert.deepEqual([stored.size, open('shard_0').all('SELECT 1 FROM history_files').length], [118, 118]);
});

// Holds the first file that is written, until `release` is called.
function hold(files: FileContents) {
  const put = files.put;
  let release = () => {};
  const held = new Promise<void>(resolve => { release = resolve; });
  const begun = new Promise<void>(resolve => {
    files.put = async (key, bytes) => { files.put = put; resolve(); await held; await put(key, bytes); };
  });
  return { begun, release };
}

test('a save does not wait for history that is being stored, and a version can be removed meanwhile', async t => {
  const { gateway, shard, open, save, files, stored } = setUp(t, 1, undefined, { GOAAL_MAX_VERSIONS: '1' });
  await saveMany(save, ann, 2);
  const { begun, release } = hold(files);
  const storing = shard('shard_0').storeHistory();
  await begun;
  assert.equal((await save(ann, 2, [tab('a', '2')])).status, 200);
  release();
  await storing;
  await shard('shard_0').storeHistory();
  assert.deepEqual(await versionTitles(gateway, ann), ['1']);
  assert.deepEqual([stored.size, open('shard_0').all('SELECT 1 FROM history_files').length], [1, 1], 'the file of the removed one is gone');
});

test('a workspace can be deleted or moved while its history is being stored', async t => {
  const { gateway, shard, save, files, stored, workspaceOf, tables } = setUp(t, 2);
  await saveMany(save, ann, 3);
  const from = tables.find(ann);
  assert.ok(from.no === undefined);
  const to = from.shardId === 'shard_0' ? 'shard_1' : 'shard_0';
  let held = hold(files);
  let storing = shard(from.shardId).storeHistory();
  await held.begun;
  await gateway.moveWorkspace(workspaceOf(ann), to);
  await shard(to).storeHistory();
  held.release();
  await storing;
  assert.deepEqual(await versionTitles(gateway, ann), ['1', '0']);
  assert.equal(stored.size, 2);

  await saveMany(save, ben, 3);
  const place = tables.find(ben);
  assert.ok(place.no === undefined);
  held = hold(files);
  storing = shard(place.shardId).storeHistory();
  await held.begun;
  const deleting = shard(place.shardId).deleteWorkspace(place.access.workspaceId);
  setTimeout(held.release, 20);
  await Promise.all([deleting, storing]);
  assert.deepEqual([...stored.keys()].filter(key => key.startsWith(place.access.workspaceId)), []);
});

const SIGN_IN = { GOAAL_AUTH: 'openid', GOAAL_AUTH_ISSUER: 'https://sign-in.test', GOAAL_AUTH_AUDIENCE: 'test', GOAAL_AUTH_KEYS: '{"keys":[]}' };

test('two requests to keep the same empty guest leave a workspace that works', async t => {
  let release = (): void => {};
  const firstIsDone = new Promise<void>(done => { release = done; });
  let asked = 0;
  const { gateway, save, read } = setUp(t, 1, control => ({
    // The second request finds the guest before the first is done, and the account after it.
    find: ((who: Parameters<ControlTables['find']>[0], workspaceId?: string) => {
      const place = control.find(who, workspaceId);
      return 'tokenHash' in who && ++asked === 2 ? firstIsDone.then(() => place) : place;
    }) as unknown as ControlTables['find'],
  }), SIGN_IN);
  const { token } = await gateway.addGuest('1.1.1.1');
  const first = gateway.keepGuest(ann, token);
  const second = gateway.keepGuest(ann, token);
  await first;
  release();
  await second;
  assert.equal((await read(ann)).workspace, null);
  assert.equal((await save(ann, 0, [tab('a')])).status, 200);
});

test('a guest keeps the limits of a guest while old files are being removed', async t => {
  const { gateway, tables, shard, open, files } = setUp(t, 1, undefined, { ...SIGN_IN, GOAAL_GUEST_MAX_GOALS: '3' });
  const { token } = await gateway.addGuest('1.1.1.1');
  const who = { tokenHash: hashToken(token) };
  const ask = async (path: string, method: string, body: BodyInit, type: string): Promise<number> =>
    (await gateway.answer(who, new Request(`http://goaal.test/api/${path}`, { method, body, headers: { 'Content-Type': type } }))).status;
  assert.equal(await ask('attachments', 'POST', image(), 'application/octet-stream'), 200);
  open('shard_0').run('UPDATE files SET unused_since = 1');
  const remove = files.delete;
  let go = (): void => {};
  const removing = new Promise<void>(started => {
    files.delete = async key => { await new Promise<void>(done => { go = done; started(); }); await remove(key); };
  });
  const cleaning = shard('shard_0').cleanUp();
  await removing;
  const saving = ask('workspace', 'PUT', JSON.stringify({ revision: 0, workspace: { tabs: ['a', 'b', 'c', 'd'].map(id => tab(id)) } }), 'application/json');
  // Let it get to the workspace while the clean-up has it.
  await new Promise(done => setImmediate(done));
  go();
  await cleaning;
  assert.equal(await saving, 413);
  assert.equal(tables.find(who).no, undefined);
});

for (const [name, values] of [['history', { GOAAL_MAX_HISTORY_MB: '1' }], ['data', { GOAAL_MAX_DATA_MB: '1' }]] as const) {
  test(`with full ${name}, overwriting a goal from long ago keeps what it was`, async t => {
    const { gateway, open, save, read } = setUp(t, 1, undefined, { ...SIGN_IN, ...values });
    // Text that does not get smaller when it is packed.
    const long = (id: string, title: string) => ({ id: `tab_${id}`, tree: { id: `node_${id}`, title, notes: Buffer.from(crypto.getRandomValues(new Uint8Array(15_000))).toString('base64').slice(0, 19_000), children: [] } });
    const old = long('old', 'Important');
    await save(ann, 0, [old, long('busy', '0')]);
    open('shard_0').run("UPDATE goals SET saved_at = saved_at - ? WHERE id = 'tab_old'", DAY);
    const others = (index: number) => ['b1', 'b2', 'b3', 'b4'].map(id => long(id, String(index)));
    const { revision } = await read(ann);
    let at = revision;
    for (let index = 0; index < 20; index++) at = (await save(ann, at, [old, long('busy', String(index)), ...others(index)])).body.revision;
    const versions = async (id: string): Promise<{ title: string }[]> => (await (await gateway.answer(ann, new Request(`http://goaal.test/api/goal-history?goalId=${id}`))).json() as { versions: { title: string }[] }).versions;
    const { tabs } = (await read(ann)).workspace;
    assert.equal((await save(ann, at, [long('old', 'Overwritten'), ...tabs.slice(1)])).status, 200);
    assert.deepEqual((await versions('tab_old')).map(version => version.title), ['Important']);
    const kept = (await Promise.all(['busy', 'b1', 'b2', 'b3', 'b4'].map(id => versions(`tab_${id}`)))).flat().length;
    assert.ok(kept > 0 && kept < 95, `it was full: ${kept} of 95 are left`);
  });
}
