// The server on Cloudflare's runtime: the shared tests, and what only Cloudflare has.
import { SELF, env, runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test';
import { afterEach, describe, expect, it, vi } from 'vitest';
import worker, { gatewayOf } from '../../src/cloudflare/index.ts';
import type { ControlDatabase, ShardDatabase, WorkerEnv } from '../../src/cloudflare/index.ts';
import { chatTests } from '../chat-suite.ts';
import { goalTests, identityOf, image, request, signedIn, signInTests } from '../goal-suite.ts';
import { guestTests } from '../guest-suite.ts';
import { storageTests } from '../storage-suite.ts';
import { historyTests } from '../history-suite.ts';
import type { HistoryServer } from '../history-suite.ts';
import { moveTests, setUpMove } from '../move-suite.ts';
import type { MoveServer } from '../move-suite.ts';

const twoShards = env.GOAAL_SHARDS === '2';
const control = env.CONTROL.get(env.CONTROL.idFromName('control'));
const stubOf = (shardId: string) => env.SHARDS.get(env.SHARDS.idFromName(shardId));
async function sql(user: string, text: string) {
  const place = await control.find(identityOf(user));
  if (place.no !== undefined) throw new Error(place.no);
  return runInDurableObject(stubOf(place.shardId), (_, state) => state.storage.sql.exec(text.replaceAll(':workspace', place.access.workspaceId)).toArray());
}
// Runs what a shard does by itself. Its cleaning runs once a day.
async function wake(shardId: string, isNextDay = false): Promise<void> {
  if (isNextDay) await runInDurableObject(stubOf(shardId), (_, state) => state.storage.delete('cleanUpAt'));
  expect(await runDurableObjectAlarm(stubOf(shardId))).toBe(true);
}
const server: HistoryServer = {
  keys: { trusted: env.TEST_PRIVATE_KEY, other: env.OTHER_PRIVATE_KEY },
  call: (...parts) => request(asked => SELF.fetch(asked), 'https://goaal.test', ...parts),
  tool: (user, name, args) => gatewayOf(env).callTool(identityOf(user), name, args),
  toolWith: (who, name, args) => gatewayOf(env).callTool(who, name, args),
  database: (name, text) => moveServer.sql(name, text),
  fileNames: async workspaceId => (await env.FILES!.list({ prefix: `${workspaceId}/` })).objects.map(file => file.key.split('/')[1]!),
  // As the server does it by itself, every day.
  removeGuests: async () => { expect(await runDurableObjectAlarm(control)).toBe(true); },
  storeHistory: wake,
  sql,
};
const moveServer: MoveServer = {
  databases: { control: () => control, shard: stubOf },
  sql: (name, text) => runInDurableObject<ControlDatabase | ShardDatabase, any[]>(name === 'control' ? control : stubOf(name), (_, state) => state.storage.sql.exec(text).toArray()),
};
const statusWith = async (changes: Partial<WorkerEnv>): Promise<number> => {
  const { token } = await signedIn(server);
  return (await worker.fetch(new Request('https://goaal.test/api/workspace', { headers: { Authorization: `Bearer ${token}` } }), { ...env, ...changes })).status;
};

afterEach(() => vi.restoreAllMocks());

describe('goals and chats', () => { for (const [name, run] of Object.entries({ ...goalTests, ...chatTests })) it(name, () => run(() => signedIn(server))); });
describe('sign-in', () => { for (const [name, run] of Object.entries(signInTests)) it(name, () => run(server)); });

describe('guests', () => { for (const [name, run] of Object.entries({ ...guestTests, ...storageTests, ...historyTests })) it(name, () => run(server)); });

// Some move a workspace about 50 times.
describe.runIf(twoShards)('moving to another shard', () => { for (const [name, run] of Object.entries(moveTests)) it(name, () => run(moveServer), 60_000); });

describe('on Cloudflare', () => {
  it.runIf(twoShards)('finishes a move that stopped, after an hour', async () => {
    const sam = await (await setUpMove(moveServer)).person();
    const from = await sam.place();
    const to = from === 'shard_0' ? 'shard_1' : 'shard_0';
    const before = await sam.rows(from);
    await control.startMove(sam.id, to);
    expect((await sam.call('GET')).status).toBe(503);
    // It may still be running.
    expect(await runDurableObjectAlarm(control)).toBe(true);
    expect((await sam.call('GET')).status).toBe(503);
    await moveServer.sql('control', 'UPDATE moves SET started_at = 1');
    expect(await runDurableObjectAlarm(control)).toBe(true);
    await sam.settled(to, before);
    // The next one finds no move, and is then not needed within the hour anymore.
    expect(await runDurableObjectAlarm(control)).toBe(true);
    const alarm = await runInDurableObject(control, (_, state) => state.storage.getAlarm());
    expect(alarm === null || alarm > Date.now() + 23 * 60 * 60 * 1000).toBe(true);
  });

  it('looks for old guests every day, as long as there are any', async () => {
    await SELF.fetch('https://goaal.test/api/guest', { method: 'POST', headers: { 'CF-Connecting-IP': '10.9.9.9' } });
    const alarm = () => runInDurableObject(control, (_, state) => state.storage.getAlarm());
    expect(await alarm()).toBeLessThanOrEqual(Date.now() + 24 * 60 * 60 * 1000);
    expect(await runDurableObjectAlarm(control)).toBe(true);
    expect(await alarm()).toBeGreaterThan(Date.now());
    await moveServer.sql('control', 'UPDATE users SET expires_at = 1 WHERE is_guest = 1');
    expect(await runDurableObjectAlarm(control)).toBe(true);
    // More than 100 would need another one, soon.
    expect(await moveServer.sql('control', 'SELECT 1 FROM users WHERE is_guest = 1')).toEqual([]);
    await runDurableObjectAlarm(control);
    expect(await alarm()).toBeNull();
  });

  it('answers nobody while sign-in is off or not set up', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(await statusWith({})).toBe(200);
    for (const name of ['GOAAL_AUTH_ISSUER', 'GOAAL_AUTH_AUDIENCE', 'GOAAL_AUTH_KEYS'] as const) expect(await statusWith({ [name]: '' }), name).toBe(503);
    const off = { GOAAL_AUTH: 'none', GOAAL_AUTH_ISSUER: '', GOAAL_AUTH_AUDIENCE: '', GOAAL_AUTH_KEYS: '' };
    for (const auth of ['none', '', 'opnid']) expect(await statusWith({ ...off, GOAAL_AUTH: auth }), auth).toBe(503);
    for (const files of ['', 'files']) expect(await statusWith({ GOAAL_FILES: files }), files).toBe(503);
    expect(await statusWith({ FILES: undefined })).toBe(503);
  });

  it.runIf(twoShards)('spreads new people over the shards', async () => {
    // The tests before this one can leave more in one of them. That is filled up first.
    const [{ ahead }] = await moveServer.sql('control', "SELECT abs(sum(iif(shard_id = 'shard_0', 1, -1))) AS ahead FROM workspaces");
    const people = await Promise.all(Array.from({ length: ahead + 2 }, () => signedIn(server)));
    for (const { api } of people) expect((await api('GET', 'workspace')).status).toBe(200);
    const shards = await Promise.all(people.map(async ({ user }) => { const place = await control.find(identityOf(user)); return place.no === undefined && place.shardId; }));
    expect(new Set(shards)).toEqual(new Set(['shard_0', 'shard_1']));
  });

  it('removes goals that were deleted long ago, every day', async () => {
    const sam = await signedIn(server);
    for (const title of ['One', 'Two']) await sam.tool('create_goal', { title });
    const { tabId } = (await sam.tool('list_goals')).goals[0];
    await sam.tool('close_goal', { tabId });
    await sam.sql(`UPDATE goals SET deleted_at = 1 WHERE workspace_id = ':workspace' AND id = '${tabId}'`);
    const place = await control.find(identityOf(sam.user));
    if (place.no !== undefined) throw new Error(place.no);
    await wake(place.shardId, true);
    expect(await sam.sql("SELECT id FROM goals WHERE workspace_id = ':workspace'")).toHaveLength(1);
    expect(await runInDurableObject(stubOf(place.shardId), (_, state) => state.storage.getAlarm())).not.toBeNull();
  });

  it('removes files that nothing uses from the bucket, every day', async () => {
    const sam = await signedIn(server);
    const [old, recent] = [image(), image()];
    const names = [];
    for (const bytes of [old, recent]) names.push((await sam.api('POST', 'attachments', bytes)).body.sha256);
    await sam.sql(`UPDATE files SET unused_since = 1 WHERE workspace_id = ':workspace' AND sha256 = '${names[0]}'`);
    const place = await control.find(identityOf(sam.user));
    if (place.no !== undefined) throw new Error(place.no);
    await wake(place.shardId, true);
    const { objects } = await env.FILES!.list({ prefix: `${place.access.workspaceId}/` });
    expect(objects.map(file => file.key)).toEqual([`${place.access.workspaceId}/${names[1]}`]);
    expect(await sam.sql("SELECT sha256 FROM files WHERE workspace_id = ':workspace'")).toEqual([{ sha256: names[1] }]);
  });

  it('moves history to the bucket some minutes after a save, and tries again when that fails', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const sam = await signedIn(server);
    const save = (revision: number, title: string) => sam.api('PUT', 'workspace', { revision, workspace: { tabs: [{ id: 'tab_a', tree: { id: 'node_a', title } }] } });
    await save(0, 'One');
    const place = await control.find(identityOf(sam.user));
    if (place.no !== undefined) throw new Error(place.no);
    const alarm = () => runInDurableObject(stubOf(place.shardId), async (_, state) => (await state.storage.getAlarm())! - Date.now());
    const waiting = async () => (await sam.sql("SELECT 1 FROM versions WHERE workspace_id = ':workspace' AND goal IS NOT NULL")).length;
    // First the cleaning of today, so that only the next one is planned.
    await wake(place.shardId, true);
    expect(await alarm()).toBeGreaterThan(23 * 60 * 60 * 1000);
    await save(1, 'Two');
    expect(await alarm()).toBeLessThanOrEqual(10 * 60 * 1000);

    await runInDurableObject(stubOf(place.shardId), async shard => {
      const contents = (shard as unknown as { env: WorkerEnv }).env.FILES!;
      const put = vi.spyOn(contents, 'put').mockRejectedValue(new Error('down'));
      await shard.alarm();
      put.mockRestore();
    });
    expect(await waiting()).toBe(1);
    expect(await alarm()).toBeLessThanOrEqual(10 * 60 * 1000);
    await wake(place.shardId);
    expect(await waiting()).toBe(0);
    expect(await alarm()).toBeGreaterThan(23 * 60 * 60 * 1000);
    expect((await env.FILES!.list({ prefix: `${place.access.workspaceId}/history/` })).objects).toHaveLength(1);
  });

  it('does not call a sign-in wrong when its keys cannot be loaded', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response('down', { status: 500 }));
    expect(await statusWith({ GOAAL_AUTH_KEYS: '', GOAAL_AUTH_KEYS_URL: 'https://sign-in.test/keys' })).toBe(503);
  });

  it('answers 429 for a user or an address with too many requests', async () => {
    const full = { limit: async () => ({ success: false }) } as RateLimit;
    expect(await statusWith({ USER_LIMITER: full })).toBe(429);
    expect(await statusWith({ REQUEST_LIMITER: full })).toBe(429);
  });
});
