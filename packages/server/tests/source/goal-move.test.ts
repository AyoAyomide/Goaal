// Moving goals between two workspaces in two databases, when something fails or changes on the way.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readSettings } from '../../src/config.ts';
import { hashToken } from '../../src/helpers/@accessToken.ts';
import { createGateway } from '../../src/models/gateway.ts';
import { createShard } from '../../src/models/shard.ts';
import type { Shard } from '../../src/models/shard.ts';
import { createControlTables } from '../../src/models/sqlite/control-tables.ts';
import { openDatabase } from '../../src/models/sqlite/database.ts';
import type { SqlDatabase } from '../../src/models/sqlite/database.ts';
import type { FileContents } from '../../src/models/workspace-files.ts';
import { image, imageRecord } from '../goal-suite.ts';

const ann = { provider: 'https://sign-in.test', subject: 'ann' };
const goal = (id: string, title = id) => ({ id: `tab_${id}`, tree: { id: `node_${id}`, title, children: [{ id: `node_${id}1`, title: 'Task' }] } });
const STEPS = ['hasGoal', 'leaveGoal', 'goalRows', 'removeMoved', 'beginArrival', 'copyFiles', 'addRows', 'finishArrival', 'cancelArrival'] as const;
const SIGN_IN = { GOAAL_AUTH: 'openid', GOAAL_AUTH_ISSUER: 'https://sign-in.test', GOAAL_AUTH_AUDIENCE: 'goaal-test', GOAAL_AUTH_KEYS_URL: 'https://sign-in.test/keys' };

async function setUp(t: TestContext, values: object = {}) {
  const folder = mkdtempSync(join(tmpdir(), 'goaal-goal-move-'));
  const databases: Record<string, SqlDatabase> = {};
  const open = (name: string) => databases[name] ??= openDatabase(join(folder, `${name}.db`));
  t.after(() => {
    for (const database of Object.values(databases)) database.close();
    rmSync(folder, { recursive: true, force: true, maxRetries: 5 });
  });
  const settings = readSettings({ ...SIGN_IN, GOAAL_SHARDS: '2', ...values });
  const stored = new Map<string, Uint8Array>();
  const files: FileContents = {
    put: async (key, bytes) => { stored.set(key, bytes); }, get: async key => stored.get(key) ?? null, delete: async key => { stored.delete(key); },
    deleteAll: async id => { for (const key of stored.keys()) if (key.startsWith(`${id}/`)) stored.delete(key); },
  };
  const control = createControlTables(open('control'), settings);
  const shards: Record<string, Shard> = {};
  const real = (id: string) => shards[id] ??= createShard(open(id), settings, files);
  // What happens around each step of a move.
  let around: (step: string, run: () => Promise<unknown>) => Promise<unknown> = (_, run) => run();
  const shard = (id: string) => new Proxy(real(id), { get: (target, name: keyof Shard) => (STEPS as readonly string[]).includes(name)
    ? (...args: unknown[]) => around(name, async () => (target[name] as (...args: unknown[]) => unknown)(...args)) : target[name] });
  const gateway = createGateway({ control: () => control, shard, listen: (id, access, until) => shard(id).listen(access, id, until) });
  const ask = async (who: object, method: string, path: string, body?: unknown, workspaceId?: string) => {
    const isBytes = body instanceof Uint8Array;
    const response = await gateway.answer(who as never, new Request(`http://goaal.test/api/${path}`, {
      method, ...(body === undefined ? {} : { body: (isBytes ? body : JSON.stringify(body)) as BodyInit, headers: { 'Content-Type': isBytes ? 'application/octet-stream' : 'application/json' } }),
    }), workspaceId);
    return { status: response.status, body: await response.json() as any };
  };
  await ask(ann, 'GET', 'workspace');
  const [{ id: from }] = await gateway.workspaces(ann);
  const { id: to } = await gateway.makeWorkspace(ann, 'Team');
  const places = open('control').all<{ shard: string }>('SELECT shard_id AS shard FROM workspaces');
  assert.equal(new Set(places.map(row => row.shard)).size, 2, 'in two databases');
  const tabs = async (id: string) => (await ask(ann, 'GET', 'workspace', undefined, id)).body.workspace?.tabs ?? [];
  const tool = async (id: string, name: string, args: object = {}) => {
    const { result, error } = await gateway.callTool(ann, name, { ...args }, id);
    if (error !== undefined) throw new Error(error);
    return JSON.parse(result!);
  };
  return { gateway, control, open, real, stored, ask, from, to, tabs, tool, set: (next: typeof around) => { around = next; }, move: (goals: string[]) => gateway.moveGoals(ann, { from, to, goals }) };
}

