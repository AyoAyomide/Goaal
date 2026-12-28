// The same tests for every way to run the server:
//   tests/source/one-server.test.ts       on Node.js, without and with sign-in
//   tests/cloudflare/one-server.test.ts   on Cloudflare's runtime, with sign-in
import assert from 'node:assert/strict';
import { importJWK, SignJWT } from 'jose';
import type { GoalNode, Workspace } from '../src/shared/types.ts';
import recorded from './goal-tools-scenario.json' with { type: 'json' };
import { runScenario } from './goal-tools-scenario.ts';
import type { CallTool } from './goal-tools-scenario.ts';

export interface Answer { status: number; body: any; headers: Headers }
// Someone with a browser and an agent.
export interface Person {
  api(method: string, path: string, body?: unknown, headers?: Record<string, string>): Promise<Answer>;
  tool: CallTool;
  // Looks in the database with their goals. With sign-in, others have goals there too: `:workspace` in the
  // text stands for the ID of their workspace.
  sql(text: string): Promise<any[]>;
}
export type NewPerson = () => Promise<Person>;
export type Tests = Record<string, (server: SignInServer) => Promise<void>>;

export const SITE = 'https://goaal.app';
// What the servers with sign-in are started with. Small limits, so the tests can reach them quickly.
export const SIGN_IN_SETTINGS = {
  GOAAL_AUTH: 'openid', GOAAL_AUTH_ISSUER: 'https://sign-in.test', GOAAL_AUTH_AUDIENCE: 'goaal-test',
  GOAAL_ALLOWED_ORIGINS: SITE, GOAAL_SHARDS: '2', GOAAL_MAX_GOALS: '12', GOAAL_MAX_TASKS: '400', GOAAL_MAX_FILES_MB: '2', GOAAL_MAX_BODY_MB: '3', GOAAL_LOG_REQUESTS: '1',
  GOAAL_GUEST_DAYS: '7', GOAAL_GUEST_MAX_GOALS: '3', GOAAL_GUEST_MAX_TASKS: '10', GOAAL_GUEST_MAX_FILES_MB: '1', GOAAL_GUEST_MAX_DATA_MB: '0.5', GOAAL_GUEST_MAX_HISTORY_MB: '1', GOAAL_MAX_WORKSPACES: '3', GOAAL_GUESTS_PER_ADDRESS: '4', GOAAL_ADDRESS_HEADER: 'CF-Connecting-IP',
};

// The bytes of an image that is not like another.
export function image(size = 200): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(size);
  for (let at = 0; at < size; at += 65_536) crypto.getRandomValues(bytes.subarray(at, at + 65_536));
  bytes.set([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, ...new TextEncoder().encode('IHDR')]);
  return bytes;
}
const base64 = (bytes: Uint8Array) => btoa(Array.from(bytes, byte => String.fromCharCode(byte)).join(''));
export const imageRecord = (sha256: string, size = 200) => ({ id: 'attachment_1', name: 'a.png', kind: 'image' as const, mime: 'image/png', language: null, encoding: 'base64' as const, sha256, size, createdAt: '2026-01-01T00:00:00.000Z' });
const store = (person: Person, bytes: Uint8Array) => person.api('POST', 'attachments', bytes);

const goal = (id: string, title = id, children: GoalNode[] = []) => ({ id: `tab_${id}`, tree: { id: `node_${id}`, title, children } });
const save = (person: Person, revision: number, workspace: unknown, changes?: unknown) => person.api('PUT', 'workspace', { revision, workspace, changes });
const read = async (person: Person): Promise<{ revision: number; workspace: Workspace }> => (await person.api('GET', 'workspace')).body;
const titles = async (person: Person) => (await read(person)).workspace.tabs.map(tab => tab.tree.title);

export async function request(fetch: (request: Request) => Promise<Response>, url: string, token: string | null, method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<Answer> {
  const isBytes = body instanceof Uint8Array;
  const response = await fetch(new Request(`${url}/api/${path}`, {
    method,
    headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body === undefined ? {} : { 'Content-Type': isBytes ? 'application/octet-stream' : 'application/json' }), ...headers },
    ...(body === undefined ? {} : { body: isBytes ? body as Uint8Array<ArrayBuffer> : typeof body === 'string' ? body : JSON.stringify(body) }),
  }));
  if (response.headers.get('content-type')?.startsWith('image/')) return { status: response.status, body: new Uint8Array(await response.arrayBuffer()), headers: response.headers };
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : null, headers: response.headers };
}

