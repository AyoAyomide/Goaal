// The sockets that tell open pages about changes: models/news.ts.
import { after, before, test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer, request as httpRequest } from 'node:http';
import type { AddressInfo } from 'node:net';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { exportJWK, generateKeyPair } from 'jose';
import { WebSocket } from 'ws';
import { readSettings } from '../../src/config.ts';
import { createAppHandler } from '../../src/node/app-server.ts';
import { createUsers, openDatabases } from '../../src/node/databases.ts';
import { openOwnGoals } from '../../src/node/own-goals.ts';
import { createGoalMiddleware } from '../../src/node/vite-api.ts';
import { identityOf, request, SIGN_IN_SETTINGS, SITE, tokenFor } from '../goal-suite.ts';
import type { SignInServer } from '../goal-suite.ts';

const pair = await generateKeyPair('ES256', { extractable: true });
const jwk = async (key: CryptoKey) => ({ ...await exportJWK(key), alg: 'ES256', kid: 'test' });
const signer = { keys: { trusted: JSON.stringify(await jwk(pair.privateKey)) } } as SignInServer;
const SIGN_IN = { ...SIGN_IN_SETTINGS, GOAAL_AUTH_KEYS: JSON.stringify({ keys: [await jwk(pair.publicKey)] }) };

async function folder(t: TestContext): Promise<string> {
  const path = await mkdtemp(join(tmpdir(), 'goaal-news-'));
  t.after(() => rm(path, { recursive: true, force: true, maxRetries: 5 }));
  return path;
}

async function start(t: TestContext, values: Record<string, string | undefined> = {}) {
  const directory = await folder(t);
  const settings = readSettings({ ...SIGN_IN, GOAAL_GUESTS_PER_ADDRESS: '50', GOAAL_NEWS_WAIT_MS: '50', ...values });
  const users = createUsers(directory, settings);
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;
  const handler = createAppHandler({ settings, users, port });
  server.on('request', handler);
  handler.serveSockets(server);
  t.after(() => { users.close(); server.closeAllConnections(); server.close(); });
  const url = `http://127.0.0.1:${port}`;
  const call = (token: string | null, method: string, path: string, body?: unknown) => request(fetch, url, token, method, path, body);
  const guest = async (): Promise<string> => (await call(null, 'POST', 'guest')).body.token;
  return { url, users, settings, directory, call, guest, tool: (user: string, name: string, args?: Record<string, unknown>) => users.callTool(identityOf(user), name, args) };
}

interface Page { socket: WebSocket; said: any[]; next(): Promise<any>; closed: Promise<number>; quiet(ms?: number): Promise<void> }
// What a page asks for before it opens its socket.
async function ticketFor(url: string, token: string, workspace?: string): Promise<string> {
  const response = await fetch(`${url}/api/news/ticket`, { method: 'POST', headers: { Authorization: `Bearer ${token}`, Origin: SITE, ...(workspace ? { 'Goaal-Workspace': workspace } : {}) } });
  if (!response.ok) throw new Error(String(response.status));
  return ((await response.json()) as { ticket: string }).ticket;
}
async function openPage(t: TestContext, url: string, token: string | null, { origin = SITE, workspace }: { origin?: string; workspace?: string } = {}): Promise<Page> {
  const ticket = token ? await ticketFor(url, token, workspace) : null;
  const socket = new WebSocket(`${url.replace('http', 'ws')}/api/news`, ['goaal-v1', ...(ticket ? [`goaal-ticket.${ticket}`] : [])], { origin });
  t.after(() => socket.terminate());
  const said: any[] = [];
  let seen = 0;
  const waiting: (() => void)[] = [];
  socket.on('message', data => { said.push(String(data) === 'pong' ? 'pong' : JSON.parse(String(data))); for (const wake of waiting.splice(0)) wake(); });
  const closed = new Promise<number>(done => socket.on('close', done));
  await new Promise<void>((done, fail) => {
    socket.on('open', done);
    socket.on('unexpected-response', (_request, response) => fail(new Error(String(response.statusCode))));
    socket.on('error', fail);
  });
  return {
    socket, said, closed,
    async next() {
      const late = AbortSignal.timeout(5000);
      while (said.length <= seen) await Promise.race([new Promise<void>(done => waiting.push(done)), once(late, 'abort').then(() => assert.fail('No message came.'))]);
      return said[seen++];
    },
    async quiet(ms = 250) { await delay(ms); assert.deepEqual(said.slice(seen), []); },
  };
}
const goal = (id: string, title = id) => ({ id: `tab_${id}`, tree: { id: `node_${id}`, title, children: [] } });

