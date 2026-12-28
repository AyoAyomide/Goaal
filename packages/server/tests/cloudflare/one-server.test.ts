// The server on Cloudflare's runtime: the shared tests, and what only Cloudflare has.
import { SELF, env, runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test';
import { afterEach, describe, expect, it, vi } from 'vitest';
import worker, { gatewayOf } from '../../src/cloudflare/index.ts';
import type { WorkerEnv } from '../../src/cloudflare/index.ts';
import { chatTests } from '../chat-suite.ts';
import { goalTests, identityOf, image, request, signedIn, signInTests } from '../goal-suite.ts';
import type { SignInServer } from '../goal-suite.ts';

const control = env.CONTROL.get(env.CONTROL.idFromName('control'));
const stubOf = (shardId: string) => env.SHARDS.get(env.SHARDS.idFromName(shardId));
async function sql(user: string, text: string) {
  const place = await control.find(identityOf(user));
  if (place.no !== undefined) throw new Error(place.no);
  return runInDurableObject(stubOf(place.shardId), (_, state) => state.storage.sql.exec(text.replaceAll(':workspace', place.access.workspaceId)).toArray());
}
const server: SignInServer = {
  keys: { trusted: env.TEST_PRIVATE_KEY, other: env.OTHER_PRIVATE_KEY },
  call: (...parts) => request(asked => SELF.fetch(asked), 'https://goaal.test', ...parts),
  tool: (user, name, args) => gatewayOf(env).callTool(identityOf(user), name, args),
  sql,
};
const statusWith = async (changes: Partial<WorkerEnv>): Promise<number> => {
  const { token } = await signedIn(server);
  return (await worker.fetch(new Request('https://goaal.test/api/workspace', { headers: { Authorization: `Bearer ${token}` } }), { ...env, ...changes })).status;
};

afterEach(() => vi.restoreAllMocks());

describe('goals and chats', () => { for (const [name, run] of Object.entries({ ...goalTests, ...chatTests })) it(name, () => run(() => signedIn(server))); });
describe('sign-in', () => { for (const [name, run] of Object.entries(signInTests)) it(name, () => run(server)); });

describe('on Cloudflare', () => {
  it('answers nobody while sign-in is off or not set up', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(await statusWith({})).toBe(200);
    for (const name of ['GOAAL_AUTH_ISSUER', 'GOAAL_AUTH_AUDIENCE', 'GOAAL_AUTH_KEYS'] as const) expect(await statusWith({ [name]: '' }), name).toBe(503);
    const off = { GOAAL_AUTH: 'none', GOAAL_AUTH_ISSUER: '', GOAAL_AUTH_AUDIENCE: '', GOAAL_AUTH_KEYS: '' };
    for (const auth of ['none', '', 'opnid']) expect(await statusWith({ ...off, GOAAL_AUTH: auth }), auth).toBe(503);
    for (const files of ['', 'files']) expect(await statusWith({ GOAAL_FILES: files }), files).toBe(503);
    expect(await statusWith({ FILES: undefined })).toBe(503);
  });

  it('spreads new people over the shards', async () => {
    const people = await Promise.all(Array.from({ length: 6 }, () => signedIn(server)));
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
    expect(await runDurableObjectAlarm(stubOf(place.shardId))).toBe(true);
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
    expect(await runDurableObjectAlarm(stubOf(place.shardId))).toBe(true);
    const { objects } = await env.FILES!.list({ prefix: `${place.access.workspaceId}/` });
    expect(objects.map(file => file.key)).toEqual([`${place.access.workspaceId}/${names[1]}`]);
    expect(await sam.sql("SELECT sha256 FROM files WHERE workspace_id = ':workspace'")).toEqual([{ sha256: names[1] }]);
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