// A goal with a file, a chat, work and an earlier version.
async function fill({ ask, tool }: Awaited<ReturnType<typeof setUp>>, id: string) {
  const { body: { sha256 } } = await ask(ann, 'POST', 'attachments', image(), id);
  const full = goal('m', 'Moves') as any;
  full.tree.attachments = [imageRecord(sha256)];
  assert.equal((await ask(ann, 'PUT', 'workspace', { revision: 0, workspace: { tabs: [full] } }, id)).status, 200);
  await tool(id, 'goaal_chat_create_thread', { taskId: 'node_m1', userId: 'ann', request: 'Go', acceptanceCriteria: ['Done'] });
  await tool(id, 'claim_task', { taskId: 'node_m1', providerHandle: 'claude', agentName: 'max' });
  await tool(id, 'rename_goal', { title: 'Moves on' });
  return sha256 as string;
}
async function whole({ ask, tool }: Awaited<ReturnType<typeof setUp>>, id: string, sha256: string): Promise<void> {
  assert.equal((await ask(ann, 'GET', 'workspace', undefined, id)).body.workspace.tabs[0].tree.title, 'Moves on');
  const response = await tool(id, 'list_attachments', { targetId: 'node_m' });
  assert.equal(response.attachments.length, 1);
  assert.ok((await tool(id, 'get_attachment', { targetId: 'node_m', attachmentId: response.attachments[0].id })).attachment.content);
  assert.equal((await tool(id, 'get_task_work', { taskId: 'node_m1' })).workingNow, 'max');
  assert.equal((await tool(id, 'goaal_chat_get_thread', { taskId: 'node_m1' })).thread.messages[0].body, 'Go');
  assert.equal((await ask(ann, 'GET', 'goal-history?goalId=tab_m', undefined, id)).body.versions.length, 2);
  assert.match(sha256, /^[0-9a-f]{64}$/);
}

test('a goal is never lost or halfway, wherever a move stops, and moving it again finishes it', async t => {
  const count = await (async () => {
    const server = await setUp(t);
    const sha256 = await fill(server, server.from);
    let steps = 0;
    server.set((_, run) => { steps++; return run(); });
    assert.deepEqual(await server.move(['tab_m']), ['tab_m']);
    await whole(server, server.to, sha256);
    assert.deepEqual(await server.tabs(server.from), []);
    return steps;
  })();
  assert.ok(count >= 9, String(count));
  t.mock.method(console, 'error', () => {});
  for (let stopAt = 1; stopAt <= count; stopAt++) {
    // Before the step, and after it: then its answer got lost.
    for (const isDone of [false, true]) {
      const server = await setUp(t);
      const sha256 = await fill(server, server.from);
      let step = 0;
      // Nothing answers from there on, also not to clean up.
      server.set(async (_, run) => {
        if (++step < stopAt) return run();
        if (step === stopAt && isDone) await run();
        throw new Error('No answer.');
      });
      const label = `step ${stopAt} of ${count}${isDone ? ', done' : ''}`;
      await assert.rejects(server.move(['tab_m']), /No answer/, label);
      server.set((_, run) => run());
      const [before, after] = [await server.tabs(server.from), await server.tabs(server.to)];
      assert.ok(before.length + after.length >= 1, `${label}: lost`);
      for (const [tabs, id] of [[before, server.from], [after, server.to]] as const) if (tabs.length) await whole(server, id, sha256);
      assert.deepEqual(await server.move(['tab_m']), ['tab_m'], label);
      assert.deepEqual([(await server.tabs(server.from)).length, (await server.tabs(server.to)).length], [0, 1], label);
      await whole(server, server.to, sha256);
    }
  }
});

