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
  GOAAL_ALLOWED_ORIGINS: SITE, GOAAL_SHARDS: '2', GOAAL_MAX_GOALS: '12', GOAAL_MAX_TASKS: '400', GOAAL_MAX_BODY_MB: '3', GOAAL_LOG_REQUESTS: '1',
};

const goal = (id: string, title = id, children: GoalNode[] = []) => ({ id: `tab_${id}`, tree: { id: `node_${id}`, title, children } });
const save = (person: Person, revision: number, workspace: unknown, changes?: unknown) => person.api('PUT', 'workspace', { revision, workspace, changes });
const read = async (person: Person): Promise<{ revision: number; workspace: Workspace }> => (await person.api('GET', 'workspace')).body;
const titles = async (person: Person) => (await read(person)).workspace.tabs.map(tab => tab.tree.title);

export async function request(fetch: (request: Request) => Promise<Response>, url: string, token: string | null, method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<Answer> {
  const response = await fetch(new Request(`${url}/api/${path}`, {
    method,
    headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...headers },
    ...(body === undefined ? {} : { body: typeof body === 'string' ? body : JSON.stringify(body) }),
  }));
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
    assert.deepEqual([info.status, info.body], [200, { app: 'goaal', apiVersion: 3, signIn: true }]);
    for (const [method, path] of [['GET', 'workspace'], ['PUT', 'workspace'], ['GET', 'goal-history?goalId=tab_a'], ['GET', 'chats?goalId=tab_a'], ['POST', 'chats'], ['GET', 'work?goalId=tab_a']] as const) assert.equal((await server.call(null, method, path)).status, 401);
    // Only a server without sign-in has these.
    for (const path of ['shares', 'settings', 'attachments', 'events', 'pair', 'workspace/', '../api/workspace/x']) assert.equal((await server.call(null, 'GET', path)).status, 404, path);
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

  async 'refuses what needs a file'(server) {
    const sam = await signedIn(server);
    await sam.tool('create_goal', { title: 'One' });
    const file = { id: 'attachment_1', name: 'a.md', kind: 'markdown', mime: 'text/markdown', language: 'markdown', encoding: 'utf8', content: 'Hi', size: 2, createdAt: '2026-01-01T00:00:00.000Z' };
    await assert.rejects(sam.tool('import_workspace', { data: { title: 'With a file', attachments: [file] } }), /Files on tasks/);
    assert.equal((await sam.tool('list_goals')).goals.length, 1);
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
    try {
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
    for (const secret of [sam.user, sam.token, 'private']) assert.ok(!all.includes(secret), secret);
  },
};
