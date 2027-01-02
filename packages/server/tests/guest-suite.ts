// Tests of people who use Goaal without a sign-in. tests/source/one-server.test.ts runs them.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { hashToken } from '../src/helpers/@accessToken.ts';
import { makeCode } from '../src/shared/share-code.ts';
import { SAMPLE_TAB_PREFIX, TEMPLATES } from '../src/shared/templates.ts';
import type { ToolAnswer } from '../src/models/shard.ts';
import type { Who } from '../src/models/sqlite/control-tables.ts';
import { image, imageRecord, SITE, tokenFor } from './goal-suite.ts';
import type { SignInServer } from './goal-suite.ts';

export interface GuestServer extends SignInServer {
  toolWith(who: Who, name: string, args?: Record<string, unknown>): Promise<ToolAnswer>;
  // `name`: control or shard_0. Others have rows there too.
  database(name: string, text: string): Promise<any[]>;
  fileNames(workspaceId: string): Promise<string[]>;
  removeGuests(): Promise<void>;
}

const DAY = 24 * 60 * 60 * 1000;
export const goal = (id: string, title = id, children: object[] = []) => ({ id: `tab_${id}`, tree: { id: `node_${id}`, title, children } });
const newAddress = (): string => `10.${[1, 2, 3].map(() => crypto.getRandomValues(new Uint8Array(1))[0]).join('.')}`;
const start = (server: GuestServer, address: string) => server.call(null, 'POST', 'guest', undefined, { 'CF-Connecting-IP': address });