test('what someone changes while a goal moves goes along', async t => {
  for (const step of ['leaveGoal', 'goalRows', 'finishArrival', 'removeMoved']) {
    for (const what of ['rename', 'message'] as const) {
      const server = await setUp(t);
      await fill(server, server.from);
      let isChanged = false;
      server.set(async (name, run) => {
        const answer = name === 'removeMoved' ? undefined : await run();
        if (name === step && !isChanged) {
          isChanged = true;
          if (what === 'rename') await server.tool(server.from, 'rename_goal', { title: 'Newest' });
          else await server.tool(server.from, 'goaal_chat_append_message', { taskId: 'node_m1', authorKind: 'user', authorId: 'ann', clientRequestId: 'new', body: 'Newest' });
        }
        return name === 'removeMoved' ? run() : answer;
      });
      assert.deepEqual(await server.move(['tab_m']), ['tab_m'], `${step} ${what}`);
      server.set((_, run) => run());
      assert.deepEqual(await server.tabs(server.from), []);
      const [tab, ...more] = await server.tabs(server.to);
      assert.equal(more.length, 0);
      if (what === 'rename') assert.equal(tab.tree.title, 'Newest', step);
      else assert.equal((await server.tool(server.to, 'goaal_chat_get_thread', { taskId: 'node_m1' })).thread.messages.at(-1).body, 'Newest', step);
    }
  }
  // Also after a stop, when it is in both places.
  const stopped = await setUp(t);
  await fill(stopped, stopped.from);
  stopped.set(async (name, run) => { if (name === 'removeMoved' || name === 'cancelArrival') throw new Error('No answer.'); return run(); });
  await assert.rejects(stopped.move(['tab_m']), /No answer/);
  stopped.set((_, run) => run());
  await stopped.tool(stopped.from, 'rename_goal', { title: 'Newest' });
  assert.deepEqual(await stopped.move(['tab_m']), ['tab_m']);
  assert.deepEqual([(await stopped.tabs(stopped.from)).length, (await stopped.tabs(stopped.to)).map((tab: any) => tab.tree.title)], [0, ['Newest']]);
  // When both were changed, both stay.
  const twice = await setUp(t);
  await fill(twice, twice.from);
  twice.set(async (name, run) => { if (name === 'removeMoved' || name === 'cancelArrival') throw new Error('No answer.'); return run(); });
  await assert.rejects(twice.move(['tab_m']), /No answer/);
  twice.set((_, run) => run());
  for (const id of [twice.from, twice.to]) await twice.tool(id, 'rename_goal', { title: `In ${id}` });
  await assert.rejects(twice.move(['tab_m']), (error: any) => error.code === 'taken');
  assert.deepEqual([...await twice.tabs(twice.from), ...await twice.tabs(twice.to)].map((tab: any) => tab.tree.title), [`In ${twice.from}`, `In ${twice.to}`]);
  // One that changes each time stays, and nothing of it is left in the other place.
  const server = await setUp(t);
  await fill(server, server.from);
  let number = 0;
  server.set(async (name, run) => {
    if (name === 'removeMoved') await server.tool(server.from, 'rename_goal', { title: `Again ${++number}` });
    return run();
  });
  await assert.rejects(server.move(['tab_m']), /changes all the time/);
  server.set((_, run) => run());
  assert.deepEqual([(await server.tabs(server.from)).map((tab: any) => tab.tree.title), await server.tabs(server.to)], [['Again 3'], []]);
});

test('several moves of one goal at once never lose or copy it', async t => {
  t.mock.method(console, 'error', () => {});
  // Every order in which the steps of two or three moves can follow each other, as the numbers of a seed.
  for (let seed = 0; seed < 150; seed++) {
    const server = await setUp(t);
    await fill(server, server.from);
    const { id: other } = await server.gateway.makeWorkspace(ann, 'Other');
    let random = seed * 7919 + 1;
    const next = (): number => { random = (random * 48271) % 2147483647; return random / 2147483647; };
    // Each step waits its turn, in an order of its own for each seed.
    server.set(async (_, run) => {
      for (let turns = Math.floor(next() * 6); turns > 0; turns--) await new Promise(setImmediate);
      const answer = await run();
      for (let turns = Math.floor(next() * 6); turns > 0; turns--) await new Promise(setImmediate);
      return answer;
    });
    const places = seed % 3 === 0 ? [server.to, server.to] : seed % 3 === 1 ? [server.to, other] : [server.to, other, server.to];
    const results = await Promise.allSettled(places.map(to => server.gateway.moveGoals(ann, { from: server.from, to, goals: ['tab_m'] })));
    server.set((_, run) => run());
    const found = (await Promise.all([server.from, server.to, other].map(server.tabs))).flat();
    const label = `seed ${seed}: ${results.map(result => result.status === 'fulfilled' ? 'moved' : (result.reason as Error).message).join(', ')}`;
    assert.equal(found.length, 1, label);
    assert.equal(found[0].tree.title, 'Moves on', label);
  }
});

