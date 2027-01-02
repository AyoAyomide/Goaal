// The server with sign-in: goals, chats, guests and settings.
import { test, type TestContext } from 'node:test';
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
import { createUsers, openDatabases } from '../../src/node/databases.ts';
import { chatTests } from '../chat-suite.ts';
import { goalTests, identityOf, request, SIGN_IN_SETTINGS, signedIn, signInTests, SITE, tokenFor } from '../goal-suite.ts';
import type { SignInServer } from '../goal-suite.ts';
import { guestTests } from '../guest-suite.ts';
import { goaal } from '../program.ts';
import { storageTests } from '../storage-suite.ts';
import { workspaceTests } from '../workspace-suite.ts';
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
  const handler = createAppHandler({ ...options, port });
  server.on('request', handler);
  handler.serveSockets(server);
  t.after(() => { server.closeAllConnections(); server.close(); });
  return `http://127.0.0.1:${port}`;
}

function sqlOn(path: string, text: string): any[] {
  const database = openDatabase(path);
  try { return database.all(text); } finally { database.close(); }
}

async function withSignIn(t: TestContext): Promise<HistoryServer & { directory: string; url: string }> {
  const directory = await folder(t);
  // Asks the relay each time, so that a test does not have to wait.
  const settings = readSettings({ ...SIGN_IN, GOAAL_RELAY_URL: process.env.GOAAL_TEST_RELAY_URL, GOAAL_SHARE_SYNC_SECONDS: '0.001' });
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

for (const [name, run] of Object.entries({ ...goalTests, ...chatTests })) test(name, async t => { const server = await withSignIn(t); await run(() => signedIn(server)); });
for (const [name, run] of Object.entries({ ...signInTests, ...guestTests, ...storageTests, ...historyTests, ...workspaceTests })) test(name, async t => run(await withSignIn(t)));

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
  for (const address of ['auth.goaal.app', 'http://auth.goaal.app', 'https://auth.goaal.app/v1', 'https://auth.goaal.app/']) refused({ ...SIGN_IN, GOAAL_AUTH_URL: address }, /GOAAL_AUTH_URL must be an address/);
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
  assert.equal(readSettings({ ...SIGN_IN, GOAAL_MAX_FILES_MB: undefined, GOAAL_GUEST_MAX_FILES_MB: undefined }).guests.limits.fileBytes, 10 * 1024 * 1024);
  assert.equal(readSettings({ ...SIGN_IN, GOAAL_GUESTS_PER_ADDRESS: undefined }).guests.perAddress, 10);
  assert.deepEqual([readSettings({}).limits.dataBytes, readSettings({}).limits.goalBytes], [Infinity, Infinity]);
  for (const value of ['0', '1.5', '1441']) refused({ GOAAL_HISTORY_DELAY_MINUTES: value }, /GOAAL_HISTORY_DELAY_MINUTES/);
  refused({ GOAAL_MAX_WORKSPACES: '0' }, /GOAAL_MAX_WORKSPACES must be a/);
  // One address can have about 400 guests at once, and a Cloudflare shard holds 10 GB.
  assert.equal(readSettings({ ...SIGN_IN, GOAAL_GUEST_MAX_DATA_MB: '' }).guests.limits.dataBytes, 2 * 1024 * 1024);
  assert.deepEqual([readSettings(SIGN_IN).guests.days, readSettings({}).guests.days], [7, 0]);
});

test('the server says where people sign in, when it knows', async t => {
  const said = async (values: object) => {
    const settings = readSettings({ ...SIGN_IN, ...values });
    const users = createUsers(await folder(t), settings);
    t.after(() => users.close());
    return (await request(fetch, await listen(t, { settings, users }), null, 'GET', 'info')).body.signInUrl;
  };
  assert.deepEqual([await said({}), await said({ GOAAL_AUTH_URL: 'https://auth.test' })], [null, 'https://auth.test']);
});

test('people keep their goals when the sign-in service gets another address', async t => {
  const directory = await folder(t);
  const titleWith = async (values: object, issuer: string, goals?: object) => {
    const settings = readSettings({ ...SIGN_IN, ...values, GOAAL_AUTH_ISSUER: issuer });
    const users = createUsers(directory, settings);
    try {
      const url = await listen(t, { settings, users });
      const token = await tokenFor({ keys } as never, 'usr_sam', { issuer });
      if (goals) assert.equal((await request(fetch, url, token, 'PUT', 'workspace', { revision: 0, workspace: goals })).status, 200);
      return (await request(fetch, url, token, 'GET', 'workspace')).body.workspace?.tabs[0].tree.title ?? null;
    } finally { users.close(); }
  };
  const goals = { tabs: [{ id: 'tab_a', tree: { id: 'node_a', title: 'Trip', children: [] } }] };
  assert.equal(await titleWith({}, 'https://old.test', goals), 'Trip');
  assert.equal(await titleWith({}, 'https://new.test'), null);
  assert.equal(await titleWith({ GOAAL_AUTH_NAME: 'https://old.test' }, 'https://newer.test'), 'Trip');
});

test('the goaal command works with the goals of a guest online, and goes back to the ones on the computer', async t => {
  const { url } = await withSignIn(t);
  const { token } = (await request(fetch, url, null, 'POST', 'guest')).body;
  const { token: key } = (await request(fetch, url, token, 'POST', 'agents')).body;
  const { cli, run, tool, home } = goaal(t);
  const login = (stdin: string, server = url) => run(['auth', 'login', '--server', server], { stdin });

  await cli('goal', 'create', 'At home');
  assert.match((await login('goaal_wrong')).err, /doesn't work anymore/);
  assert.match((await login(key, 'http://example.com')).err, /with https/);
  assert.match((await run(['use', 'cloud'])).err, /Connect first/);
  const { code, out, err } = await login(`${key}\n`);
  assert.deepEqual([code, err], [0, '']);
  assert.ok(!out.includes(key));
  if (process.platform !== 'win32') assert.equal((await stat(join(home, '.goaal/online.json'))).mode & 0o777, 0o600);

  // The same commands, on the server online. `goaal mcp` follows.
  assert.doesNotMatch(JSON.stringify(await cli('list')), /At home/);
  await cli('goal', 'create', 'Trip');
  await cli('task', 'add', 'Pack', '--parent', (await cli('list')).goals[0].shortId);
  assert.match(JSON.stringify((await request(fetch, url, token, 'GET', 'workspace')).body), /"Pack"/);
  assert.match(JSON.stringify(await tool('list_goals')), /Trip/);
  assert.equal((await cli('auth', 'status')).signedIn, true);
  assert.match((await run(['config', 'get'])).err, /only for Goaal on this computer/);
  assert.match((await run(['events'])).err, /goaal use local/);

  await cli('use', 'local');
  assert.match(JSON.stringify(await cli('list')), /At home/);
  await cli('use', 'cloud');
  await request(fetch, url, token, 'DELETE', 'agents');
  assert.match((await run(['list'])).err, /doesn't work anymore/);
  await cli('auth', 'logout');
  assert.match(JSON.stringify(await cli('list')), /At home/);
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
