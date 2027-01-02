// The gateway and the databases behind it: who may reach which workspace, and what a shard keeps.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readSettings } from '../../src/config.ts';
import { hashToken } from '../../src/helpers/@accessToken.ts';
import { createGateway } from '../../src/models/gateway.ts';
import { createShard } from '../../src/models/shard.ts';
import type { Shard } from '../../src/models/shard.ts';
import type { FileContents } from '../../src/models/workspace-files.ts';
import { createControlTables } from '../../src/models/sqlite/control-tables.ts';
import type { ControlTables } from '../../src/models/sqlite/control-tables.ts';
import { openDatabase } from '../../src/models/sqlite/database.ts';
import type { SqlDatabase } from '../../src/models/sqlite/database.ts';
import { SAMPLE_TAB_PREFIX, TEMPLATES } from '../../src/shared/templates.ts';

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
  const gateway = createGateway({ control: () => ({ ...tables, ...change(tables) }), shard, listen: (id, access) => shard(id).listen(access, id) });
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

test('only members reach a workspace, and one who may only read can not change it', async t => {
  const { gateway, open, call, save, read } = setUp(t, 2);
  await read(ann);
  await read(ben);
  const { id: team } = await gateway.makeWorkspace(ann, 'Team');
  await save(ann, 0, [tab('a', 'Team plan')], undefined, team);
  for (const workspaceId of [team, 'w_made_up']) await assert.rejects(read(ben, workspaceId), refused(404));
  await assert.rejects(gateway.callTool(ben, 'list_goals', {}, team), refused(404));
  // Naming a workspace does not make an account.
  await assert.rejects(read(person('stranger'), team), refused(404));
  assert.equal(open('control').all('SELECT * FROM users').length, 2);

  const [{ user_id: benId }] = open('control').all<{ user_id: string }>("SELECT user_id FROM sign_ins WHERE provider_subject = 'ben'");
  // Someone who is in it, but without a word about what they may do, may do nothing.
  open('control').run("INSERT INTO members (workspace_id, user_id, role, joined_at) VALUES (?, ?, 'member', 1)", team, benId);
  assert.equal((await call(ben, 'GET', undefined, team)).status, 403);
  open('control').run('DELETE FROM members WHERE user_id = ? AND workspace_id = ?', benId, team);
  const { code } = await gateway.invite(ann, team, { read: true, write: false, name: 'Ann' });
  await gateway.acceptInvite(ben, code, 'Ben');
  assert.equal((await read(ben, team)).workspace.tabs[0].tree.title, 'Team plan');
  assert.equal((await save(ben, 1, [tab('a', 'Changed')], undefined, team)).status, 403);
  assert.match((await gateway.callTool(ben, 'rename_goal', { title: 'Changed' }, team)).error!, /not change/);

  // They read the chats and the work, and changes none of it.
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
  await gateway.setPerson(ann, team, benId, { write: true });
  const { revision } = await read(ben, team);
  assert.equal((await save(ben, revision, [tab('a', 'Changed')], undefined, team)).status, 200);
  assert.equal((await read(ben)).workspace, null, 'their own workspace is still the one without a name');
  // Out at once.
  await gateway.removePerson(ann, team, benId);
  await assert.rejects(read(ben, team), refused(404));
});

test('nothing can be saved in the sample goal of a guest while they sign in, and it opens again when that fails', async t => {
  let during: () => Promise<unknown> = async () => {};
  let fails = false;
  const { gateway, save, read } = setUp(t, 1, control => ({
    keepGuest: (async (...args: Parameters<ControlTables['keepGuest']>) => {
      await during();
      if (fails) throw new Error('No answer.');
      return control.keepGuest(...args);
    }) as never,
  }), { GOAAL_AUTH: 'openid', GOAAL_AUTH_ISSUER: 'https://sign-in.test', GOAAL_AUTH_AUDIENCE: 'goaal-test', GOAAL_AUTH_KEYS_URL: 'https://sign-in.test/keys' });
  await save(ann, 0, [tab('a')]);
  const { token } = await gateway.addGuest('192.0.2.1');
  const guest = { tokenHash: hashToken(token) } as never;
  await save(guest, 0, [{ id: `${SAMPLE_TAB_PREFIX}x`, tree: structuredClone(TEMPLATES.webapp) as never }]);
  const answers: number[] = [];
  const saveMore = async () => { answers.push(await save(guest, 1, [tab('b')]).then(({ status }) => status, error => error.status)); };

  during = saveMore;
  fails = true;
  await assert.rejects(gateway.keepGuest(ann, token), /No answer/);
  fails = false;
  assert.equal((await read(guest)).workspace.tabs.length, 1);
  await gateway.keepGuest(ann, token);
  assert.deepEqual(answers.map(status => status >= 400), [true, true]);
  await assert.rejects(read(guest), refused(401));
});

test('a new key for agents works, also when their list can not be changed', async t => {
  const { gateway, shard, save, workspaceOf, tables } = setUp(t);
  await save(ann, 0, [tab('a')]);
  const place = tables.find(ann);
  assert.ok(place.no === undefined);
  shard(place.shardId).disconnectAgents = () => { throw new Error('This shard does not answer.'); };
  t.mock.method(console, 'error', () => {});
  const { token } = await gateway.addAgents(ann);
  assert.equal((await gateway.find({ tokenHash: hashToken(token) })).access.workspaceId, workspaceOf(ann));
  await gateway.endAgents(ann);
  await assert.rejects(gateway.find({ tokenHash: hashToken(token) }), refused(401));
});