test('the same move twice: the slow one does not take back what the other one finished', async t => {
  const server = await setUp(t);
  const sha256 = await fill(server, server.from);
  let isFirst = true;
  let second: string[] = [];
  // The first one stops right before it removes the goal from where it was. The second one does that.
  server.set(async (name, run) => {
    if (name === 'removeMoved' && isFirst) {
      isFirst = false;
      second = await server.move(['tab_m']);
    }
    return run();
  });
  assert.deepEqual(await server.move(['tab_m']), ['tab_m']);
  assert.deepEqual(second, ['tab_m']);
  server.set((_, run) => run());
  assert.deepEqual([(await server.tabs(server.from)).length, (await server.tabs(server.to)).length], [0, 1]);
  await whole(server, server.to, sha256);
});

test('what someone may do is asked again when their request came in slowly', async t => {
  const { gateway, ask, to } = await setUp(t);
  await ask(ann, 'PUT', 'workspace', { revision: 0, workspace: { tabs: [goal('a', 'Secret')], folders: [] } }, to);
  const ben = { provider: ann.provider, subject: 'ben' };
  await gateway.acceptInvite(ben, (await gateway.invite(ann, to, { read: true, write: true, name: 'Ann' })).code, 'Ben');
  const { me } = await gateway.people(ben, to);
  const text = new TextEncoder().encode(JSON.stringify({ name: 'list_goals', input: {} }));
  let finish = (): void => {};
  const body = new ReadableStream({ start(stream) { stream.enqueue(text.slice(0, 5)); finish = () => { stream.enqueue(text.slice(5)); stream.close(); }; } });
  const answer = gateway.answer(ben, new Request('http://goaal.test/api/call', { method: 'POST', body, duplex: 'half' } as RequestInit), to);
  answer.catch(() => {});
  await new Promise(setImmediate);
  await gateway.removePerson(ann, to, me);
  finish();
  await assert.rejects(answer, (error: any) => error.status === 404);
  const large = new Request('http://goaal.test/api/call', { method: 'POST', body: 'x'.repeat(2000) });
  await assert.rejects(gateway.answer(ann, large, to, 1000), (error: any) => error.status === 413);
});

test('limits of the place where goals go, and a large history in files', async t => {
  const server = await setUp(t, { GOAAL_MAX_GOALS: '2', GOAAL_HISTORY_HOURS: '0' });
  await server.ask(ann, 'PUT', 'workspace', { revision: 0, workspace: { tabs: [goal('a'), goal('b')], folders: [] } }, server.to);
  await fill(server, server.from);
  await assert.rejects(server.move(['tab_m']), (error: any) => error.status === 413);
  assert.deepEqual([(await server.tabs(server.from)).length, (await server.tabs(server.to)).length], [1, 2]);
  await server.tool(server.to, 'close_goal', { tabId: 'tab_a' });
  for (let index = 0; index < 60; index++) {
    await server.tool(server.from, 'goaal_chat_append_message', { taskId: 'node_m1', authorKind: 'user', authorId: 'ann', clientRequestId: `r${index}`, body: `Message ${index}` });
    await server.tool(server.from, 'rename_goal', { title: `Title ${index}` });
  }
  for (const id of ['shard_0', 'shard_1']) while (await server.real(id).storeHistory()) { /* There is more. */ }
  const history = async (id: string) => (await server.ask(ann, 'GET', 'goal-history?goalId=tab_m', undefined, id)).body.versions;
  const before = await history(server.from);
  assert.deepEqual(await server.move(['tab_m']), ['tab_m']);
  const after = await history(server.to);
  assert.deepEqual(after.map((one: any) => one.savedAt), before.map((one: any) => one.savedAt));
  const oldest = after.at(-1);
  const { status, body } = await server.ask(ann, 'GET', `goal-history?goalId=tab_m&version=${encodeURIComponent(oldest.id ?? oldest.version)}`, undefined, server.to);
  assert.equal(status, 200, JSON.stringify(body));
  assert.ok((await server.tool(server.to, 'goaal_chat_search', { query: 'Message 41', goalId: 'tab_m' })).messages.length > 0);
  // The whole workspace can go to another database after that, with who is in it.
  const { code } = await server.gateway.invite(ann, server.to, { read: true, write: true, name: 'Ann' });
  const ben = { provider: ann.provider, subject: 'ben' };
  await server.gateway.acceptInvite(ben, code, 'Ben');
  const other = server.open('control').all<{ shard: string }>('SELECT shard_id AS shard FROM workspaces WHERE id = ?', server.to)[0]!.shard === 'shard_0' ? 'shard_1' : 'shard_0';
  await server.gateway.moveWorkspace(server.to, other);
  assert.equal((await server.ask(ben, 'GET', 'workspace', undefined, server.to)).body.workspace.tabs.length, 2);
  assert.equal((await history(server.to)).length, before.length);
});

