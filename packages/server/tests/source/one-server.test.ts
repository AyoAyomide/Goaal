// The server on Node.js, without and with sign-in: the shared tests, and what only Node.js has.
import { describe, test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { exportJWK, generateKeyPair } from 'jose';
import { readSettings } from '../../src/config.ts';
import { openDatabase } from '../../src/models/sqlite/database.ts';
import { createAppHandler } from '../../src/node/app-server.ts';
import type { AppHandlerOptions } from '../../src/node/app-server.ts';
import { createUsers, REQUESTS_A_MINUTE, openDatabases } from '../../src/node/databases.ts';
import { openOwnGoals } from '../../src/node/own-goals.ts';
import { runTool } from '../../src/tools/run-tool.ts';
import { networkOf } from '../../src/access/address.ts';
import { chatTests } from '../chat-suite.ts';
import { goalTests, identityOf, image, request, SIGN_IN_SETTINGS, signedIn, signInTests, SITE, tokenFor } from '../goal-suite.ts';
import type { Person, SignInServer } from '../goal-suite.ts';
import { guestTests } from '../guest-suite.ts';
import { storageTests } from '../storage-suite.ts';
import { historyTests } from '../history-suite.ts';
import type { HistoryServer } from '../history-suite.ts';

const pairs = await Promise.all([1, 2].map(() => generateKeyPair('ES256', { extractable: true })));
const jwk = async (key: CryptoKey) => ({ ...await exportJWK(key), alg: 'ES256', kid: 'test' });
const keys = { trusted: JSON.stringify(await jwk(pairs[0]!.privateKey)), other: JSON.stringify(await jwk(pairs[1]!.privateKey)) };
const SIGN_IN = { ...SIGN_IN_SETTINGS, GOAAL_AUTH_KEYS: JSON.stringify({ keys: [await jwk(pairs[0]!.publicKey)] }) };

async function folder(t: TestContext): Promise<string> {
  const path = await mkdtemp(join(tmpdir(), 'goaal-one-server-'));
  t.after(() => rm(path, { recursive: true, force: true, maxRetries: 5 }));
  return path;
}

async function listen(t: TestContext, options: AppHandlerOptions): Promise<string> {
  const server = createServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;
  server.on('request', createAppHandler({ ...options, port }));
  t.after(() => { server.closeAllConnections(); server.close(); });
  return `http://127.0.0.1:${port}`;
}

function sqlOn(path: string, text: string): any[] {
  const database = openDatabase(path);
  try { return database.all(text); } finally { database.close(); }
}

async function withoutSignIn(t: TestContext): Promise<Person> {
  const directory = await folder(t);
  const goals = await openOwnGoals(directory);
  t.after(() => goals.close());
  const url = await listen(t, { goals });
  return {
    api: (method, path, body, headers) => request(fetch, url, null, method, path, body, headers),
    tool: (name, args = {}) => runTool(goals, name, args),
    sql: async text => sqlOn(join(directory, 'shard_0.db'), text),
  };
}

async function withSignIn(t: TestContext, shards = 2): Promise<HistoryServer & { directory: string; url: string }> {
  const directory = await folder(t);
  const settings = readSettings({ ...SIGN_IN, GOAAL_SHARDS: String(shards) });
  const users = createUsers(directory, settings);
  t.after(() => users.close());
  const url = await listen(t, { settings, users });
  return {
    keys, directory, url,
    call: (...parts) => request(fetch, url, ...parts),
    tool: (user, name, args) => users.callTool(identityOf(user), name, args),
    toolWith: (who, name, args) => users.callTool(who, name, args),
    database: async (name, text) => sqlOn(join(directory, `${name}.db`), text),
    fileNames: async workspaceId => readdir(join(directory, 'files', workspaceId)).catch(() => []),
    removeGuests: async () => { await users.removeGuests(); },
    async storeHistory(shardId) {
      const databases = openDatabases(directory, settings);
      try { while (await databases.shard(shardId).storeHistory()) { /* There is more. */ } }
      finally { databases.close(); }
    },
    async sql(user, text) {
      const [{ id, shard }] = sqlOn(join(directory, 'control.db'), `SELECT workspaces.id, shard_id AS shard FROM workspaces
        JOIN members ON workspace_id = workspaces.id JOIN sign_ins ON sign_ins.user_id = members.user_id WHERE provider_subject = '${user}'`);
      return sqlOn(join(directory, `${shard}.db`), text.replaceAll(':workspace', id));
    },
  };
}

const tests = { ...goalTests, ...chatTests };
describe('goals and chats, without sign-in', () => { for (const [name, run] of Object.entries(tests)) test(name, t => run(() => withoutSignIn(t))); });
for (const shards of [1, 2]) describe(`goals and chats, with sign-in and ${shards} shard(s)`, () => { for (const [name, run] of Object.entries(tests)) test(name, async t => { const server = await withSignIn(t, shards); await run(() => signedIn(server)); }); });
// One at a time: one of these reads the log.
describe('sign-in', { concurrency: false }, () => { for (const [name, run] of Object.entries(signInTests)) test(name, async t => run(await withSignIn(t))); });

for (const shards of [1, 2]) describe(`guests, with ${shards} shard(s)`, () => { for (const [name, run] of Object.entries({ ...guestTests, ...storageTests, ...historyTests })) test(name, async t => run(await withSignIn(t, shards))); });

test('users are rows in a few private files, and odd names stay apart', async t => {
  const server = await withSignIn(t);
  const users = ['../../escape', 'Sam', 'sam', 'a/b\\c:d', 'ünï'];
  for (const user of users) assert.equal((await server.call(await tokenFor(server, user), 'PUT', 'workspace', { revision: 0, workspace: { tabs: [{ id: 'tab_a', tree: { id: 'node_a', title: user } }] } })).status, 200, user);
  for (const user of users) assert.equal((await server.call(await tokenFor(server, user), 'GET', 'workspace')).body.workspace.tabs[0].tree.title, user);
  const files = await readdir(server.directory);
  assert.deepEqual(files.filter(name => name.endsWith('.db')).sort(), ['control.db', 'shard_0.db', 'shard_1.db']);
  if (process.platform !== 'win32') for (const name of files) assert.equal((await stat(join(server.directory, name))).mode & 0o777, name === 'files' ? 0o700 : 0o600, name);
  // Asking without a good token makes nothing.
  await server.call(await tokenFor(server, 'stranger', { key: keys.other }), 'GET', 'workspace');
  assert.equal(sqlOn(join(server.directory, 'control.db'), 'SELECT * FROM users').length, users.length);
});

test('files are private files, in a folder for each workspace', async t => {
  const server = await withSignIn(t);
  const { body: { sha256 } } = await (await signedIn(server)).api('POST', 'attachments', image());
  const [workspaceId] = await readdir(join(server.directory, 'files'));
  const path = join(server.directory, 'files', workspaceId!);
  assert.deepEqual(await readdir(path), [sha256]);
  if (process.platform !== 'win32') assert.deepEqual(await Promise.all([path, join(path, sha256)].map(async name => (await stat(name)).mode & 0o777)), [0o700, 0o600]);
});

test('does not start when files have no folder', async t => {
  const directory = await folder(t);
  await writeFile(join(directory, 'taken'), '');
  for (const [files, message] of [['r2', /Cloudflare only/], ['taken', /EEXIST/]] as const) assert.throws(() => createUsers(directory, readSettings({ ...SIGN_IN, GOAAL_FILES: files })), message);
});

test('many users at once keep their own goals', async t => {
  const server = await withSignIn(t);
  const people = await Promise.all(Array.from({ length: 130 }, () => signedIn(server)));
  await Promise.all(people.map(person => person.tool('create_goal', { title: person.user })));
  for (const person of people) assert.deepEqual((await person.tool('list_goals')).goals.map((goal: { title: string }) => goal.title), [person.user]);
});

test('nobody becomes a guest when guests are off, and those there were go away', async t => {
  const directory = await folder(t);
  const start = async (days: string) => {
    const settings = readSettings({ ...SIGN_IN, GOAAL_GUEST_DAYS: days });
    const users = createUsers(directory, settings);
    return { users, url: await listen(t, { settings, users }) };
  };
  const on = await start('7');
  const { body: { token } } = await request(fetch, on.url, null, 'POST', 'guest');
  on.users.close();
  const off = await start('0');
  t.after(() => off.users.close());
  assert.equal((await request(fetch, off.url, null, 'GET', 'info')).body.guests, false);
  assert.equal((await request(fetch, off.url, null, 'POST', 'guest')).status, 401);
  // Until the end that they were told, and it does not move.
  const before = sqlOn(join(directory, 'control.db'), 'UPDATE users SET expires_at = expires_at - 172800000 RETURNING expires_at');
  assert.equal((await request(fetch, off.url, token, 'GET', 'workspace')).status, 200);
  assert.deepEqual(sqlOn(join(directory, 'control.db'), 'SELECT expires_at FROM users'), before);
});

test('one home counts as one address', () => {
  for (const [address, network] of [
    ['203.0.113.7', '203.0.113.7'], ['::ffff:203.0.113.7', '203.0.113.7'],
    ['2001:db8:1:1202:3:4:5:6', '2001:db8:1:1200'], ['2001:0DB8:0001:12ff::9', '2001:db8:1:1200'], ['2001:db8:1:1300::9', '2001:db8:1:1300'], ['2001:db8::1', '2001:db8:0:0'], ['::1', '0:0:0:0'], ['unknown', 'unknown'],
  ] as const) assert.equal(networkOf(address), network, address);
});

test('a user who asks too often waits, and others do not', async t => {
  const server = await withSignIn(t);
  const [ann, ben] = [await signedIn(server), await signedIn(server)];
  // Twice the limit: a new minute can start in between.
  const answers = [];
  for (let index = 0; index < REQUESTS_A_MINUTE * 2 + 1; index += 50) answers.push(...await Promise.all(Array.from({ length: 50 }, () => ann.api('GET', 'workspace'))));
  assert.ok(answers.some(answer => answer.status === 429));
  assert.equal(answers[0]!.status, 200);
  assert.equal((await ben.api('GET', 'workspace')).status, 200);
});

test('settings that are unsafe or can not be right are refused, without showing their values', () => {
  const refused = (values: object, message: RegExp) => assert.throws(() => readSettings(values), message);
  assert.equal(readSettings({}).host, '127.0.0.1');
  assert.equal(readSettings({}).signIn, undefined);
  assert.equal(readSettings({ GOAAL_HOST: ' ', GOAAL_AUTH: '' }).signIn, undefined);
  assert.equal(readSettings({ ...SIGN_IN, GOAAL_HOST: '0.0.0.0' }).host, '0.0.0.0');
  refused({ GOAAL_HOST: '0.0.0.0' }, /needs sign-in/);
  refused({ GOAAL_HOST: '0.0.0.0', GOAAL_AUTH: 'none' }, /needs sign-in/);
  refused({ GOAAL_HOST: '192.168.1.5' }, /GOAAL_HOST must be/);
  refused({ GOAAL_AUTH: 'opnid' }, /none or openid/);
  refused({ ...SIGN_IN, GOAAL_AUTH: undefined }, /GOAAL_AUTH_ISSUER is set, but sign-in is off/);
  for (const name of ['GOAAL_AUTH_ISSUER', 'GOAAL_AUTH_AUDIENCE', 'GOAAL_AUTH_KEYS']) refused({ ...SIGN_IN, [name]: '' }, /Sign-in is not set up/);
  refused({ ...SIGN_IN, GOAAL_AUTH_KEYS: '{"secret' }, /^Error: GOAAL_AUTH_KEYS must be JSON with a list of keys\.$/);
  refused({ ...SIGN_IN, GOAAL_AUTH_KEYS_URL: 'http://sign-in.test/keys' }, /https/);
  for (const origin of ['goaal.app', '*', 'https://goaal.app/', 'http://goaal.app']) refused({ ...SIGN_IN, GOAAL_ALLOWED_ORIGINS: origin }, /GOAAL_ALLOWED_ORIGINS/);
  for (const value of ['0', '-1', 'many']) refused({ GOAAL_MAX_GOALS: value }, /GOAAL_MAX_GOALS must be a number above 0/);
  for (const value of ['0', '1.5', '1001']) refused({ GOAAL_SHARDS: value }, /GOAAL_SHARDS must be/);
  for (const name of ['GOAAL_MAX_VERSIONS', 'GOAAL_MAX_DELETED_GOALS', 'GOAAL_DELETED_DAYS']) {
    for (const value of ['0', '1.5', 'all']) refused({ [name]: value }, new RegExp(`${name} must be a`));
  }
  for (const value of ['-1', '1.5', 'week']) refused({ ...SIGN_IN, GOAAL_GUEST_DAYS: value }, /GOAAL_GUEST_DAYS must be a whole number/);
  refused({ GOAAL_ADDRESS_HEADER: 'X Forwarded' }, /GOAAL_ADDRESS_HEADER must be/);
  refused({ GOAAL_APP_PORT: '99999' }, /Port must be/);
  // Guests never get more than someone who signed in, and there are none without sign-in.
  assert.equal(readSettings({ ...SIGN_IN, GOAAL_MAX_GOALS: '2', GOAAL_GUEST_MAX_GOALS: '9' }).guests.limits.goals, 2);
  assert.equal(readSettings({ ...SIGN_IN, GOAAL_MAX_DATA_MB: '0.25' }).guests.limits.dataBytes, 256 * 1024);
  assert.deepEqual([readSettings({}).limits.dataBytes, readSettings({}).limits.goalBytes], [Infinity, Infinity]);
  for (const value of ['0', '1.5', '1441']) refused({ GOAAL_HISTORY_DELAY_MINUTES: value }, /GOAAL_HISTORY_DELAY_MINUTES/);
  refused({ GOAAL_MAX_WORKSPACES: '0' }, /GOAAL_MAX_WORKSPACES must be a/);
  // One address can have about 400 guests at once, and a Cloudflare shard holds 10 GB.
  assert.equal(readSettings({ ...SIGN_IN, GOAAL_GUEST_MAX_DATA_MB: '' }).guests.limits.dataBytes, 2 * 1024 * 1024);
  assert.deepEqual([readSettings(SIGN_IN).guests.days, readSettings({}).guests.days], [7, 0]);
});

test('the same program runs with or without sign-in, as .env in the data folder says', async t => {
  const directory = await folder(t);
  const home = join(directory, 'home');
  const data = join(directory, 'data');
  await Promise.all([home, data].map(path => mkdir(path)));
  // Another program on this computer, at the port that the server wants.
  const other = createServer((_, res) => res.end('another program')).listen(0, '127.0.0.1');
  await once(other, 'listening');
  t.after(() => { other.closeAllConnections(); other.close(); });
  const { port } = other.address() as AddressInfo;
  const env = { GOAAL_APP_PORT: String(port), PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, HOME: home, USERPROFILE: home, GOAAL_BACKGROUND_SYNC: '0' };
  const run = async (...args: string[]) => {
    const script = fileURLToPath(new URL('../../src/node/start.ts', import.meta.url));
    return (await promisify(execFile)(process.execPath, [script, ...args, '--data-dir', data], { env, cwd: home })).stdout;
  };
  const start = async (...args: string[]): Promise<{ url: string }> => JSON.parse(await run('start', '--json', ...args));
  const settings = (values: object) => writeFile(join(data, '.env'), Object.entries(values).map(([name, value]) => `${name}='${value}'\n`).join(''));

  // Not in t.after: the folder is gone by then.
  try {
    // One from another project, in the folder where the command runs, says nothing.
    await writeFile(join(home, '.env'), 'GOAAL_AUTH=openid\nGOAAL_HOST=0.0.0.0\n');
    const first = await start('--any-port');
    assert.equal((await request(fetch, first.url, null, 'GET', 'workspace')).status, 200);
    await run('stop');

    await settings({ GOAAL_HOST: '0.0.0.0' });
    await assert.rejects(start('--any-port'), /needs sign-in/);
    assert.ok(!existsSync(join(data, 'preview.json')));

    await settings({ ...SIGN_IN, GOAAL_HOST: '0.0.0.0' });
    await assert.rejects(start(), /already in use/);
    const { url } = await start('--any-port');
    assert.notEqual(new URL(url).port, String(port));
    const server: SignInServer = { keys, call: (...parts) => request(fetch, url, ...parts), tool: async () => ({}), sql: async () => [] };
    assert.equal((await server.call(null, 'GET', 'workspace')).status, 401);
    assert.deepEqual((await server.call(await tokenFor(server, 'sam'), 'GET', 'workspace', undefined, { Origin: SITE })).body, { revision: 0, workspace: null });
    // The web app is there too, and the private addresses of the goaal command stay closed.
    assert.match(await (await fetch(url)).text(), /id="app"/);
    for (const path of ['goaal/call', 'goaal/mcp', 'goaal/stop']) assert.equal((await fetch(`${url}/api/${path}`, { method: 'POST' })).status, 403);
  } finally { await run('stop'); }
});