test('an open page hears about each change, whoever made it, and never about its text', async t => {
  const { url, call, tool } = await start(t);
  const sam = await tokenFor(signer, 'sam');
  await call(sam, 'PUT', 'workspace', { revision: 0, workspace: { tabs: [goal('a', 'Secret plan')] } });
  const [phone, laptop] = [await openPage(t, url, sam), await openPage(t, url, sam)];
  assert.equal(phone.socket.protocol, 'goaal-v1');
  const hello = await phone.next();
  assert.deepEqual(hello, { type: 'hello', pingSeconds: 60, checkSeconds: 300, hiddenSeconds: 300, goals: 1, chats: {}, sharing: '' });
  await laptop.next();

  // Reading is no news.
  await call(sam, 'GET', 'workspace');
  await phone.quiet();

  // A person, an agent, and work on a task.
  await call(sam, 'PUT', 'workspace', { revision: 1, workspace: { tabs: [goal('a', 'Secret plan 2')] } });
  for (const page of [phone, laptop]) assert.deepEqual(await page.next(), { type: 'news', goals: 2, chats: {}, sharing: '' });
  await delay(80);
  const { result } = await tool('sam', 'add_task', { title: 'Buy a ring' });
  assert.equal((await phone.next()).goals, 3);
  await delay(80);
  const claimed = await tool('sam', 'claim_task', { taskId: JSON.parse(result!).added.id, agentName: 'Max', providerHandle: 'claude-code' });
  assert.ok(claimed.result, claimed.error);
  const work = await phone.next();
  assert.ok(work.chats.tab_a > 0);
  assert.doesNotMatch(JSON.stringify(phone.said), /secret|a ring|\bmax\b/i);
  assert.equal((await call(sam, 'GET', 'work?goalId=tab_a')).body.work[0].active, true);

  // What a person writes in the chat, and a comment under it.
  await delay(80);
  let replyTo: string | null = null;
  for (const body of ['A secret message', 'A secret comment']) {
    const wrote: { status: number; body: any } = await call(sam, 'POST', 'chats', { goalId: 'tab_a', post: { id: replyTo ? 'p2' : 'p1', body, replyTo } });
    assert.equal(wrote.status, 200);
    replyTo = wrote.body.messageId;
    const at = Date.now();
    assert.ok((await phone.next()).chats.tab_a > 0);
    assert.ok(Date.now() - at < 1000);
    await delay(80);
  }
  assert.doesNotMatch(JSON.stringify(phone.said), /secret/i);
});

test('quick changes become few messages, and the last one has everything', async t => {
  const { url, call, tool } = await start(t, { GOAAL_NEWS_WAIT_MS: '300' });
  const sam = await tokenFor(signer, 'sam');
  await call(sam, 'PUT', 'workspace', { revision: 0, workspace: { tabs: [goal('a')] } });
  const page = await openPage(t, url, sam);
  await Promise.all(Array.from({ length: 30 }, (_, index) => tool('sam', 'add_task', { title: `Task ${index}` })));
  for (const end = Date.now() + 5000; page.said.at(-1)?.goals !== 31 && Date.now() < end;) await delay(50);
  assert.equal(page.said.at(-1).goals, 31);
  assert.ok(page.said.length <= 5, `${page.said.length} messages`);
});