test('a goal with much history does not cost other goals theirs', async t => {
  const { ask, tool, from, to, move } = await setUp(t, { GOAAL_MAX_HISTORY_MB: '1', GOAAL_MAX_VERSIONS: '50' });
  await ask(ann, 'PUT', 'workspace', { revision: 0, workspace: { tabs: [goal('o', 'Old')], folders: [] } }, to);
  for (let index = 0; index < 5; index++) await tool(to, 'rename_goal', { tabId: 'tab_o', title: `Old ${index}` });
  await tool(to, 'set_notes', { nodeId: 'node_o1', notes: randomBytes(14_000).toString('base64') });
  for (let index = 0; index < 10; index++) await tool(to, 'rename_goal', { tabId: 'tab_o', title: `Older ${index}` });
  await ask(ann, 'PUT', 'workspace', { revision: 0, workspace: { tabs: [goal('n', 'New')] } }, from);
  for (let index = 0; index < 20; index++) {
    const { revision, workspace } = (await ask(ann, 'GET', 'workspace', undefined, from)).body;
    workspace.tabs[0].tree.children = Array.from({ length: 6 }, (_, child) => ({ id: `node_n${child}`, title: 'Task', notes: randomBytes(12_000).toString('base64') }));
    assert.equal((await ask(ann, 'PUT', 'workspace', { revision, workspace }, from)).status, 200);
  }
  const versions = async (id: string, place: string) => (await ask(ann, 'GET', `goal-history?goalId=${id}`, undefined, place)).body.versions.length as number;
  const [old, all] = [await versions('tab_o', to), await versions('tab_n', from)];
  assert.deepEqual(await move(['tab_n']), ['tab_n']);
  const arrived = await versions('tab_n', to);
  assert.ok(arrived > 5 && arrived < all, `${arrived} of ${all}`);
  await tool(to, 'rename_goal', { tabId: 'tab_n', title: 'New 2' });
  assert.equal(await versions('tab_o', to), old);
});

test('an account that ends while its workspace is moved to another database closes it', async t => {
  const { gateway, control, open, to, ask } = await setUp(t);
  const ben = { provider: ann.provider, subject: 'ben' };
  await ask(ann, 'PUT', 'workspace', { revision: 0, workspace: { tabs: [goal('a')], folders: [] } }, to);
  await gateway.acceptInvite(ben, (await gateway.invite(ann, to, { read: true, write: true, name: 'Ann' })).code, 'Ben');
  for (const isDone of [true, false]) {
    const shardOf = () => open('control').all<{ shard: string }>('SELECT shard_id AS shard FROM workspaces WHERE id = ?', to)[0]!.shard;
    const move = control.startMove(to, shardOf() === 'shard_0' ? 'shard_1' : 'shard_0');
    assert.ok(move && 'run' in move);
    if (isDone) { control.cancelMove(move.run); assert.equal((await gateway.people(ben, to)).people.length, 2); continue; }
    await gateway.deleteAccount(ann);
    control.cancelMove(move.run);
    await assert.rejects(gateway.people(ben, to), (error: any) => error.status === 404);
  }
});

test('the goals of a guest go to the drafts of an account in another database, also after a stop', async t => {
  for (const stopAt of ['', 'beginArrival', 'finishArrival', 'removeMoved']) {
    const server = await setUp(t);
    await server.ask(ann, 'PUT', 'workspace', { revision: 0, workspace: { tabs: [goal('own', 'Own')] } }, server.from);
    const { token } = await server.gateway.addGuest('192.0.2.1');
    const guest = { tokenHash: hashToken(token) };
    await server.ask(guest, 'PUT', 'workspace', { revision: 0, workspace: { tabs: [goal('g', 'Guest'), goal('h', 'Guest too')] } });
    if (stopAt) {
      t.mock.method(console, 'error', () => {});
      server.set(async (name, run) => { if (name === stopAt) throw new Error('No answer.'); return run(); });
      await assert.rejects(server.gateway.keepGuest(ann, token), /No answer/);
      server.set((_, run) => run());
      // The guest can go on, and nothing is gone.
      assert.equal((await server.ask(guest, 'GET', 'workspace')).body.workspace.tabs.length, 2);
    }
    await server.gateway.keepGuest(ann, token);
    assert.deepEqual((await server.tabs(server.from)).map((tab: any) => tab.tree.title), ['Own', 'Guest', 'Guest too'], stopAt);
    assert.equal((await server.gateway.workspaces(ann)).length, 2);
    await assert.rejects(server.ask(guest, 'GET', 'workspace'), (error: any) => error.status === 401);
    await server.gateway.keepGuest(ann, token);
  }
});