export const goalTests: Record<string, (newPerson: NewPerson) => Promise<void>> = {
  async 'every goal, task and note tool gives the same answers'(newPerson) {
    const steps = JSON.parse(JSON.stringify(await runScenario((await newPerson()).tool)));
    assert.equal(steps.length, recorded.length);
    for (const [index, step] of steps.entries()) assert.deepEqual(step, recorded[index], `step ${index}: ${step.tool}`);
  },

  async 'gives back what was saved, with IDs, and also odd text and unknown fields'(newPerson) {
    const sam = await newPerson();
    assert.deepEqual(await read(sam), { revision: 0, workspace: null });
    const tree = { id: 'node_a', future: { kept: true }, title: 'Zoë 👍 \ud83d', notes: '\uFEFFstart\0end "quotes" ?', children: [{ id: 'node_b', title: '日本語', completed: true, deadline: null }] };
    const saved = await save(sam, 0, { tabs: [{ id: 'tab_a', tree }] });
    assert.equal(saved.status, 200);
    assert.equal(saved.body.revision, 1);
    const now = await read(sam);
    assert.equal(JSON.stringify(now), JSON.stringify(saved.body));
    assert.partialDeepStrictEqual(now.workspace.tabs[0]!.tree, tree);
    assert.match(now.workspace.tabs[0]!.tree.children![0]!.shortId!, /^gl_[a-z]{3}1$/);
  },

  async 'sends only what changed since a revision, and everything when that revision says nothing'(newPerson) {
    const sam = await newPerson();
    const since = async (revision: unknown) => (await sam.api('GET', `workspace?since=${revision}`)).body;
    assert.deepEqual(await since(0), { revision: 0, workspace: null });
    assert.deepEqual(await since(3), { revision: 0, workspace: null });
    await save(sam, 0, { tabs: [goal('a'), goal('b'), goal('c')] });
    const first = await read(sam);
    assert.deepEqual(await since(1), { revision: 1, since: 1, order: ['tab_a', 'tab_b', 'tab_c'], changed: [] });

    // One change, one new, one moved and one deleted goal.
    const [a, , c] = structuredClone(first.workspace.tabs);
    a!.tree.title = 'Changed';
    await save(sam, 1, { tabs: [c, a, goal('d')] });
    const now = await read(sam);
    const changes = await since(1);
    assert.deepEqual([changes.revision, changes.since, changes.order], [2, 1, ['tab_c', 'tab_a', 'tab_d']]);
    const goals = new Map([...first.workspace.tabs, ...changes.changed].map(tab => [tab.id, tab]));
    assert.equal(JSON.stringify(changes.order.map((id: string) => goals.get(id))), JSON.stringify(now.workspace.tabs));
    assert.ok(!changes.changed.some((tab: { id: string }) => tab.id === 'tab_b'));

    for (const wrong of [0, 3, -1, 1.5, '', 'x', '1x', '9'.repeat(30)]) assert.deepEqual(await since(wrong), now, String(wrong));
  },

  async 'merges saves to different goals, and refuses the second save to the same goal'(newPerson) {
    const sam = await newPerson();
    const { body: { revision, workspace } } = await save(sam, 0, { tabs: [goal('a'), goal('b')] });
    const [phone, computer] = [structuredClone(workspace), structuredClone(workspace)];
    phone.tabs[0].tree.title = 'From the phone';
    computer.tabs[1].tree.title = 'From the computer';
    const answers = await Promise.all([
      save(sam, revision, phone, { goals: ['tab_a'], order: false }),
      save(sam, revision, computer, { goals: ['tab_b'], order: false }),
    ]);
    assert.deepEqual(answers.map(answer => answer.status), [200, 200]);
    assert.deepEqual(await titles(sam), ['From the phone', 'From the computer']);

    phone.tabs[1].tree.title = 'Too late';
    const late = await save(sam, revision, phone, { goals: ['tab_b'], order: false });
    assert.equal(late.status, 409);
    assert.equal(late.body.workspace.tabs[1].tree.title, 'From the computer');
  },

  async 'loses nothing when many agents and pages save at once'(newPerson) {
    const sam = await newPerson();
    const { tabId } = await sam.tool('create_goal', { title: 'Busy' });
    const first = await read(sam);
    const adds = Array.from({ length: 25 }, (_, index) => sam.tool('add_task', { tabId, title: `Task ${index}` }));
    const page = structuredClone(first.workspace);
    page.tabs.push(goal('page') as never);
    const [saved] = await Promise.all([save(sam, first.revision, page, { goals: ['tab_page'], order: false }), ...adds]);
    assert.equal(saved.status, 200);
    const { workspace, revision } = await read(sam);
    assert.equal(revision, first.revision + 26);
    const tasks = workspace.tabs.find(tab => tab.id === tabId)!.tree.children!;
    assert.equal(new Set(tasks.map(task => task.title)).size, 25);
    assert.equal(new Set(tasks.map(task => task.shortId)).size, 25);
    assert.ok(workspace.tabs.some(tab => tab.id === 'tab_page'));
  },

  async 'writes only the tasks that changed, and nothing when nothing did'(newPerson) {
    const sam = await newPerson();
    const children = Array.from({ length: 50 }, (_, index) => ({ id: `node_t${index}`, title: `Task ${index}` }));
    const { body } = await save(sam, 0, { tabs: [goal('a', 'A', children)] });
    assert.equal((await save(sam, 1, body.workspace)).body.revision, 1);
    await sam.sql('CREATE TABLE seen (id TEXT)');
    await sam.sql('CREATE TRIGGER watch AFTER UPDATE ON tasks BEGIN INSERT INTO seen VALUES (new.id); END');
    await sam.tool('rename_node', { nodeId: 'node_t7', title: 'Changed' });
    assert.deepEqual((await sam.sql('SELECT id FROM seen')).map(row => row.id), ['node_t7']);
    for (const made of ['TRIGGER watch', 'TABLE seen']) await sam.sql(`DROP ${made}`);
  },

  async 'refuses bodies that are not goals'(newPerson) {
    const sam = await newPerson();
    assert.equal((await sam.api('PUT', 'workspace', 'not json')).status, 400);
    assert.equal((await save(sam, 0, { tabs: [] })).status, 400);
    assert.equal((await sam.api('PUT', 'workspace', { revision: 0, workspace: { tabs: [goal('a')] } }, { 'Content-Type': 'text/plain' })).status, 415);
    assert.equal((await sam.api('DELETE', 'workspace')).status, 405);
    assert.equal((await sam.api('GET', 'no-such-route')).status, 404);
    assert.equal((await read(sam)).revision, 0);
  },

  async 'lists, previews and restores an earlier version of a goal'(newPerson) {
    const sam = await newPerson();
    await save(sam, 0, { tabs: [goal('a', 'First', [{ id: 'node_x', title: 'Details', notes: 'Original' }]), goal('b')] });
    await sam.tool('delete_node', { nodeId: 'node_x' });
    const [version] = (await sam.api('GET', 'goal-history?goalId=tab_a')).body.versions;
    const preview = (await sam.api('GET', `goal-history?goalId=tab_a&version=${version.id}`)).body;
    assert.equal(preview.tree.children[0].notes, 'Original');
    const restore = { revision: preview.revision, restore: { goalId: 'tab_a', version: version.id } };
    const answers = await Promise.all([sam.api('PUT', 'workspace', restore), sam.api('PUT', 'workspace', restore)]);
    assert.deepEqual(answers.map(answer => answer.status).sort(), [200, 409]);
    assert.deepEqual((await read(sam)).workspace.tabs[0]!.tree, preview.tree);
  },

  async 'attaches, reads and removes files with the tools'(newPerson) {
    const sam = await newPerson();
    const { tabId } = await sam.tool('create_goal', { title: 'Files' });
    const { added: { id: targetId } } = await sam.tool('add_task', { title: 'Task' });
    const [picture, text] = [image(), '\uFEFF# Plan\r\n'];
    const { attachment } = await sam.tool('add_attachment', { targetId, name: 'a.png', encoding: 'base64', content: base64(picture) });
    const { attachment: plan } = await sam.tool('add_attachment', { targetId: tabId, name: 'plan.md', content: text });
    assert.equal((await sam.tool('get_attachment', { targetId, attachmentId: attachment.id })).attachment.content, base64(picture));
    assert.equal((await sam.tool('get_attachment', { targetId: tabId, attachmentId: plan.id })).attachment.content, text);
    assert.deepEqual((await sam.tool('list_attachments', { targetId })).attachments.map((file: { name: string }) => file.name), ['a.png']);

    // The goal has only the name of the image, and an export has all of it.
    const [saved] = (await read(sam)).workspace.tabs[0]!.tree.children![0]!.attachments!;
    assert.equal(saved!.content, undefined);
    assert.deepEqual((await sam.api('GET', `attachments/${saved!.sha256}`)).body, picture);
    const backup = await sam.tool('export_workspace');
    assert.equal(backup.workspace.tabs[0].tree.children[0].attachments[0].content, base64(picture));
    await sam.tool('import_workspace', { data: backup });
    assert.equal((await read(sam)).workspace.tabs[1]!.tree.children![0]!.attachments![0]!.sha256, saved!.sha256);

    await sam.tool('remove_attachment', { targetId, attachmentId: attachment.id });
    assert.deepEqual((await sam.tool('list_attachments', { targetId })).attachments, []);
  },

  async 'stores an image for a page, and refuses what is not one'(newPerson) {
    const sam = await newPerson();
    const picture = image();
    const { status, body: { sha256, size } } = await store(sam, picture);
    assert.deepEqual([status, size], [200, 200]);
    assert.equal((await store(sam, picture)).body.sha256, sha256);
    assert.equal((await save(sam, 0, { tabs: [{ id: 'tab_a', tree: { id: 'node_a', title: 'A', attachments: [imageRecord(sha256)] } }] })).status, 200);
    const answer = await sam.api('GET', `attachments/${sha256}`);
    assert.deepEqual([answer.status, answer.headers.get('content-type'), answer.body], [200, 'image/png', picture]);

    assert.equal((await store(sam, new TextEncoder().encode('<svg onload="x">'))).status, 400);
    assert.equal((await store(sam, image(1024 * 1024 + 1))).status, 413);
    assert.equal((await sam.api('POST', 'attachments', '{}')).status, 415);
    assert.equal((await sam.api('DELETE', `attachments/${sha256}`)).status, 405);
    for (const name of ['f'.repeat(64), 'x', '..%2Fgoaal.db']) assert.equal((await sam.api('GET', `attachments/${name}`)).status, 404, name);
  },

  async 'an earlier version still has the image that was removed'(newPerson) {
    const sam = await newPerson();
    const picture = image();
    const { tabId } = await sam.tool('create_goal', { title: 'Files' });
    const { attachment } = await sam.tool('add_attachment', { targetId: tabId, name: 'a.png', encoding: 'base64', content: base64(picture) });
    await sam.tool('remove_attachment', { targetId: tabId, attachmentId: attachment.id });
    const versions = (await sam.api('GET', `goal-history?goalId=${tabId}`)).body.versions;
    const { revision } = await read(sam);
    assert.equal((await sam.api('PUT', 'workspace', { revision, restore: { goalId: tabId, version: versions[0].id } })).status, 200);
    assert.equal((await sam.tool('get_attachment', { targetId: tabId, attachmentId: attachment.id })).attachment.content, base64(picture));
  },
};