test('while changes keep coming, the messages get rarer, and after a quiet moment they are quick again', async t => {
  const { url, call, tool } = await start(t, { GOAAL_NEWS_WAIT_MS: '50', GOAAL_NEWS_LONGEST_WAIT_SECONDS: '0.8' });
  const sam = await tokenFor(signer, 'sam');
  await call(sam, 'PUT', 'workspace', { revision: 0, workspace: { tabs: [goal('a')] } });
  const page = await openPage(t, url, sam);
  let count = 1;
  for (const end = Date.now() + 3000; Date.now() < end; count++) { await tool('sam', 'add_task', { title: `Task ${count}` }); await delay(10); }
  await delay(1700);
  assert.equal(page.said.at(-1).goals, count);
  // At 50 ms each it would be about 60.
  assert.ok(page.said.length <= 12, `${page.said.length} messages`);
  const before = page.said.length;
  await tool('sam', 'add_task', { title: 'One more' });
  await delay(100);
  assert.equal(page.said.length, before + 1);
});

test('a page whose connection is gone does not keep the place of another one', async t => {
  const { url, call } = await start(t, { GOAAL_MAX_TABS: '1', GOAAL_NEWS_CHECK_SECONDS: '0.4', GOAAL_HIDDEN_TAB_SECONDS: '0.1' });
  const sam = await tokenFor(signer, 'sam');
  await call(sam, 'GET', 'workspace');
  // It never says anything, and does not answer when the server closes it.
  const gone = await openPage(t, url, sam);
  await assert.rejects(openPage(t, url, sam), /429/);
  gone.socket.pause();
  await delay(1000);
  const page = await openPage(t, url, sam);
  // One that asks keeps its place.
  for (let count = 0; count < 3; count++) { await delay(400); page.socket.send('look'); }
  await delay(50);
  await assert.rejects(openPage(t, url, sam), /429/);
});

test('the chats say when an agent on call turns stale, because no news comes then', async t => {
  const { call, tool } = await start(t);
  const sam = await tokenFor(signer, 'sam');
  await call(sam, 'PUT', 'workspace', { revision: 0, workspace: { tabs: [goal('a')] } });
  const chats = async () => (await call(sam, 'GET', 'chats?goalId=tab_a')).body;
  assert.equal((await chats()).lookAgainMs, null);
  const joined = await tool('sam', 'goaal_chat_on_call', { action: 'start', goalId: 'tab_a', agentName: 'Max', providerHandle: 'claude-code', intervalMinutes: 15 });
  assert.ok(joined.result, joined.error);
  const { onCall, lookAgainMs } = await chats();
  assert.equal(onCall.length, 1);
  assert.ok(lookAgainMs > 29 * 60_000 && lookAgainMs <= 30 * 60_000 + 1000, String(lookAgainMs));
});

test('a page that leaves while a database is missing does not stop the server', async t => {
  const { url, call, directory } = await start(t);
  const sam = await tokenFor(signer, 'sam');
  await call(sam, 'GET', 'workspace');
  const [page, other] = [await openPage(t, url, sam), await openPage(t, url, sam)];
  const { readdir, rename } = await import('node:fs/promises');
  const shards = (await readdir(directory)).filter(name => /^shard_\d+\.db$/.test(name));
  for (const name of shards) await rename(join(directory, name), join(directory, `${name}.away`));
  // An error that nobody catches here fails the test.
  page.socket.close();
  await page.closed;
  other.socket.send('look');
  assert.equal(await other.closed, 4001);
  for (const name of shards) await rename(join(directory, `${name}.away`), join(directory, name));
  assert.equal((await call(sam, 'GET', 'workspace')).status, 200);
});