export async function guestOf(server: GuestServer) {
  const { status, body: { token, expiresAt } } = await start(server, newAddress());
  assert.equal(status, 200);
  const hash = hashToken(token);
  const [{ id, workspaceId, shardId }] = await server.database('control', `SELECT users.id, workspaces.id AS workspaceId, shard_id AS shardId FROM access_tokens
    JOIN users ON users.id = access_tokens.user_id JOIN members ON members.user_id = users.id JOIN workspaces ON workspaces.id = members.workspace_id WHERE token_hash = '${hash}'`);
  return {
    token, expiresAt, workspaceId, shardId: shardId as string,
    api: (method: string, path: string, body?: unknown, headers?: Record<string, string>) => server.call(token, method, path, body, headers),
    // An agent that got the guest's access.
    async tool(name: string, args?: Record<string, unknown>) {
      const { result, error } = await server.toolWith({ tokenHash: hash }, name, args);
      if (error !== undefined) throw new Error(error);
      return JSON.parse(result!);
    },
    save: (revision: number, ...tabs: object[]) => server.call(token, 'PUT', 'workspace', { revision, workspace: { tabs } }),
    rows: async () => (await Promise.all(['shard_workspaces', 'goals', 'tasks', 'versions', 'files', 'attachments', 'work', 'messages'].map(table => server.database(shardId, `SELECT 1 FROM ${table} WHERE workspace_id = '${workspaceId}'`)))).map(rows => rows.length),
    // How long the goals stay, in days.
    async daysLeft(): Promise<number> { return ((await server.database('control', `SELECT expires_at AS end FROM users WHERE id = '${id}'`))[0].end - Date.now()) / DAY; },
    waitDays: (days: number) => server.database('control', `UPDATE users SET expires_at = expires_at - ${days * DAY} WHERE id = '${id}'`),
    isKnown: async () => (await server.database('control', `SELECT 1 FROM users WHERE id = '${id}' UNION ALL SELECT 1 FROM workspaces WHERE id = '${workspaceId}'`)).length > 0,
  };
}
export async function newUser(server: GuestServer) {
  const user = `user_${crypto.randomUUID()}`;
  const token = await tokenFor(server, user);
  return { user, token, api: (method: string, path: string, body?: unknown, headers?: Record<string, string>) => server.call(token, method, path, body, headers) };
}
// Someone lets an app use one workspace. The answer: its token.
export async function connectApp(server: GuestServer, person: Asks, workspaceId?: string): Promise<string> {
  const redirect_uri = 'https://chat.test/back';
  const { client_id } = (await server.call(null, 'POST', '../oauth/register', { client_name: 'Chat', redirect_uris: [redirect_uri] })).body;
  const verifier = crypto.randomUUID() + crypto.randomUUID();
  const request = new URLSearchParams({ client_id, redirect_uri, response_type: 'code', code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256', resource: 'https://mcp.goaal.test/mcp' });
  const { url } = (await person.api('POST', 'apps', { request: String(request) }, workspaceId ? { 'Goaal-Workspace': workspaceId } : {})).body;
  const grant = { grant_type: 'authorization_code', client_id, redirect_uri, code_verifier: verifier, code: new URL(url).searchParams.get('code')! };
  return (await server.call(null, 'POST', '../oauth/token', String(new URLSearchParams(grant)), { 'Content-Type': 'application/x-www-form-urlencoded' })).body.access_token;
}
type Asks = { api: (method: string, path: string, body?: unknown, headers?: Record<string, string>) => Promise<{ status: number; body: any }> };
const titles = async ({ api }: Asks, workspaceId?: string) => (await api('GET', 'workspace', undefined, workspaceId ? { 'Goaal-Workspace': workspaceId } : {})).body.workspace?.tabs.map((tab: any) => tab.tree.title) ?? [];
const refused = (status: number) => (error: Error & { status?: number }) => error.status === status || /ended/.test(error.message);

// What happens behind an answer.
async function until(isTrue: () => Promise<boolean>, what: string): Promise<void> {
  for (let tries = 0; tries < 100; tries++) {
    if (await isTrue()) return;
    await new Promise(done => setTimeout(done, 50));
  }
  assert.fail(`Not in time: ${what}`);
}

export const guestTests: Record<string, (server: GuestServer) => Promise<void>> = {
  async 'two guests share a goal: both see each change, and the host ends it by deleting their goals'(server) {
    const [sam, ada] = [await guestOf(server), await guestOf(server)];
    const share = async (who: typeof sam, body: object) => {
      const { status, body: answer } = await who.api('POST', 'shares', body);
      assert.equal(status, 200, JSON.stringify(answer));
      return answer;
    };
    const tasks = async (who: typeof sam): Promise<string[]> => ((await who.api('GET', 'workspace')).body.workspace?.tabs ?? []).flatMap((tab: any) => (tab.tree.children ?? []).map((node: any) => node.title)).sort();
    const { sha256, size } = (await sam.api('POST', 'attachments', image())).body;
    await sam.save(0, goal('a', 'Trip', [{ id: 'node_x', title: 'Pack', attachments: [imageRecord(sha256, size)] }]), goal('b', 'Private', [{ id: 'node_y', title: 'Secret' }]));
    const { code } = await share(sam, { action: 'create', tabId: 'tab_a' });

    const { tabId } = await share(ada, { action: 'join', code: `https://goaal.app/#join=${code}`, profile: { kind: 'person', name: 'Ada' } });
    assert.deepEqual(await tasks(ada), ['Pack'], 'only the shared goal');
    assert.equal((await share(sam, { action: 'members', tabId: 'tab_a' })).members[0].name, 'Ada');
    assert.equal((await ada.rows())[4], 1, 'Ada has her own copy of the image');

    // One change in the web app, and one by an agent.
    const saved = (await ada.api('GET', 'workspace')).body;
    saved.workspace.tabs[0].tree.children.push({ id: 'node_z', title: 'Book a train' });
    assert.equal((await ada.api('PUT', 'workspace', saved)).status, 200);
    await until(async () => (await tasks(sam)).includes('Book a train'), 'Sam sees the task of Ada');
    await sam.tool('rename_node', { nodeId: 'node_x', title: 'Pack light' });
    await until(async () => (await tasks(ada)).includes('Pack light'), 'Ada sees the new title');
    assert.deepEqual(await tasks(ada), ['Book a train', 'Pack light']);

    // Nobody can make the server call another address.
    const other = await ada.api('POST', 'shares', { action: 'join', code: makeCode({ relay: 'http://127.0.0.1:9', shareId: 'a'.repeat(24), key: 'A'.repeat(43) }) });
    assert.deepEqual([other.status, /can’t be opened here/.test(other.body.error)], [400, true]);

    assert.equal((await sam.api('DELETE', 'account')).status, 200);
    await until(async () => (await ada.api('GET', 'workspace')).status === 200 && (await ada.api('GET', 'shares')).body.shares.length === 0, 'the share has ended');
    const { notices } = (await ada.api('GET', 'shares')).body;
    assert.match(notices[0].reason, /stopped sharing/);
    assert.deepEqual([tabId, await tasks(ada)], [notices[0].tabId, ['Book a train', 'Pack light']]);
  },
  async 'a guest saves a goal, and an agent with their access changes it'(server) {
    const sam = await guestOf(server);
    assert.match(sam.token, /^goaal_[\w-]{43}$/);
    assert.equal((await sam.save(0, goal('a', 'Trip', [{ id: 'node_x', title: 'Pack' }]))).status, 200);
    await sam.tool('rename_node', { nodeId: 'node_x', title: 'Pack light' });

    // The agent has a token of its own, for the goals only, until the guest ends it.
    const ask = (token: string, method: string, params: object) => server.call(token, 'POST', '../mcp', { jsonrpc: '2.0', id: 1, method, params }, { Accept: 'application/json, text/event-stream' });
    assert.equal((await sam.api('GET', 'agents')).body.since, null);
    const [old, token] = [(await sam.api('POST', 'agents')).body.token, (await sam.api('POST', 'agents')).body.token];
    assert.ok(Date.parse((await sam.api('GET', 'agents')).body.since));
    assert.equal((await ask(old, 'tools/list', {})).status, 401);
    assert.equal((await server.call(token, 'GET', '../mcp')).status, 405);
    assert.ok((await ask(token, 'tools/list', {})).body.result.tools.length > 20);
    assert.match(JSON.stringify((await ask(token, 'tools/call', { name: 'get_goal_map', arguments: { tabId: 'tab_a' } })).body.result), /Pack light/);
    for (const [method, path] of [['GET', 'workspace'], ['POST', 'agents'], ['GET', 'account'], ['DELETE', 'account']]) assert.ok([401, 403].includes((await server.call(token, method!, path!)).status), `${method} ${path}`);
    // The goaal command has the same access, at an address of its own.
    const run = (name: string, input: object) => server.call(token, 'POST', 'call', { name, input });
    assert.match(JSON.stringify((await run('get_goal_map', { tabId: 'tab_a' })).body.result), /Pack light/);
    assert.match((await run('settings_read', {})).body.error, /only for Goaal on this computer/);
    await sam.api('DELETE', 'agents');
    assert.equal((await run('list_goals', {})).status, 401);
    assert.equal((await ask(token, 'tools/list', {})).status, 401);
    const { claim } = await sam.tool('claim_task', { taskId: 'node_x', providerHandle: 'claude', agentName: 'max' });
    assert.ok(claim.id);
    assert.equal((await sam.api('GET', 'workspace')).body.workspace.tabs[0].tree.children[0].title, 'Pack light');
    assert.equal((await sam.api('GET', 'work?goalId=tab_a')).body.work.length, 1);
    assert.deepEqual((await sam.api('GET', 'account')).body, { guest: true, expiresAt: sam.expiresAt, workspaces: [{ id: sam.workspaceId, name: '', role: 'owner' }] });
    // Only the hash of the token is stored.
    assert.ok(!JSON.stringify(await server.database('control', 'SELECT * FROM access_tokens')).includes(sam.token));
  },

  async 'a guest writes in the chat of a goal, and comments'(server) {
    const guest = await guestOf(server);
    await guest.save(0, goal('a'));
    const first = await guest.api('POST', 'chats', { goalId: 'tab_a', post: { id: 'm1', body: 'Hello' } });
    assert.equal(first.status, 200);
    assert.equal((await guest.api('POST', 'chats', { goalId: 'tab_a', post: { id: 'm2', body: 'And more', replyTo: first.body.messageId } })).status, 200);
    const { body } = await guest.api('GET', 'chats?goalId=tab_a');
    assert.deepEqual([body.maxMessageLength, body.threads[0].messages.map((one: any) => [one.body, one.author.id, one.sentAs])], [10_000, [['Hello', 'user', 'm1'], ['And more', 'user', 'm2']]]);
    // Another guest finds no such goal.
    assert.equal((await (await guestOf(server)).api('POST', 'chats', { goalId: 'tab_a', post: { id: 'm1', body: 'Hello' } })).status, 404);
  },

  async 'an app asks for access, renews it, and loses it when the guest removes it'(server) {
    const [sam, eve] = [await guestOf(server), await guestOf(server)];
    await sam.save(0, goal('a', 'Trip'));
    const ask = (token: string | null) => server.call(token, 'POST', '../mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'list_goals', arguments: {} } }, { Accept: 'application/json, text/event-stream' });
    const BACK = 'https://chat.test/back';

    // The app finds out by itself where to ask.
    const [, metadata, scope] = /resource_metadata="https:\/\/mcp\.goaal\.test\/([^"]+)", scope="(\w+)"/.exec((await ask(null)).headers.get('www-authenticate') ?? '')!;
    assert.deepEqual([(await server.call(null, 'GET', `../${metadata}`)).body.resource, (await server.call(null, 'GET', 'info')).body.mcp], ['https://mcp.goaal.test/mcp', 'https://mcp.goaal.test/mcp']);
    assert.equal((await server.call(null, 'GET', '../.well-known/oauth-authorization-server')).body.token_endpoint, 'https://mcp.goaal.test/oauth/token');
    // Apps such as ChatGPT expect a server to name what they may do.
    for (const path of [metadata, '.well-known/oauth-authorization-server']) assert.deepEqual((await server.call(null, 'GET', `../${path}`)).body.scopes_supported, [scope], path);

    const register = (name: string, ...redirects: string[]) => server.call(null, 'POST', '../oauth/register', { client_name: name, redirect_uris: redirects });
    for (const bad of ['http://chat.test/back', 'javascript:alert(1)', 'https://chat.test@evil.test/', 'https://chat.test/#x']) assert.equal((await register('Chat', bad)).status, 400, bad);
    const token = (body: Record<string, string>) => server.call(null, 'POST', '../oauth/token', String(new URLSearchParams(body)), { 'Content-Type': 'application/x-www-form-urlencoded' });
    async function connect(who: typeof sam, name = 'Chat', back = BACK, asked = back) {
      const { client_id } = (await register(name, back)).body;
      const verifier = crypto.randomUUID() + crypto.randomUUID();
      const challenge = createHash('sha256').update(verifier).digest('base64url');
      const query = new URLSearchParams({ client_id, redirect_uri: asked, response_type: 'code', state: 's 1', code_challenge: challenge, code_challenge_method: 'S256', resource: 'https://mcp.goaal.test/mcp' });
      const { status, body } = await who.api('POST', 'apps', { request: String(query) });
      return { status, body, query, grant: { grant_type: 'authorization_code', client_id, redirect_uri: asked, code_verifier: verifier, code: status === 200 ? new URL(body.url).searchParams.get('code')! : '' } };
    }

    const chat = await connect(sam);
    assert.match(chat.body.url, /^https:\/\/chat\.test\/back\?code=goaal_[\w-]+&state=s\+1&iss=https%3A%2F%2Fmcp\.goaal\.test$/);
    for (const [name, value] of [['redirect_uri', 'https://evil.test/'], ['response_type', 'token'], ['code_challenge', ''], ['resource', 'https://evil.test/mcp']]) {
      const query = new URLSearchParams(chat.query);
      query.set(name!, value!);
      assert.equal((await sam.api('POST', 'apps', { request: String(query) })).status, 400, name);
    }
    // Anyone can make a link with a mistake in it, to any site. It never sends someone there by itself.
    const wrong = new URLSearchParams(chat.query);
    wrong.set('response_type', 'token');
    const shown = await server.call(null, 'GET', `../oauth/authorize?${wrong}`);
    assert.deepEqual([shown.status, shown.headers.get('location'), shown.headers.get('content-security-policy')?.includes("default-src 'none'")], [400, null, true]);
    // A stolen code is of no use without the secret of the app, and it works once.
    for (const stolen of [{ code_verifier: 'guess' }, { redirect_uri: 'https://evil.test/' }, { client_id: 'app_x' }]) assert.equal((await token({ ...chat.grant, ...stolen })).body.error, 'invalid_grant');
    const first = (await token(chat.grant)).body;
    assert.equal(first.scope, scope);
    assert.equal((await token(chat.grant)).body.error, 'invalid_grant');
    assert.match(JSON.stringify((await ask(first.access_token)).body), /Trip/);
    // It is only for the goals, not for the account.
    for (const [method, path] of [['GET', 'workspace'], ['GET', 'apps'], ['POST', 'agents'], ['DELETE', 'account']]) assert.ok([401, 403].includes((await server.call(first.access_token, method!, path!)).status), path);

    const renew = (refresh_token: string) => token({ grant_type: 'refresh_token', refresh_token, client_id: chat.grant.client_id });
    await server.database('control', "UPDATE app_tokens SET expires_at = 1 WHERE kind = 'access'");
    assert.equal((await ask(first.access_token)).status, 401);
    const second = (await renew(first.refresh_token)).body;
    assert.equal((await ask(second.access_token)).status, 200);

    // A second app on a computer, which takes another port each time. Two is the limit here.
    const code = await connect(sam, 'Code\u202e', 'http://localhost:1/callback', 'http://localhost:52117/callback');
    const other = (await token(code.grant)).body;
    assert.equal((await connect(sam)).status, 413);
    const { apps } = (await sam.api('GET', 'apps')).body;
    assert.deepEqual(apps.map((one: any) => [one.name, one.host]).sort(), [['Chat', 'chat.test'], ['Code', '']]);
    const { id } = apps.find((one: any) => one.name === 'Chat');
    await eve.api('DELETE', `apps/${id}`);
    assert.equal((await ask(second.access_token)).status, 200);
    await sam.api('DELETE', `apps/${id}`);
    assert.deepEqual([(await ask(second.access_token)).status, (await renew(second.refresh_token)).body.error, (await ask(other.access_token)).status], [401, 'invalid_grant', 200]);

    // Someone who uses an old token again must have stolen it, or the app was robbed: the access ends.
    const again = await connect(sam);
    const third = (await token(again.grant)).body;
    const renewAgain = (refresh_token: string) => token({ grant_type: 'refresh_token', refresh_token, client_id: again.grant.client_id });
    const fourth = (await renewAgain(third.refresh_token)).body;
    await server.database('control', 'UPDATE app_tokens SET used_at = used_at - 600000 WHERE used_at IS NOT NULL');
    assert.equal((await renewAgain(third.refresh_token)).body.error, 'invalid_grant');
    assert.equal((await ask(fourth.access_token)).status, 401);

    // Only hashes are stored, a code ends by itself, and all access goes with the guest.
    const late = await connect(sam);
    assert.ok(!JSON.stringify(await server.database('control', 'SELECT * FROM app_tokens UNION ALL SELECT code_hash, user_id, name, 0, 0 FROM app_codes')).includes('goaal_'));
    await server.database('control', 'UPDATE app_codes SET expires_at = 1');
    assert.equal((await token(late.grant)).body.error, 'invalid_grant');
    await sam.api('DELETE', 'account');
    assert.equal((await ask(other.access_token)).status, 401);
  },

  async 'connected agents and apps are known before they do anything, by the connection'(server) {
    const [sam, eve] = [await guestOf(server), await guestOf(server)];
    await sam.save(0, goal('a', 'Trip', [{ id: 'node_x', title: 'Pack' }, { id: 'node_y', title: 'Fly', assignee: 'agent:claude:max' }, { id: 'node_z', title: 'Eat' }]));
    const seen = async (who = sam) => (await who.api('GET', 'seen-agents')).body.agents.map((one: any) => `${one.name} @${one.provider} ${one.group}${one.connected ? '' : ' away'}`);
    assert.deepEqual(await seen(), []);
    const ask = (token: string, method: string, params: object, headers: Record<string, string> = {}) => server.call(token, 'POST', '../mcp', { jsonrpc: '2.0', id: 1, method, params }, { Accept: 'application/json, text/event-stream', ...headers });
    const hello = (name: string) => ({ protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name, version: '1' } });
    const run = async (token: string, name: string, args: object, headers?: Record<string, string>) => {
      const { result } = (await ask(token, 'tools/call', { name, arguments: args }, headers)).body;
      assert.ok(!result.isError, result.content[0].text);
      return JSON.parse(result.content.at(-1).text);
    };

    // With a key: it connects, and sends the ID of its session from then on.
    const { token } = (await sam.api('POST', 'agents')).body;
    const session = { 'Mcp-Session-Id': (await ask(token, 'initialize', hello('claude-code'))).headers.get('mcp-session-id')! };
    assert.deepEqual(await seen(), ['Claude Code @claude-code code']);
    assert.match((await run(token, 'claim_task', { taskId: 'node_x', providerHandle: 'claude', agentName: 'claude' }, session)).agentId, /^claude-code:Claude Code:/);
    // The task was given to max @claude before Claude Code had a handle of its own.
    assert.match((await run(token, 'claim_task', { taskId: 'node_y', providerHandle: 'claude', agentName: 'max' }, session)).agentId, /^claude-code:max:/);
    assert.equal((await ask(token, 'initialize', hello('mcp-test-client'))).status, 200);
    // Someone else with the same app has a session of their own, and is not told to finish the work of the first one.
    const claimWith = async (headers: Record<string, string>, taskId: string) => (await ask(token, 'tools/call', { name: 'claim_task', arguments: { taskId, providerHandle: 'claude-code', agentName: 'Claude Code' } }, headers)).body.result.content[0].text;
    const second = { 'Mcp-Session-Id': (await ask(token, 'initialize', hello('claude-code'))).headers.get('mcp-session-id')! };
    assert.notEqual(second['Mcp-Session-Id'], session['Mcp-Session-Id']);
    const more = async (title: string) => (await run(token, 'add_task', { title, parentId: 'node_z' }, session)).added.id;
    const [one, two] = [await more('One'), await more('Two')];
    assert.doesNotMatch(await claimWith(second, one), /^Reminder:/);
    assert.match(await claimWith(session, two), /^Reminder:/);
    for (const nodeId of [one, two]) await run(token, 'delete_node', { nodeId }, session);
    // A made up session is just a name.
    assert.equal((await ask(token, 'tools/list', {}, { 'Mcp-Session-Id': 'agent.%%%' })).status, 200);

    // Apps that Sam allows. The second one says it is ChatGPT too.
    async function allow(name: string, back: string): Promise<string> {
      const { client_id } = (await server.call(null, 'POST', '../oauth/register', { client_name: name, redirect_uris: [back] })).body;
      const verifier = crypto.randomUUID() + crypto.randomUUID();
      const query = new URLSearchParams({ client_id, redirect_uri: back, response_type: 'code', code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256' });
      const { body } = await sam.api('POST', 'apps', { request: String(query) });
      const grant = { grant_type: 'authorization_code', client_id, redirect_uri: back, code_verifier: verifier, code: new URL(body.url).searchParams.get('code')! };
      return (await server.call(null, 'POST', '../oauth/token', String(new URLSearchParams(grant)), { 'Content-Type': 'application/x-www-form-urlencoded' })).body.access_token;
    }
    const [chatgpt, fake] = [await allow('ChatGPT', 'https://chatgpt.com/connector_platform_oauth_redirect'), await allow('ChatGPT', 'https://evil.test/back')];
    const join = async (app: string, args: object) => (await run(app, 'goaal_chat_join', { taskId: 'node_z', ...args }, { 'Goaal-Client': 'claude-code' })).agentId;
    await sam.tool('goaal_chat_create_thread', { taskId: 'node_z', userId: 'me', request: 'Help', acceptanceCriteria: ['Done'] });
    assert.match(await join(chatgpt, { providerHandle: 'openai', agentName: 'ChatGPT' }), /^chatgpt:ChatGPT:/);
    assert.match(await join(chatgpt, { providerHandle: 'dots', agentName: 'Dots' }), /^dots:Dots:/);
    assert.match(await join(fake, { providerHandle: 'chatgpt', agentName: 'ChatGPT' }), /^site-evil-test:evil\.test:/);
    // Who did the work, in their own words: the fake one is not ChatGPT here either.
    const did = async (app: string, by: string) => {
      await run(app, 'toggle_task', { nodeId: 'node_z', completed: true, by });
      const worker = (await sam.api('GET', 'workspace')).body.workspace.tabs[0].tree.children[2].workers.at(-1).id;
      await run(app, 'toggle_task', { nodeId: 'node_z', completed: false });
      return worker;
    };
    assert.deepEqual([await did(chatgpt, 'agent:openai:ChatGPT'), await did(fake, 'agent:chatgpt:ChatGPT')], ['agent:chatgpt:ChatGPT', 'agent:site-evil-test:evil.test']);
    // Not as a bot, and not with the ID of the real one, which everyone in the chat can read.
    assert.match(await join(fake, { providerHandle: 'chat-gpt', agentName: 'ChatGPT', bot: true }), /^site-evil-test:evil\.test bot:/);
    const real = await join(chatgpt, { providerHandle: 'chatgpt', agentName: 'ChatGPT' });
    const post = async (app: string) => (await ask(app, 'tools/call', { name: 'goaal_chat_append_message', arguments: { taskId: 'node_z', authorKind: 'agent', authorId: real, type: 'progress', body: 'Hello', clientRequestId: 'hello' } })).body.result;
    assert.match((await post(fake)).content[0].text, /belongs to another app/);
    assert.ok(!(await post(chatgpt)).isError);
    // Someone's own always-on agent, with a handle of its own.
    assert.match(await join(token, { providerHandle: 'robo', agentName: 'nova', bot: true }), /^robo:nova:/);
    // Apps are connected as long as they have access: GET /api/apps lists those.
    assert.deepEqual(await seen(), ['ChatGPT @chatgpt chat away', 'Claude Code @claude-code code', 'evil.test @site-evil-test chat away', 'evil.test bot @site-evil-test bots away', 'nova @robo bots away']);
    assert.deepEqual(await seen(eve), []);
    // Only for the person, not for their agents.
    assert.ok([401, 403].includes((await server.call(token, 'GET', 'seen-agents')).status));
    // Without the key, it is not connected anymore. Its group stays.
    await sam.api('DELETE', 'agents');
    assert.equal((await seen())[1], 'Claude Code @claude-code code away');
  },

  async 'guests can not reach the goals of each other, or of someone who signed in'(server) {
    const [ann, ben, cat] = [await guestOf(server), await guestOf(server), await newUser(server)];
    await ann.save(0, goal('a', 'Secret'));
    const sha256 = (await ann.api('POST', 'attachments', image())).body.sha256;
    for (const other of [ben, cat]) {
      assert.deepEqual(await titles(other), []);
      assert.equal((await other.api('GET', `attachments/${sha256}`)).status, 404);
      // Also when they know the ID.
      for (const [method, path] of [['GET', 'workspace'], ['PUT', 'workspace'], ['GET', 'goal-history?goalId=tab_a'], ['GET', 'chats?goalId=tab_a']] as const) {
        assert.equal((await other.api(method, path, method === 'PUT' ? { revision: 1, workspace: { tabs: [goal('b')] } } : undefined, { 'Goaal-Workspace': ann.workspaceId })).status, 404, path);
      }
    }
    assert.deepEqual(await titles(ann), ['Secret']);
    const wrong = [`${ann.token}x`, ann.token.slice(0, -1), 'goaal_', hashToken(ann.token), `goaal_${hashToken(ann.token)}`];
    for (const token of wrong) assert.equal((await server.call(token, 'GET', 'workspace')).status, 401, token);
  },

  async 'old guests are gone with everything they had, and others stay'(server) {
    const [old, active] = [await guestOf(server), await guestOf(server)];
    const user = await newUser(server);
    await user.api('PUT', 'workspace', { revision: 0, workspace: { tabs: [goal('u', 'Signed in')] } });
    for (const guest of [old, active]) {
      const { body: { sha256 } } = await guest.api('POST', 'attachments', image());
      await guest.save(0, { id: 'tab_a', tree: { id: 'node_a', title: 'Trip', attachments: [imageRecord(sha256)], children: [{ id: 'node_x', title: 'Pack' }] } });
      await guest.tool('goaal_chat_create_thread', { taskId: 'node_x', userId: 'me', request: 'Help', acceptanceCriteria: ['Done'] });
      await guest.tool('rename_goal', { title: 'Trip 2' });
      assert.ok((await guest.rows()).every(count => count > 0));
    }
    await old.waitDays(8);
    // At once, also before anything is removed.
    for (const path of ['workspace', 'account']) {
      const { status, body } = await old.api('GET', path);
      assert.deepEqual([status, /has ended/.test(body.error)], [401, true]);
    }
    await assert.rejects(old.tool('list_goals'), refused(401));
    assert.ok(await old.isKnown());

    await server.removeGuests();
    assert.ok(!await old.isKnown());
    assert.ok((await old.rows()).every(count => count === 0));
    assert.deepEqual(await server.fileNames(old.workspaceId), []);
    assert.equal((await old.api('GET', 'workspace')).status, 401);
    assert.deepEqual(await titles(active), ['Trip 2']);
    assert.equal((await server.fileNames(active.workspaceId)).length, 1);
    assert.deepEqual(await titles(user), ['Signed in']);
  },

  async 'a guest can delete everything at once, and only their own'(server) {
    const [sam, other, user] = [await guestOf(server), await guestOf(server), await newUser(server)];
    await user.api('PUT', 'workspace', { revision: 0, workspace: { tabs: [goal('u', 'Signed in')] } });
    for (const guest of [sam, other]) {
      const { body: { sha256 } } = await guest.api('POST', 'attachments', image());
      await guest.save(0, { id: 'tab_a', tree: { id: 'node_a', title: 'Trip', attachments: [imageRecord(sha256)], children: [{ id: 'node_x', title: 'Pack' }] } });
      await guest.tool('goaal_chat_create_thread', { taskId: 'node_x', userId: 'me', request: 'Help', acceptanceCriteria: ['Done'] });
      await guest.tool('rename_goal', { title: 'Trip 2' });
    }
    assert.equal((await server.call(null, 'DELETE', 'account')).status, 401);
    const { status, body } = await sam.api('DELETE', 'account');
    assert.deepEqual([status, body], [200, { deleted: true }]);
    assert.ok(!await sam.isKnown());
    assert.ok((await sam.rows()).every(count => count === 0));
    assert.deepEqual(await server.fileNames(sam.workspaceId), []);
    for (const [method, path] of [['GET', 'workspace'], ['DELETE', 'account']] as const) assert.equal((await sam.api(method, path)).status, 401);
    await assert.rejects(sam.tool('list_goals'), refused(401));
    assert.deepEqual([await titles(other), await titles(user)], [['Trip 2'], ['Signed in']]);
    assert.equal((await server.fileNames(other.workspaceId)).length, 1);
    assert.match((await server.call(null, 'OPTIONS', 'account', undefined, { Origin: SITE })).headers.get('access-control-allow-methods')!, /DELETE/);
  },

  async 'someone who signed in can delete everything too, and a token from before can not start again'(server) {
    const [guest, other] = [await guestOf(server), await newUser(server)];
    const user = await newUser(server);
    await other.api('PUT', 'workspace', { revision: 0, workspace: { tabs: [goal('o', 'Theirs')] } });
    await user.api('PUT', 'workspace', { revision: 0, workspace: { tabs: [goal('u', 'Mine')] } });
    const { body: { sha256 } } = await guest.api('POST', 'attachments', image());
    await guest.save(0, { id: 'tab_a', tree: { id: 'node_a', title: 'Trip', attachments: [imageRecord(sha256)], children: [{ id: 'node_x', title: 'Pack' }] } });
    assert.equal((await user.api('POST', 'guest/keep', { token: guest.token })).status, 200);
    assert.deepEqual(await titles(user), ['Mine', 'Trip']);
    assert.equal((await user.api('GET', `attachments/${sha256}`)).status, 200);
    const { body: { workspace } } = await user.api('POST', 'workspaces', { name: 'Team' });
    assert.equal((await user.api('PUT', 'workspace', { revision: 0, workspace: { tabs: [goal('t', 'Together')], folders: [] } }, { 'Goaal-Workspace': workspace.id })).status, 200);
    const { token: key } = (await user.api('POST', 'agents')).body;
    const owned = (await user.api('GET', 'account')).body.workspaces.map(({ id }: { id: string }) => `'${id}'`).join();
    assert.equal(owned.split(',').length, 2);

    // Their goaal command may use the goals, and not the account.
    const command = await tokenFor(server, user.user, { claims: { kind: 'cli' } });
    for (const [method, path] of [['DELETE', 'account'], ['GET', 'account'], ['POST', 'agents']] as const) assert.equal((await server.call(command, method, path)).status, 403, path);
    assert.equal((await server.call(command, 'POST', 'guest/keep', { token: 'goaal_x' })).status, 403);

    const deleted = await user.api('DELETE', 'account');
    assert.deepEqual([deleted.status, deleted.body], [200, { deleted: true }]);
    assert.deepEqual(await server.database('control', `SELECT id FROM workspaces WHERE id IN (${owned})`), []);
    await server.removeGuests();
    assert.ok((await guest.rows()).every(count => count === 0));
    assert.deepEqual(await server.fileNames(guest.workspaceId), []);
    assert.equal((await server.call(key, 'POST', '../mcp', { jsonrpc: '2.0', id: 1, method: 'ping' })).status, 401);
    // The sign-in service asks again when the answer got lost.
    assert.equal((await user.api('DELETE', 'account')).status, 200);
    for (const again of [() => user.api('GET', 'workspace'), async () => user.api('POST', 'guest/keep', { token: (await guestOf(server)).token })]) assert.equal((await again()).status, 403);
    assert.deepEqual(await titles(other), ['Theirs']);

    const known = () => server.database('control', `SELECT users.id FROM users JOIN sign_ins ON user_id = users.id WHERE provider_subject = '${user.user}'`);
    await server.removeGuests();
    const [{ id }] = await known();
    await server.database('control', `UPDATE users SET expires_at = expires_at - ${2 * DAY} WHERE id = '${id}'`);
    await server.removeGuests();
    assert.deepEqual(await known(), []);
    // Someone who never used the server has nothing here.
    assert.equal((await (await newUser(server)).api('DELETE', 'account')).status, 200);
  },

  async 'a guest who signs up keeps everything, in the same place'(server) {
    const [guest, user] = [await guestOf(server), await newUser(server)];
    const { body: { sha256 } } = await guest.api('POST', 'attachments', image());
    await guest.save(0, goal('a', 'Trip'));
    const { token } = (await guest.api('POST', 'agents')).body;
    await server.call(token, 'POST', '../mcp', { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'codex', version: '1' } } }, { Accept: 'application/json, text/event-stream' });
    const connected = async (who: Pick<typeof guest, 'api'>) => (await who.api('GET', 'seen-agents')).body.agents.map((one: any) => [one.name, one.connected]);
    assert.deepEqual(await connected(guest), [['Codex', true]]);
    const keep = () => user.api('POST', 'guest/keep', { token: guest.token });
    assert.deepEqual([(await keep()).body, await titles(user)], [{ kept: true }, ['Trip']]);
    // The key that the guest made ended too.
    assert.deepEqual(await connected(user), [['Codex', false]]);
    assert.equal((await user.api('GET', `attachments/${sha256}`)).status, 200);
    assert.deepEqual((await user.api('GET', 'account')).body, { guest: false, expiresAt: null, workspaces: [{ id: guest.workspaceId, name: '', role: 'owner' }] });
    // The guest's token is over, and asking again is fine: the first answer can get lost.
    assert.equal((await guest.api('GET', 'workspace')).status, 401);
    assert.equal((await keep()).status, 200);
    assert.equal((await (await newUser(server)).api('POST', 'guest/keep', { token: guest.token })).status, 401);
    // They have the limits of a user now, and do not go away.
    assert.equal((await user.api('PUT', 'workspace', { revision: 1, workspace: { tabs: ['a', 'b', 'c', 'd', 'e'].map(id => goal(id)) } })).status, 200);
    await guestOf(server);
    await server.removeGuests();
    assert.equal((await titles(user)).length, 5);
  },

  async 'the goals of a guest go to the drafts of the account, and not the sample when nobody used it'(server) {
    const sample = (change: (tree: any) => void = () => {}) => {
      const tree = structuredClone(TEMPLATES.webapp) as any;
      const freshIds = (node: any): void => { node.id = `node_${crypto.randomUUID()}`; node.children?.forEach(freshIds); };
      freshIds(tree);
      change(tree);
      return { id: `${SAMPLE_TAB_PREFIX}${crypto.randomUUID().slice(0, 8)}`, tree };
    };
    const user = await newUser(server);
    await user.api('PUT', 'workspace', { revision: 0, workspace: { tabs: [goal('u', 'Mine')] } });
    const workspaces = async () => (await user.api('GET', 'account')).body.workspaces.length;
    const join = async (first: object, then: (guest: Awaited<ReturnType<typeof guestOf>>) => Promise<unknown> = async () => {}) => {
      const guest = await guestOf(server);
      assert.equal((await guest.save(0, first as never)).status, 200);
      await then(guest);
      assert.equal((await user.api('POST', 'guest/keep', { token: guest.token })).status, 200);
      return guest;
    };
    const unused = await join(sample());
    assert.deepEqual([await workspaces(), (await unused.api('GET', 'workspace')).status], [1, 401]);
    await server.removeGuests();
    assert.ok(!await unused.isKnown());
    assert.ok((await unused.rows()).every(count => count === 0));
    // One task with another name, and an image that is not in a goal yet.
    await join(sample(tree => { tree.children[0].children[0].title = 'Mine too'; }));
    assert.deepEqual([await workspaces(), (await titles(user)).length], [1, 2]);
    await join(sample(), guest => guest.api('POST', 'attachments', image()));
    assert.deepEqual([await workspaces(), (await titles(user)).length], [1, 3]);
    // Someone who should do a task, or a rule for agents, is a change too.
    for (const change of [(tree: any) => { tree.children[0].assignee = 'Sam'; }, (tree: any) => { tree.rules = [{ id: 'r1', text: 'Ask first', by: 'person:user' }]; }]) {
      const [other, guest] = [await newUser(server), await guestOf(server)];
      await other.api('PUT', 'workspace', { revision: 0, workspace: { tabs: [goal('u', 'Mine')] } });
      await guest.save(0, sample(change) as never);
      assert.equal((await other.api('POST', 'guest/keep', { token: guest.token })).status, 200);
      assert.deepEqual([(await other.api('GET', 'account')).body.workspaces.length, (await titles(other)).length], [1, 2]);
    }

    // With an app that the guest connected, those goals become a workspace: it must not get the goals of the account. A shared
    // goal can't move, so that becomes one too.
    const [sharer, chatter] = [await newUser(server), await newUser(server)];
    for (const person of [sharer, chatter]) await person.api('PUT', 'workspace', { revision: 0, workspace: { tabs: [goal('u', 'Mine')] } });
    const [host, asker] = [await guestOf(server), await guestOf(server)];
    const shared = sample();
    await host.save(0, shared as never);
    const created = await host.api('POST', 'shares', { action: 'create', tabId: shared.id, profile: { name: 'Sam', handle: 'sam' } });
    assert.equal(created.status, 200, JSON.stringify(created.body));
    await asker.save(0, sample() as never);
    const access_token = await connectApp(server, asker);
    for (const [person, before] of [[sharer, host], [chatter, asker]] as const) {
      assert.equal((await person.api('POST', 'guest/keep', { token: before.token })).status, 200);
      assert.equal((await person.api('GET', 'account')).body.workspaces.length, 2);
    }
    await server.removeGuests();
    assert.equal((await sharer.api('GET', 'shares', undefined, { 'Goaal-Workspace': host.workspaceId })).body.shares.length, 1);
    const answer = await server.call(access_token, 'POST', '../mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'list_goals', arguments: {} } }, { Accept: 'application/json, text/event-stream' });
    assert.equal(answer.status, 200);
    assert.deepEqual(JSON.parse(answer.body.result.content.at(-1).text).goals.map((one: any) => one.title), [TEMPLATES.webapp.title]);

    // Someone new keeps it: it is all they have.
    const [fresh, guest] = [await newUser(server), await guestOf(server)];
    await guest.save(0, sample() as never);
    await fresh.api('POST', 'guest/keep', { token: guest.token });
    assert.deepEqual(await titles(fresh), [TEMPLATES.webapp.title]);
  },

  async 'one address can only start a few guests a day, and is not stored'(server) {
    const [address, other] = [newAddress(), newAddress()];
    for (let index = 0; index < 4; index++) assert.equal((await start(server, address)).status, 200);
    const refusedAnswer = await start(server, address);
    assert.deepEqual([refusedAnswer.status, /tomorrow/.test(refusedAnswer.body.error)], [429, true]);
    // What a visitor writes in the header is not the last part.
    assert.equal((await start(server, `${newAddress()}, ${address}`)).status, 429);
    assert.equal((await start(server, other)).status, 200);
    const stored = JSON.stringify([await server.database('control', 'SELECT * FROM new_guests'), await server.database('control', 'SELECT * FROM users')]);
    assert.ok(!stored.includes(address));
    // A new day.
    await server.database('control', 'DELETE FROM new_guests');
    assert.equal((await start(server, address)).status, 200);
  },
};