export interface TokenOptions { issuer?: string; audience?: string; expires?: number; key?: string }
export interface SignInServer {
  // Private keys, as JSON: the one that the server trusts, and another.
  keys: { trusted: string; other: string };
  call(token: string | null, method: string, path: string, body?: unknown, headers?: Record<string, string>): Promise<Answer>;
  tool(user: string, name: string, args?: Record<string, unknown>): Promise<{ result?: string; error?: string }>;
  sql(user: string, text: string): Promise<any[]>;
}

export async function tokenFor({ keys }: SignInServer, user: string, { issuer = SIGN_IN_SETTINGS.GOAAL_AUTH_ISSUER, audience = SIGN_IN_SETTINGS.GOAAL_AUTH_AUDIENCE, expires = 3600, key = keys.trusted }: TokenOptions = {}): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT({}).setProtectedHeader({ alg: 'ES256', kid: 'test' }).setSubject(user).setIssuer(issuer).setAudience(audience)
    .setIssuedAt(now - 60).setExpirationTime(now + expires).sign(await importJWK(JSON.parse(key), 'ES256'));
}

// How the server knows a user of tokenFor().
export const identityOf = (user: string) => ({ provider: SIGN_IN_SETTINGS.GOAAL_AUTH_ISSUER, subject: user });