test('the page of the dev server hears what another Goaal program saves', async t => {
  const directory = await folder(t);
  const goals = await openOwnGoals(directory);
  const { serveNews } = createGoalMiddleware({ directory });
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  serveNews(server);
  t.after(() => { goals.close(); server.closeAllConnections(); server.close(); });
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const page = await openPage(t, url, null, { origin: url });
  await page.next();
  await goals.repository.update(workspace => { workspace.tabs = [goal('a')] as never; });
  assert.equal((await page.next()).goals, 1);
});

test('nobody else hears anything, and only an allowed page with a sign-in gets a socket', async t => {
  const { url, call, guest } = await start(t);
  const sam = await tokenFor(signer, 'sam');
  await call(sam, 'GET', 'workspace');
  const other = await openPage(t, url, await guest());
  await other.next();
  await call(sam, 'PUT', 'workspace', { revision: 0, workspace: { tabs: [goal('a')] } });
  await other.quiet();
  const status = (token: string | null, options?: object) => openPage(t, url, token, options).then(() => 101, error => Number(error.message));
  assert.equal(await status(null), 401);
  assert.equal(await status('goaal_wrong'), 401);
  assert.equal(await status(sam, { origin: 'https://evil.test' }), 403);
  // The key of an agent is not for pages.
  assert.equal(await status((await call(sam, 'POST', 'agents')).body.token), 403);
  assert.equal((await call(sam, 'GET', 'news')).status, 426);
});

test('a ticket opens one socket, soon, and the sign-in itself is never in the list of protocols', async t => {
  const { url, call, directory } = await start(t, { GOAAL_SOCKET_TICKET_SECONDS: '0.3' });
  const sam = await tokenFor(signer, 'sam');
  await call(sam, 'GET', 'workspace');
  const open = (protocols: string[], headers: Record<string, string> = {}) => new Promise<number>((done, fail) => {
    const socket = new WebSocket(`${url.replace('http', 'ws')}/api/news`, ['goaal-v1', ...protocols], { headers });
    t.after(() => socket.terminate());
    socket.on('open', () => done(101));
    socket.on('unexpected-response', (_request, response) => done(response.statusCode!));
    socket.on('error', fail);
  });
  const ticket = await ticketFor(url, sam);
  // Nobody who reads the database can use it.
  const database = new DatabaseSync(join(directory, 'control.db'), { readOnly: true });
  const rows = JSON.stringify(database.prepare('SELECT * FROM socket_tickets').all());
  database.close();
  assert.match(rows, /ticket_hash/);
  assert.ok(!rows.includes(ticket) && !rows.includes(sam));

  // Two at the same moment: only one of them.
  assert.deepEqual((await Promise.all([open([`goaal-ticket.${ticket}`]), open([`goaal-ticket.${ticket}`])])).sort(), [101, 401]);
  assert.equal(await open([`goaal-ticket.${ticket}`]), 401);
  const late = await ticketFor(url, sam);
  await delay(400);
  assert.equal(await open([`goaal-ticket.${late}`]), 401);
  assert.equal(await open(['goaal-ticket.']), 401);
  assert.equal(await open([`goaal-auth.${sam}`]), 401);
  // The goaal command can send headers. A ticket that is wrong is not made good by them.
  assert.equal(await open([], { Authorization: `Bearer ${sam}` }), 101);
  assert.equal(await open([`goaal-ticket.${late}`], { Authorization: `Bearer ${sam}` }), 401);
});

test('a page can check its connection, and ask if it missed something', async t => {
  const { url, call } = await start(t);
  const sam = await tokenFor(signer, 'sam');
  await call(sam, 'PUT', 'workspace', { revision: 0, workspace: { tabs: [goal('a')] } });
  const page = await openPage(t, url, sam);
  await page.next();
  page.socket.send('ping');
  assert.equal(await page.next(), 'pong');
  page.socket.send('look');
  assert.deepEqual(await page.next(), { type: 'news', goals: 1, chats: {}, sharing: '' });
  // Again at once: too soon.
  page.socket.send('look');
  await page.quiet();
  page.socket.send('something else');
  assert.equal(await page.closed, 4002);
});