test('a guest whose goals do not fit in the drafts keeps them in a workspace', async t => {
  const server = await setUp(t, { GOAAL_MAX_GOALS: '2' });
  await server.ask(ann, 'PUT', 'workspace', { revision: 0, workspace: { tabs: [goal('a'), goal('b')] } }, server.from);
  const { token } = await server.gateway.addGuest('192.0.2.1');
  await server.ask({ tokenHash: hashToken(token) }, 'PUT', 'workspace', { revision: 0, workspace: { tabs: [goal('g', 'Guest')] } });
  await server.gateway.keepGuest(ann, token);
  const list = await server.gateway.workspaces(ann);
  assert.deepEqual(list.map(({ name, kind, goals }) => [name, kind, goals]), [['', 'drafts', 2], ['Team', 'workspace', 0], ['Guest goals', 'workspace', 1]]);
});

test('a goal that does not fit says so, and the guest who has it can still sign in', async t => {
  const server = await setUp(t, { GOAAL_MAX_DATA_MB: '1', GOAAL_GUEST_MAX_DATA_MB: '1' });
  const large = (id: string) => ({ id: `tab_${id}`, tree: { id: `node_${id}`, title: id, children: Array.from({ length: 48 }, (_, index) => ({ id: `node_${id}${index}`, title: 'Task', notes: 'y'.repeat(18_600) })) } });
  const chat = async (who: object) => {
    const call = async (name: string, args: object) => { const { error } = await server.gateway.callTool(who as never, name, { ...args } as never); assert.equal(error, undefined); };
    await call('goaal_chat_create_thread', { taskId: 'node_g1', userId: 'u', request: 'Go', acceptanceCriteria: ['Done'] });
    for (let index = 0; index < 25; index++) await call('goaal_chat_append_message', { taskId: 'node_g1', authorKind: 'user', authorId: 'u', clientRequestId: `r${index}`, body: 'x'.repeat(18_000) });
  };
  assert.equal((await server.ask(ann, 'PUT', 'workspace', { revision: 0, workspace: { tabs: [large('t')], folders: [] } }, server.to)).status, 200);
  assert.equal((await server.ask(ann, 'PUT', 'workspace', { revision: 0, workspace: { tabs: [goal('g')] } }, server.from)).status, 200);
  await chat(ann);
  await assert.rejects(server.move(['tab_g']), (error: any) => error.status === 413 && /make room/.test(error.message));
  assert.deepEqual([(await server.tabs(server.from)).length, (await server.tabs(server.to)).length], [1, 1]);

  const kim = { provider: ann.provider, subject: 'kim' };
  assert.equal((await server.ask(kim, 'PUT', 'workspace', { revision: 0, workspace: { tabs: [large('k')] } })).status, 200);
  const { token } = await server.gateway.addGuest('192.0.2.1');
  const guest = { tokenHash: hashToken(token) };
  await server.ask(guest, 'PUT', 'workspace', { revision: 0, workspace: { tabs: [goal('g', 'Guest')] } });
  await chat(guest);
  await server.gateway.keepGuest(kim, token);
  assert.deepEqual((await server.gateway.workspaces(kim)).map(({ name, goals }) => [name, goals]), [['', 1], ['Guest goals', 1]]);
});

test('an account from 2.3.1 with two personal places has one for drafts, and the other is a workspace', async t => {
  const { control, open, gateway, to } = await setUp(t);
  open('control').run("UPDATE workspaces SET kind = 'personal', name = 'Guest goals' WHERE id = ?", to);
  assert.deepEqual(control.workspaces(ann).map(({ kind }) => kind), ['drafts', 'drafts']);
  createControlTables(open('control'), readSettings({ ...SIGN_IN, GOAAL_SHARDS: '2' }));
  assert.deepEqual(control.workspaces(ann).map(({ name, kind }) => [name, kind]), [['', 'drafts'], ['Guest goals', 'workspace']]);
  await gateway.renameWorkspace(ann, to, 'Mine');
});
