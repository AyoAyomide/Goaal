// Tests of goals and sign-in. tests/source/one-server.test.ts runs them.
import assert from 'node:assert/strict';
import { importJWK, SignJWT } from 'jose';
import type { GoalNode, Workspace } from '../src/shared/types.ts';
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
  GOAAL_ALLOWED_ORIGINS: SITE, GOAAL_MCP_URL: 'https://mcp.goaal.test', GOAAL_MAX_APPS: '2', GOAAL_SHARDS: '2', GOAAL_MAX_GOALS: '12', GOAAL_MAX_TASKS: '400', GOAAL_MAX_FILES_MB: '2', GOAAL_MAX_BODY_MB: '3', GOAAL_LOG_REQUESTS: '1',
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
  return { status: response.status, body: response.headers.get('content-type')?.startsWith('text/html') ? text : text ? JSON.parse(text) : null, headers: response.headers };
}

export const goalTests: Record<string, (newPerson: NewPerson) => Promise<void>> = {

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

  async 'exports one goal, and imports it next to the goals of someone else'(newPerson) {
    const [sam, ann] = [await newPerson(), await newPerson()];
    await sam.tool('create_goal', { title: 'Private diary' });
    const { tabId } = await sam.tool('create_goal', { title: 'Trip', deadline: '2030-05-01T10:00:00Z' });
    const { added: pack } = await sam.tool('add_task', { tabId, title: 'Pack', notes: '- [x] Hat\n- [ ] Shoes', assignee: 'person:Zoë' });
    const { added: shoes } = await sam.tool('add_task', { parentId: pack.id, title: 'Shoes', completed: true });
    const { tree } = await sam.tool('get_goal_map', { tabId, detail: 'full' });
    await sam.tool('add_note', { tabId, nodeId: tree.id, text: `See [shoes](#${tree.children[0].children[0].shortId})` });
    const [picture, plan] = [image(), '\uFEFF# Plan\r\n'];
    await sam.tool('add_attachment', { targetId: shoes.id, name: 'a.png', encoding: 'base64', content: base64(picture) });
    await sam.tool('add_attachment', { targetId: tabId, name: 'plan.md', content: plan });
    await sam.tool('add_attachment', { targetId: pack.id, name: 'list.sh', content: 'echo hat\n' });

    // Any task finds its goal. Without one, it must be clear which goal is meant.
    await assert.rejects(sam.tool('export_goal'), /Several goals exist/);
    const file = await sam.tool('export_goal', { tabId: tree.children[0].shortId });
    assert.equal(file.title, 'Trip');
    assert.doesNotMatch(JSON.stringify(file), /Private diary/);

    await ann.tool('create_goal', { title: 'Garden' });
    const before = (await read(ann)).workspace.tabs[0]!.tree;
    const { importedTabIds } = await ann.tool('import_workspace', { data: JSON.parse(JSON.stringify(file)) });
    const { tabs } = (await read(ann)).workspace;
    assert.deepEqual(tabs.map(tab => tab.tree.title), ['Garden', 'Trip']);
    assert.deepEqual(tabs[0]!.tree, before);
    const copy = tabs.find(tab => tab.id === importedTabIds[0])!.tree;
    const [packed] = copy.children!;
    assert.equal(copy.deadline, '2030-05-01T10:00:00.000Z');
    assert.equal(copy.notes, `See [shoes](#${packed!.children![0]!.shortId})`);
    assert.equal(packed!.notes, '- [x] Hat\n- [ ] Shoes');
    assert.equal(packed!.assignee, 'person:Zoë');
    assert.equal(packed!.children![0]!.completed, true);
    assert.equal(copy.attachments![0]!.content, plan);
    assert.equal(packed!.attachments![0]!.content, 'echo hat\n');
    assert.deepEqual((await ann.api('GET', `attachments/${packed!.children![0]!.attachments![0]!.sha256}`)).body, picture);
  },
};

export interface TokenOptions { issuer?: string; audience?: string; expires?: number; key?: string; claims?: Record<string, unknown> }
export interface SignInServer {
  // Private keys, as JSON: the one that the server trusts, and another.
  keys: { trusted: string; other: string };
  call(token: string | null, method: string, path: string, body?: unknown, headers?: Record<string, string>): Promise<Answer>;
  tool(user: string, name: string, args?: Record<string, unknown>): Promise<{ result?: string; error?: string }>;
  sql(user: string, text: string): Promise<any[]>;
}

export async function tokenFor({ keys }: SignInServer, user: string, { issuer = SIGN_IN_SETTINGS.GOAAL_AUTH_ISSUER, audience = SIGN_IN_SETTINGS.GOAAL_AUTH_AUDIENCE, expires = 3600, key = keys.trusted, claims = {} }: TokenOptions = {}): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT(claims).setProtectedHeader({ alg: 'ES256', kid: 'test' }).setSubject(user).setIssuer(issuer).setAudience(audience)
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