test('a socket ends with the access to the goals', async t => {
  // With a relay, the shard also tells that one when nobody looks anymore. It must not mind that the goals are gone.
  const { url, call, guest, users, directory, settings } = await start(t, { GOAAL_RELAY_URL: 'http://127.0.0.1:9' });
  // A guest who deletes the goals, and one who signs in.
  const [gone, kept] = [await guest(), await guest()];
  const pages = await Promise.all([gone, kept].map(token => openPage(t, url, token)));
  await call(kept, 'PUT', 'workspace', { revision: 0, workspace: { tabs: [goal('a')] } });
  assert.equal((await call(gone, 'DELETE', 'account')).status, 200);
  assert.equal(await pages[0]!.closed, 4001);
  await assert.rejects(openPage(t, url, gone), /401/);
  const zoe = await tokenFor(signer, 'zoe');
  assert.equal((await call(zoe, 'POST', 'guest/keep', { token: kept })).status, 200);
  assert.equal(await pages[1]!.closed, 4001);
  await assert.rejects(openPage(t, url, kept), /401/);

  // A workspace that moves to another shard: the page connects again, there.
  const page = await openPage(t, url, zoe);
  const databases = openDatabases(directory, settings);
  let place;
  try { place = await databases.gateway.find(identityOf('zoe')); } finally { databases.close(); }
  await users.moveWorkspace(place.access.workspaceId, place.shardId === 'shard_0' ? 'shard_1' : 'shard_0');
  assert.equal(await page.closed, 4001);
  const again = await openPage(t, url, zoe);
  assert.equal((await again.next()).goals, 1);
  await call(zoe, 'PUT', 'workspace', { revision: 1, workspace: { tabs: [goal('a', 'Moved')] } });
  assert.equal((await again.next()).goals, 2);
});

test('a page hears about the workspace it shows, and only for as long as its person may look there', async t => {
  const { url, call } = await start(t);
  const [ann, ben] = [await tokenFor(signer, 'ann'), await tokenFor(signer, 'ben')];
  const computer = await tokenFor(signer, 'ben', { claims: { kind: 'cli', device: 'laptop' } });
  const team = (await call(ann, 'POST', 'workspaces', { name: 'Team' })).body.workspace.id as string;
  const there = (token: string) => openPage(t, url, token, { workspace: team });
  const join = async (may: { read: boolean; write: boolean }) => {
    const { body: { code } } = await call(ann, 'POST', `workspaces/${team}/invites`, { ...may, name: 'Ann' });
    assert.equal((await call(ben, 'POST', 'invites/accept', { code, name: 'Ben' })).status, 200);
    return (await call(ben, 'GET', `workspaces/${team}/people`)).body.me as string;
  };
  const allow = (id: string, may: object) => call(ann, 'PUT', `workspaces/${team}/people/${id}`, may);
  await call(ben, 'GET', 'workspace');
  // Someone who is not in it, and a workspace that is not there.
  await assert.rejects(there(ben), /404/);
  await assert.rejects(openPage(t, url, ann, { workspace: 'w_made_up' }), /404/);

  let me = await join({ read: true, write: true });
  const [page, drafts, command] = [await there(ben), await openPage(t, url, ben), await there(computer)];
  for (const one of [page, drafts, command]) assert.equal((await one.next()).goals, 0);
  const save = async (token: string, title: string) => {
    const response = await fetch(`${url}/api/workspace`, { headers: { Authorization: `Bearer ${token}`, 'Goaal-Workspace': team } });
    const { revision } = await response.json() as { revision: number };
    const saved = await fetch(`${url}/api/workspace`, { method: 'PUT', headers: { Authorization: `Bearer ${token}`, 'Goaal-Workspace': team, 'Content-Type': 'application/json' }, body: JSON.stringify({ revision, workspace: { tabs: [goal('a', title)], folders: [] } }) });
    assert.equal(saved.status, 200);
  };
  await save(ann, 'Plan');
  assert.equal((await page.next()).goals, 1);
  assert.equal((await command.next()).goals, 1);
  await drafts.quiet();

  // The owner lets Ben only look: the page asks again, and hears on.
  await allow(me, { read: true, write: false });
  assert.equal(await page.closed, 4001);
  assert.equal(await command.closed, 4001);
  const looks = await there(ben);
  await looks.next();
  // And then only add: nothing says what happens there.
  await allow(me, { read: false, write: true });
  assert.equal(await looks.closed, 4001);
  await assert.rejects(there(ben), /403/);

  // Ben gives his computer less than he has himself.
  await allow(me, { read: true, write: true });
  const [open, laptop] = [await there(ben), await there(computer)];
  await Promise.all([open.next(), laptop.next()]);
  assert.equal((await call(ben, 'PUT', `workspaces/${team}/connections/cli_laptop`, { read: false, write: true })).status, 200);
  assert.equal(await laptop.closed, 4001);
  await assert.rejects(there(computer), /403/);

  // Ann takes him out. His drafts are still his.
  const last = await there(ben);
  await last.next();
  assert.equal((await call(ann, 'DELETE', `workspaces/${team}/people/${me}`)).status, 200);
  assert.equal(await last.closed, 4001);
  await assert.rejects(there(ben), /404/);
  await drafts.quiet();

  // He comes back, and the whole workspace goes.
  me = await join({ read: true, write: true });
  const again = await there(ben);
  await again.next();
  assert.equal((await call(ann, 'DELETE', `workspaces/${team}`, { name: 'Team' })).status, 200);
  assert.equal(await again.closed, 4001);
  await assert.rejects(there(ben), /404/);
  await drafts.quiet();
});