export async function signedIn(server: SignInServer): Promise<Person & { user: string; token: string }> {
  const user = `user_${crypto.randomUUID()}`;
  const token = await tokenFor(server, user);
  return {
    user, token,
    api: (method, path, body, headers) => server.call(token, method, path, body, headers),
    async tool(name, args) {
      const { result, error } = await server.tool(user, name, args);
      if (error !== undefined) throw new Error(error);
      return JSON.parse(result!);
    },
    sql: text => server.sql(user, text),
  };
}

export const signInTests: Tests = {
  async 'says what it is without a sign-in, and nothing else'(server) {
    const info = await server.call(null, 'GET', 'info');
    assert.deepEqual([info.status, info.body], [200, { app: 'goaal', apiVersion: 3, signIn: true, guests: true, guestDays: 7 }]);
    for (const [method, path] of [['GET', 'workspace'], ['PUT', 'workspace'], ['GET', 'goal-history?goalId=tab_a'], ['POST', 'attachments'], ['GET', `attachments/${'f'.repeat(64)}`], ['GET', 'chats?goalId=tab_a'], ['POST', 'chats'], ['GET', 'work?goalId=tab_a'], ['GET', 'account'], ['POST', 'guest/keep']] as const) assert.equal((await server.call(null, method, path)).status, 401);
    // Only a server without sign-in has these.
    for (const path of ['shares', 'settings', 'attachments/a/b', 'events', 'pair', 'workspace/', '../api/workspace/x']) assert.equal((await server.call(null, 'GET', path)).status, 404, path);
  },

  async 'refuses every token that is not a current one from the sign-in service, for this app'(server) {
    const { user, token } = await signedIn(server);
    const [header, body, signature] = token.split('.') as [string, string, string];
    const encode = (value: object) => btoa(JSON.stringify(value)).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
    const claims = JSON.parse(atob(body.replace(/-/g, '+').replace(/_/g, '/')));
    const bad: Record<string, string> = {
      'an old token': await tokenFor(server, user, { expires: -30 }),
      'another issuer': await tokenFor(server, user, { issuer: 'https://evil.test' }),
      'another app': await tokenFor(server, user, { audience: 'other-app' }),
      'another key': await tokenFor(server, user, { key: server.keys.other }),
      'a changed user': [header, encode({ ...claims, sub: 'someone_else' }), signature].join('.'),
      'no signature': `${encode({ alg: 'none' })}.${body}.`,
      'no user': await tokenFor(server, ''),
      'a very long user': await tokenFor(server, 'x'.repeat(129)),
      'not a token': 'sam',
    };
    for (const [name, wrong] of Object.entries(bad)) assert.equal((await server.call(wrong, 'GET', 'workspace')).status, 401, name);
    assert.equal((await server.call(token, 'GET', 'workspace')).status, 200);
  },

  async 'keeps the goals, history and tools of two users apart'(server) {
    const [ann, ben] = [await signedIn(server), await signedIn(server)];
    await save(ann, 0, { tabs: [goal('secret', 'Secret plan', [{ id: 'node_task', title: 'Hidden' }])] });
    await ann.tool('rename_goal', { tabId: 'tab_secret', title: 'Secret plan 2' });
    const [version] = (await ann.api('GET', 'goal-history?goalId=tab_secret')).body.versions;

    assert.deepEqual(await read(ben), { revision: 0, workspace: null });
    assert.equal((await ben.api('GET', 'goal-history?goalId=tab_secret')).status, 404);
    assert.equal((await ben.api('GET', `goal-history?goalId=tab_secret&version=${version.id}`)).status, 404);
    await assert.rejects(ben.tool('get_goal_map', { tabId: 'tab_secret' }), /not found/i);
    assert.equal((await ben.api('PUT', 'workspace', { revision: 2, restore: { goalId: 'tab_secret', version: version.id } })).status, 409);
    // The same goal ID in two accounts is two goals.
    assert.equal((await save(ben, 0, { tabs: [goal('secret', 'Mine')] })).status, 200);
    assert.deepEqual(await titles(ann), ['Secret plan 2']);
  },

  async 'keeps the chats and work of two users apart, also with the same IDs'(server) {
    const [ann, ben] = [await signedIn(server), await signedIn(server)];
    for (const person of [ann, ben]) await save(person, 0, { tabs: [goal('a', 'A', [{ id: 'node_x', title: 'Task' }])] });
    const start = (person: Person, request: string) => person.tool('goaal_chat_create_thread', { taskId: 'node_x', userId: 'me', request, acceptanceCriteria: ['Done'] });
    const { thread } = await start(ann, 'The secret of Ann');
    const { agentId, claim } = await ann.tool('claim_task', { taskId: 'node_x', providerHandle: 'claude', agentName: 'max' });
    const chats = async (person: Person) => (await person.api('GET', 'chats?goalId=tab_a')).body.threads;

    assert.deepEqual([await chats(ben), (await ben.api('GET', 'work?goalId=tab_a')).body.work], [[], []]);
    assert.deepEqual((await ben.tool('goaal_chat_list_threads')).threads, []);
    assert.deepEqual((await ben.tool('goaal_chat_search', { query: 'secret' })).messages, []);
    for (const taskId of ['node_x', thread.id]) await assert.rejects(ben.tool('goaal_chat_get_thread', { taskId }), /not found/i);
    await assert.rejects(ben.tool('renew_claim', { taskId: 'node_x', agentId, claimId: claim.id }), /Nobody has started/);
    await start(ben, 'The plan of Ben');
    await ben.tool('claim_task', { taskId: 'node_x', providerHandle: 'claude', agentName: 'max' });
    for (const [person, text] of [[ann, 'The secret of Ann'], [ben, 'The plan of Ben']] as const) assert.deepEqual((await chats(person)).map((chat: { messages: { body: string }[] }) => chat.messages[0]!.body), [text]);
    // Nobody is told where the server keeps its files.
    assert.ok(!JSON.stringify([thread, await ann.sql("SELECT context FROM work WHERE workspace_id = ':workspace'")]).includes('dataDirectory'));
  },

  async 'refuses work that does not fit in one row, and keeps what was there'(server) {
    const sam = await signedIn(server);
    await save(sam, 0, { tabs: [goal('a', 'A', [{ id: 'node_x', title: 'Task' }])] });
    const { agentId, claim } = await sam.tool('claim_task', { taskId: 'node_x', providerHandle: 'claude', agentName: 'max' });
    const progress = { taskId: 'node_x', agentId, claimId: claim.id, nextStep: 'More' };
    await sam.tool('save_progress', { ...progress, summary: 'Fits' });
    await assert.rejects(sam.tool('save_progress', { ...progress, summary: 'Too much', decisions: Array(90).fill('x'.repeat(20_000)) }), /too large to save/);
    assert.equal((await sam.tool('get_task_work', { taskId: 'node_x' })).progress.summary, 'Fits');
  },

  async 'ignores a user named anywhere but in the token'(server) {
    const [ann, ben] = [await signedIn(server), await signedIn(server)];
    await save(ann, 0, { tabs: [goal('secret')] });
    const headers = { 'x-user-id': ann.user, 'x-goaal-user': ann.user, cookie: `user=${ann.user}` };
    assert.equal((await ben.api('GET', `workspace?user=${ann.user}&userId=${ann.user}`, undefined, headers)).body.workspace, null);
    await ben.api('PUT', 'workspace', { revision: 0, workspace: { tabs: [goal('mine')] }, userId: ann.user, user: ann.user }, headers);
    assert.deepEqual(await titles(ann), ['secret']);
  },

  async 'stops new goals and tasks at the limit, but still lets people edit and delete'(server) {
    const sam = await signedIn(server);
    const goals = Array.from({ length: 12 }, (_, index) => goal(`g${index}`));
    await save(sam, 0, { tabs: goals });
    await assert.rejects(sam.tool('create_goal', { title: 'One more' }), /12 goals/);
    assert.equal((await save(sam, 1, { tabs: [...goals, goal('more')] })).status, 413);
    await sam.tool('rename_goal', { tabId: 'tab_g1', title: 'Still works' });
    await sam.tool('close_goal', { tabId: 'tab_g2' });
    await sam.tool('create_goal', { title: 'Fits again' });

    const ben = await signedIn(server);
    const children = Array.from({ length: 400 }, (_, index) => ({ id: `node_t${index}`, title: 'Task' }));
    assert.equal((await save(ben, 0, { tabs: [goal('a', 'A', children)] })).status, 200);
    await assert.rejects(ben.tool('add_task', { title: 'One more' }), /400 tasks/);
    await ben.tool('delete_node', { nodeId: 'node_t0' });
    await ben.tool('add_task', { title: 'Fits again' });
  },

  async 'saves a goal of the largest size with its history, and refuses a larger one'(server) {
    const sam = await signedIn(server);
    // Text that hardly gets smaller when compressed.
    const noise = () => Array.from(crypto.getRandomValues(new Uint8Array(14_900)), byte => byte.toString(36)).join('').slice(0, 19_900);
    const children = Array.from({ length: 77 }, (_, index) => ({ id: `node_t${index}`, title: 'Task', notes: noise() }));
    assert.equal((await save(sam, 0, { tabs: [goal('a', 'Big', children)] })).status, 200);
    await sam.tool('rename_goal', { title: 'Big, changed' });
    assert.equal((await sam.api('GET', 'goal-history?goalId=tab_a')).body.versions.length, 1);
    const more = [...children, ...Array.from({ length: 5 }, (_, index) => ({ id: `node_m${index}`, title: 'More', notes: noise() }))];
    const refused = await save(sam, 2, { tabs: [goal('a', 'Big', more)] });
    assert.equal(refused.status, 413);
    assert.match(refused.body.error, /exceeds 1.5 MB/);
    assert.equal((await save(sam, 2, { tabs: [goal('a'), goal('b', 'x'.repeat(3 * 1024 * 1024))] })).status, 413);
    assert.equal((await read(sam)).revision, 2);
  },

  async 'keeps the files of two workspaces apart, also when they are the same'(server) {
    const [ann, ben] = [await signedIn(server), await signedIn(server)];
    const picture = image();
    const withImage = (sha256: string) => ({ tabs: [{ id: 'tab_a', tree: { id: 'node_a', title: 'A', attachments: [imageRecord(sha256)] } }] });
    const { body: { sha256 } } = await store(ann, picture);
    assert.equal((await save(ann, 0, withImage(sha256))).status, 200);

    // Knowing its name is not enough, and does not tell that someone has it.
    assert.equal((await ben.api('GET', `attachments/${sha256}`)).status, 404);
    for (const name of [sha256, 'f'.repeat(64)]) {
      const refused = await save(ben, 0, withImage(name));
      assert.deepEqual([refused.status, refused.body.error], [422, 'An image in your goals is not stored here. Add it again.']);
    }
    assert.equal((await store(ben, picture)).body.sha256, sha256);
    assert.equal((await save(ben, 0, withImage(sha256))).status, 200);
    assert.deepEqual((await ben.api('GET', `attachments/${sha256}`)).body, picture);

    // An image that got lost does not stop other changes.
    await ann.sql("DELETE FROM files WHERE workspace_id = ':workspace'");
    await ann.tool('rename_goal', { tabId: 'tab_a', title: 'Changed' });
    assert.equal((await ann.api('GET', `attachments/${sha256}`)).status, 404);
    assert.equal((await ann.tool('export_workspace')).workspace.tabs[0].tree.attachments[0].sha256, sha256);
  },

  async 'agents can not add more goals than the person can still save and delete'(server) {
    const sam = await signedIn(server);
    // A save can be 3 MB here, so all goals together can be 2.7 MB.
    const large = (id: string, bytes: number, title = id) => ({ id: `tab_${id}`, tree: { id: `node_${id}`, title, future: 'x'.repeat(bytes), children: [] } });
    const goals = [large('a', 1_300_000), large('b', 1_300_000), large('c', 200_000)];
    assert.equal((await save(sam, 0, { tabs: goals })).status, 200);
    for (const title of ['One', 'Two', 'Three', 'Four']) await sam.tool('create_goal', { title, notes: 'n'.repeat(5000) }).catch(() => {});
    const refusal = /All your goals together can be 2\.7 MB/;
    assert.match((await save(sam, (await read(sam)).revision, { tabs: [...goals, large('d', 100_000)] })).body.error, refusal);
    for (let index = 0; index < 10; index++) await sam.tool('add_task', { parentId: 'node_c', title: 'More', notes: 'n'.repeat(19_000) }).catch(error => assert.match(error.message, refusal));
    await assert.rejects(sam.tool('add_task', { parentId: 'node_c', title: 'More', notes: 'n'.repeat(19_000) }), refusal);
    await sam.tool('rename_goal', { tabId: 'tab_a', title: 'A longer title than before' });
    // The person saves all of it, and deletes.
    const { revision, workspace } = await read(sam);
    workspace.tabs[1]!.tree.title = 'Changed';
    const changed = await save(sam, revision, workspace);
    assert.equal(changed.status, 200);
    assert.equal((await save(sam, changed.body.revision, { tabs: workspace.tabs.slice(1) })).status, 200);
    await sam.tool('add_task', { parentId: 'node_c', title: 'Fits again', notes: 'n'.repeat(19_000) });
  },

  async 'stops new files at the limit'(server) {
    const sam = await signedIn(server);
    const [first, second, third] = [image(900_000), image(900_000), image(900_000)];
    for (const picture of [first, second]) assert.equal((await store(sam, picture)).status, 200);
    const refused = await store(sam, third);
    assert.equal(refused.status, 413);
    assert.match(refused.body.error, /2 MB of files/);
    assert.equal((await store(sam, first)).status, 200, 'it is there already');
    const { tabId } = await sam.tool('create_goal', { title: 'Full' });
    await assert.rejects(sam.tool('add_attachment', { targetId: tabId, name: 'c.png', encoding: 'base64', content: base64(third) }), /2 MB of files/);
    await sam.tool('add_attachment', { targetId: tabId, name: 'a.png', encoding: 'base64', content: base64(first) });
    assert.equal((await store(await signedIn(server), third)).status, 200, 'others have their own limit');
  },

  async 'knows which tasks show an image, and a deleted goal comes back with its images'(server) {
    const sam = await signedIn(server);
    const shown = () => sam.sql("SELECT goal_id, task_id, size FROM attachments WHERE workspace_id = ':workspace' ORDER BY task_id");
    const { body: { sha256 } } = await store(sam, image());
    const withImages = (...ids: string[]) => ({ tabs: [goal('b'), goal('a', 'A', ids.map(id => ({ id: `node_${id}`, title: id, attachments: [imageRecord(sha256)] })))] });
    const { body: { workspace } } = await save(sam, 0, withImages('x', 'y'));
    const row = (id: string) => ({ goal_id: 'tab_a', task_id: `node_${id}`, size: 200 });
    assert.deepEqual((await shown()).map(found => ({ ...found })), [row('x'), row('y')]);
    await sam.tool('delete_node', { nodeId: 'node_x' });
    assert.deepEqual((await shown()).map(found => ({ ...found })), [row('y')]);
    await sam.tool('close_goal', { tabId: 'tab_a' });
    assert.equal((await save(sam, 3, workspace)).status, 200);
    assert.deepEqual((await shown()).map(found => ({ ...found })), [row('x'), row('y')]);
    assert.equal((await sam.api('GET', `attachments/${sha256}`)).status, 200);
  },

  async 'hides a deleted goal at once, and gives it its history back when it returns'(server) {
    const sam = await signedIn(server);
    const { body: { workspace } } = await save(sam, 0, { tabs: [goal('a'), goal('b')] });
    await sam.tool('rename_goal', { tabId: 'tab_a', title: 'Changed' });
    await sam.tool('close_goal', { tabId: 'tab_a' });
    assert.deepEqual(await titles(sam), ['b']);
    assert.equal((await sam.api('GET', 'goal-history?goalId=tab_a')).status, 404);
    assert.deepEqual(await sam.sql("SELECT * FROM tasks WHERE workspace_id = ':workspace' AND goal_id = 'tab_a'"), []);
    assert.equal((await save(sam, 3, workspace)).status, 200);
    assert.deepEqual(await titles(sam), ['a', 'b']);
    assert.equal((await sam.api('GET', 'goal-history?goalId=tab_a')).body.versions.length, 1);
  },

  async 'finds tasks by the start of a word, in one workspace only'(server) {
    const [ann, ben] = [await signedIn(server), await signedIn(server)];
    const find = async (person: Person, words: string) => (await person.sql(`SELECT id FROM tasks WHERE workspace_id = ':workspace'
      AND row_id IN (SELECT rowid FROM task_search WHERE task_search MATCH 'workspace:":workspace" AND {title notes}:${words}') ORDER BY id`)).map(row => row.id);
    for (const person of [ann, ben]) await save(person, 0, { tabs: [goal('a', 'Trip', [{ id: 'node_x', title: 'Book the ferry', notes: 'Ask Zoë' }, { id: 'node_y', title: 'Pack' }])] });
    assert.deepEqual(await find(ann, 'fer*'), ['node_x']);
    assert.deepEqual(await find(ann, 'zoe'), ['node_x']);
    await ann.tool('set_notes', { nodeId: 'node_x', notes: 'Ask Max' });
    await ann.tool('rename_node', { nodeId: 'node_y', title: 'Ferry snacks' });
    assert.deepEqual([await find(ann, 'zoe'), await find(ann, 'max'), await find(ann, 'fer*')], [[], ['node_x'], ['node_x', 'node_y']]);
    await ann.tool('delete_node', { nodeId: 'node_x' });
    assert.deepEqual([await find(ann, 'fer*'), await find(ben, 'fer*')], [['node_y'], ['node_x']]);
  },

  async 'answers only the allowed web apps'(server) {
    const sam = await signedIn(server);
    const headers = { Origin: SITE };
    const allowed = (answer: Answer) => answer.headers.get('access-control-allow-origin');
    const preflight = await server.call(null, 'OPTIONS', 'workspace', undefined, headers);
    assert.equal(preflight.status, 204);
    assert.match(preflight.headers.get('access-control-allow-headers')!, /Authorization/);
    assert.match(preflight.headers.get('access-control-allow-methods')!, /POST/);
    assert.equal(allowed(await sam.api('GET', 'workspace', undefined, headers)), SITE);
    // A page can also read why it was refused.
    assert.equal(allowed(await server.call(null, 'GET', 'workspace', undefined, headers)), SITE);
    for (const origin of ['https://evil.test', 'null', `${SITE}.evil.test`]) {
      const refused = await sam.api('GET', 'workspace', undefined, { Origin: origin });
      assert.equal(refused.status, 403);
      assert.equal(allowed(refused), null);
    }
  },

  async 'keeps users, tokens and goal text out of the logs'(server) {
    const lines: string[] = [];
    const kinds = ['log', 'info', 'warn', 'error'] as const;
    const real = kinds.map(kind => console[kind]);
    for (const kind of kinds) console[kind] = (...parts: unknown[]) => { lines.push(parts.map(String).join(' ')); };
    const sam = await signedIn(server);
    let sha256 = '';
    try {
      ({ body: { sha256 } } = await store(sam, image()));
      await sam.api('GET', `attachments/${sha256}`);
      await save(sam, 0, { tabs: [goal('private', 'Very private')] });
      await sam.api('GET', 'goal-history?goalId=tab_private');
      await sam.api('GET', 'chats?goalId=tab_private&search=private');
      await sam.api('GET', `secret-${sam.user}`);
      await assert.rejects(sam.tool('get_goal_map', { tabId: 'private_goal' }), /private_goal/);
      // Damaged goals: an error nobody expected.
      await sam.sql("UPDATE goals SET data = 'private text that is not JSON' WHERE workspace_id = ':workspace'");
      assert.deepEqual((await sam.api('GET', 'workspace')).body, { error: 'Could not read or save your goals.' });
    } finally { kinds.forEach((kind, index) => { console[kind] = real[index]!; }); }
    const all = lines.join('\n');
    assert.ok(all.includes('"route":"/api/workspace"'), all);
    assert.ok(all.includes('"route":"/api/chats"'), all);
    assert.ok(all.includes('GET /api/workspace failed: SyntaxError'), all);
    assert.ok(all.includes('"route":"/api/attachments/:sha256"'), all);
    for (const secret of [sam.user, sam.token, sha256, 'private']) assert.ok(!all.includes(secret), secret);
  },
};