test('an old socket is closed instead of hearing news, and there is a limit for each workspace', async t => {
  const { url, call, guest } = await start(t, { GOAAL_SOCKET_HOURS: String(0.3 / 3600), GOAAL_MAX_TABS: '2' });
  const token = await guest();
  const page = await openPage(t, url, token);
  await openPage(t, url, token);
  await assert.rejects(openPage(t, url, token), /429/);
  await page.next();
  await delay(400);
  await call(token, 'PUT', 'workspace', { revision: 0, workspace: { tabs: [goal('a')] } });
  assert.equal(await page.closed, 4001);
  assert.deepEqual(page.said.slice(1), [{ type: 'ended' }]);
});

test('sockets can be turned off, and a code from outside never makes a database', async t => {
  const { url, call, guest, directory } = await start(t, { GOAAL_SOCKETS: '0', GOAAL_RELAY_URL: 'https://relay.test' });
  await assert.rejects(openPage(t, url, await guest()), /404/);
  const code = `shard_77.${'a'.repeat(43)}`;
  assert.equal((await call(null, 'POST', 'shares/changed', { goals: [code, 5], members: 'x' })).status, 200);
  assert.equal((await call(null, 'PUT', `attachments/upload/${code}`, new Uint8Array(5))).status, 404);
  const { readdir } = await import('node:fs/promises');
  assert.ok(!(await readdir(directory)).some(name => name.startsWith('shard_77')));
});

test('a request that offers HTTP/2 is answered as usual, with its body and headers', async t => {
  const { url, call, guest } = await start(t);
  const token = await guest();
  // More than one packet, so that a part of the body comes after the headers.
  const body = JSON.stringify({ revision: 0, workspace: { tabs: [goal('a', 'Zoë '.repeat(100)), { ...goal('b'), tree: { ...goal('b').tree, children: Array.from({ length: 10 }, (_, index) => ({ id: `task_${index}`, title: `Task ${index}`, notes: `${index}`.repeat(9_000), children: [] })) } }] } });
  const ask = (method: string, text = '') => new Promise<{ status: number; type?: string; origin?: string; text: string }>((done, fail) => {
    const asked = httpRequest(`${url}/api/workspace`, { method, headers: {
      Authorization: `Bearer ${token}`, Origin: SITE, 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(text), Connection: 'Upgrade, HTTP2-Settings', Upgrade: 'h2c', 'HTTP2-Settings': 'AAMAAABkAAQAAP__',
    } }, async response => {
      const parts: Buffer[] = [];
      for await (const part of response) parts.push(part as Buffer);
      done({ status: response.statusCode!, type: response.headers['content-type'], origin: response.headers['access-control-allow-origin'], text: Buffer.concat(parts).toString() });
    }).on('error', fail);
    asked.write(text.slice(0, 50_000));
    setTimeout(() => asked.end(text.slice(50_000)), 50);
  });
  const saved = await ask('PUT', body);
  assert.equal(saved.status, 200, saved.text);
  const read = await ask('GET');
  assert.deepEqual([read.status, read.origin], [200, SITE]);
  assert.deepEqual(JSON.parse(read.text).workspace.tabs[1].tree.children.map((task: any) => task.notes), Array.from({ length: 10 }, (_, index) => `${index}`.repeat(9_000)));
  assert.equal((await call(token, 'GET', 'workspace')).body.revision, 1);
});

test('without sign-in, the page of this computer hears about changes too', async t => {
  const goals = await openOwnGoals(await folder(t));
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;
  const handler = createAppHandler({ goals, port });
  server.on('request', handler);
  handler.serveSockets(server);
  t.after(() => { goals.close(); server.closeAllConnections(); server.close(); });
  const url = `http://127.0.0.1:${port}`;
  const page = await openPage(t, url, null, { origin: url });
  assert.equal((await page.next()).goals, 0);
  await goals.repository.update(workspace => { workspace.tabs = [goal('a')] as never; });
  assert.equal((await page.next()).goals, 1);
  await assert.rejects(openPage(t, url, null, { origin: 'https://evil.test' }), /403/);
});

// The relay and the server together. The relay of the other tests does not know this server, so it gets its own.
const RELAY = process.env.GOAAL_TEST_RELAY_URL;
const servers: Record<string, (body: Buffer) => void> = {};
let hears: ReturnType<typeof createServer> | undefined;
before(async () => {
  const port = Number(process.env.GOAAL_TEST_SERVER_PORT);
  if (!port) return;
  // What the relay says goes to every server of these tests.
  hears = createServer(async (req, res) => {
    const parts: Buffer[] = [];
    for await (const part of req) parts.push(part as Buffer);
    for (const tell of Object.values(servers)) tell(Buffer.concat(parts));
    res.end('{}');
  }).listen(port, '127.0.0.1');
  await once(hears, 'listening');
});
after(() => { hears?.closeAllConnections(); hears?.close(); });

test('someone else’s change to a shared goal arrives by itself', { skip: !(RELAY && process.env.GOAAL_TEST_SERVER_PORT) && 'needs scripts/with-relay.ts' }, async t => {
  const { url, call } = await start(t, { GOAAL_RELAY_URL: RELAY });
  servers[url] = body => { void fetch(`${url}/api/shares/changed`, { method: 'POST', body: new Uint8Array(body) }); };
  t.after(() => { delete servers[url]; });
  const [ann, ben] = [await tokenFor(signer, 'ann'), await tokenFor(signer, 'ben')];
  await call(ann, 'PUT', 'workspace', { revision: 0, workspace: { tabs: [goal('a', 'Trip')] } });
  const { body: { code } } = await call(ann, 'POST', 'shares', { action: 'create', tabId: 'tab_a' });
  const host = await openPage(t, url, ann);
  const until = async (what: string, isTrue: () => Promise<boolean> | boolean) => {
    for (const end = Date.now() + 8000; Date.now() < end; await delay(50)) if (await isTrue()) return;
    assert.fail(`Not in time: ${what}`);
  };
  const shareOf = async (token: string) => (await call(token, 'GET', 'shares')).body.shares[0];
  await until('the relay follows', async () => (await shareOf(ann))?.live === true);

  // Someone joins: the host's page hears that the members changed.
  let sharing = host.said.at(-1).sharing;
  await call(ben, 'POST', 'shares', { action: 'join', code, profile: { kind: 'person', name: 'Ben' } });
  await until('the host hears about the member', () => host.said.at(-1).sharing !== sharing);
  const member = await openPage(t, url, ben);
  await until('the member is online for as long as the page is open', async () => (await shareOf(ann)).members.online === 1);

  // Ben asks nothing. Ann saves, and it is there.
  const { body: { revision, workspace } } = await call(ann, 'GET', 'workspace');
  workspace.tabs[0].tree.title = 'Trip to Rome';
  const asked = Date.now();
  await call(ann, 'PUT', 'workspace', { revision, workspace });
  const before = member.said[0].goals;
  await until('the change arrives', () => member.said.at(-1).goals > before);
  t.diagnostic(`arrived after ${Date.now() - asked} ms`);
  assert.equal((await call(ben, 'GET', 'workspace')).body.workspace.tabs.at(-1).tree.title, 'Trip to Rome');

  // The page closes: offline. Then the host stops, and an open page hears that too.
  member.socket.close();
  await until('the member is offline', async () => (await shareOf(ann)).members.online === 0);
  const back = await openPage(t, url, ben);
  await until('the relay follows again', async () => (await shareOf(ben))?.live === true);
  sharing = back.said.at(-1).sharing;
  await call(ann, 'POST', 'shares', { action: 'stop', tabId: 'tab_a' });
  await until('the member hears that sharing stopped', () => back.said.at(-1).sharing !== sharing);
  assert.equal((await call(ben, 'GET', 'shares')).body.shares.length, 0);
});

test('what comes for an open page of a guest is within the limits of a guest', { skip: !(RELAY && process.env.GOAAL_TEST_SERVER_PORT) && 'needs scripts/with-relay.ts' }, async t => {
  const { url, call, guest } = await start(t, { GOAAL_RELAY_URL: RELAY, GOAAL_GUEST_MAX_TASKS: '10' });
  servers[url] = body => { void fetch(`${url}/api/shares/changed`, { method: 'POST', body: new Uint8Array(body) }); };
  t.after(() => { delete servers[url]; });
  const [host, member] = [await guest(), await guest()];
  const tasks = (name: string, count: number) => Array.from({ length: count }, (_, index) => ({ id: `${name}_${index}`, title: `${name} ${index}`, children: [] }));
  const save = (token: string, revision: number, id: string, count: number) => call(token, 'PUT', 'workspace', { revision, workspace: { tabs: [{ id: `tab_${id}`, tree: { ...goal(id).tree, children: tasks(id, count) } }] } });
  await save(host, 0, 'shared', 3);
  await save(member, 0, 'own', 6);
  const { body: { code } } = await call(host, 'POST', 'shares', { action: 'create', tabId: 'tab_shared' });
  await call(member, 'POST', 'shares', { action: 'join', code, profile: { kind: 'person', name: 'Ben' } });
  await openPage(t, url, member);
  const shareOf = async () => (await call(member, 'GET', 'shares')).body.shares[0];
  const until = async (isTrue: () => Promise<boolean>) => { for (const end = Date.now() + 8000; Date.now() < end; await delay(50)) if (await isTrue()) return; assert.fail('Not in time.'); };
  await until(async () => (await shareOf()).live === true);

  const { body: { revision, workspace } } = await call(host, 'GET', 'workspace');
  workspace.tabs[0].tree.children.push(...tasks('more', 5));
  await call(host, 'PUT', 'workspace', { revision, workspace });
  await until(async () => /10 tasks/.test((await shareOf()).error ?? ''));
  // So there is still room for a task of their own.
  const { body: mine } = await call(member, 'GET', 'workspace');
  mine.workspace.tabs[0].tree.children.push(...tasks('one', 1));
  assert.equal((await call(member, 'PUT', 'workspace', mine)).status, 200);
});
