// Runs the tests on Goaal from the outside: its MCP tools, its commands, its local API and the files
// it saves. The tests know nothing about the code inside.
//
//   npm run build:rust && npm run test:server
//
// The commands run in the Rust program. The tools and the API are those of the server in this folder,
// on the same goals. To test all of them in one program, name it:
//
//   GOAAL_TEST_PROGRAM=target/release/goaal npm run test:server
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { createServer as createHttpServer } from 'node:http';
import { connect, createServer } from 'node:net';
import type { Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import type { GoalNode, Workspace } from '../src/shared/types.ts';
import { deriveRoomAuth, parseCode } from '../src/local/share-crypto.ts';
import type { EncryptedPayload } from '../src/local/share-crypto.ts';

type Args = Record<string, unknown>;
type Value = string | number | bigint | null | Uint8Array;
type Row = Record<string, Value>;
export interface CliResult { code: number; out: string; err: string }
interface Reply { result?: { isError?: boolean; content: { type: string; text: string }[]; structuredContent?: any }; error?: { message: string } }

export interface Profile { name: string; kind?: string; providerHandle?: string }
export interface Member { memberId: string; name: string | null; kind?: string; providerHandle?: string; online?: boolean }
export interface Share { tabId: string; title: string; role: string; code: string; relay: string; memberId?: string; chats: boolean; chatsTrimmed?: boolean; profile?: Profile; lastSyncAt: string | null; error: string | null; members?: { joined: number; online: number } }
export interface ShareStatus { relay: string | null; shares: Share[]; notices: { tabId: string; reason: string }[]; defaultName?: string }

const ROOT = fileURLToPath(new URL('../../..', import.meta.url));
const ONE_PROGRAM = process.env.GOAAL_TEST_PROGRAM;
export const PROGRAM = resolve(ROOT, ONE_PROGRAM ?? `target/release/goaal${process.platform === 'win32' ? '.exe' : ''}`);
if (!existsSync(PROGRAM)) throw new Error(`${PROGRAM} is missing. Build it with: npm run build:rust`);
const server = (file: string): string => join(ROOT, 'packages/server/src/local', file);
const MCP: [string, string[]] = ONE_PROGRAM ? [PROGRAM, ['mcp']] : [process.execPath, [server('mcp.ts')]];
const START: [string, string[]] = ONE_PROGRAM ? [PROGRAM, ['start', '--no-open']] : [process.execPath, [server('start.ts')]];

export async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
  const { port } = server.address() as { port: number };
  await new Promise(done => server.close(done));
  return port;
}

// A folder that is removed after the test, with everything that still runs in it stopped first.
export function folder(t: TestContext, name = 'test'): string {
  const path = realpathSync(mkdtempSync(join(tmpdir(), `goaal-${name}-`)));
  t.after(() => rm(path, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  return path;
}

// One computer with its own home and goals. `app` is the address of its background app when that
// runs already; it is left running. The real home folder and the real relay are never used.
export function goaal(t: TestContext, { name = 'one', directory, env: more = {}, app }: { name?: string; directory?: string; env?: Record<string, string>; app?: string } = {}) {
  // Hooks run in the order they were added: stop everything before its folder goes.
  t.after(() => stop());
  const home = folder(t, name);
  const data = directory ?? join(home, 'data');
  mkdirSync(data, { recursive: true });
  const env: Record<string, string> = {
    ...process.env as Record<string, string>, HOME: home, USERPROFILE: home,
    GOAAL_DATA_DIR: data, GOAAL_CACHE_DIR: join(home, 'cache'), GOAAL_APP_SERVER: '0', GOAAL_RELAY_URL: 'http://127.0.0.1:9', ...more,
  };
  let client: Promise<Mcp> | undefined;
  let address: Promise<string> | undefined = app ? Promise.resolve(app) : undefined;

  // A command that keeps running. The test ends it.
  const start = (args: string[]) => spawn(PROGRAM, args, { env, cwd: home });
  const run = (args: string[], options?: { stdin?: string; env?: Record<string, string> }): Promise<CliResult> => runFile(PROGRAM, args, options);
  async function runFile(file: string, args: string[], { stdin = '', env: extra = {} }: { stdin?: string; env?: Record<string, string> } = {}): Promise<CliResult> {
    if (!('GOAAL_APP_PORT' in env)) env.GOAAL_APP_PORT = String(await freePort());
    return new Promise((done, failed) => {
      const child = spawn(file, args, { env: { ...env, ...extra }, cwd: home });
      let out = '';
      let err = '';
      child.stdout.setEncoding('utf8').on('data', text => { out += text; });
      child.stderr.setEncoding('utf8').on('data', text => { err += text; });
      child.on('error', failed);
      // The background app keeps stderr open, so do not wait for it to close.
      const end = (code: number | null) => done({ code: code ?? -1, out, err });
      child.on('close', end);
      child.on('exit', code => setTimeout(end, 500, code));
      child.stdin.on('error', () => {});
      child.stdin.end(stdin);
    });
  }
  // The answer of a command that must work. JSON is read.
  async function cli<T = any>(...args: string[]): Promise<T> {
    const { code, out, err } = await run(args);
    if (code !== 0) throw new Error(err.trim().replace(/^Error: /, '') || `goaal ${args.join(' ')} ended with ${code}`);
    try { return JSON.parse(out) as T; } catch { return out as T; }
  }
  // One `goaal mcp` for the whole test. Two calls at once use the same one.
  const mcp = (): Promise<Mcp> => client ??= Mcp.start(MCP, env, home);
  async function tool<T = any>(toolName: string, args: Args = {}): Promise<T> {
    const { result, error } = await (await mcp()).call(toolName, args);
    const text = result?.content.findLast(part => part.type === 'text')?.text ?? '';
    if (error || result?.isError) throw new Error(error?.message ?? text.replace(/^Error: /, ''));
    return JSON.parse(text) as T;
  }
  async function stop(): Promise<void> {
    await client?.then(started => started.close(), () => {});
    client = undefined;
    if (app) return;
    await address?.catch(() => {});
    address = undefined;
    // Whatever started it: a test, a command that shares, or a test that failed half-way.
    if (existsSync(join(data, 'preview.json'))) await run(['stop']);
  }
  // Starts the background app when it is first needed.
  const url = (): Promise<string> => address ??= (async () => {
    const { code, err } = await runFile(...START);
    if (code !== 0) throw new Error(err.trim());
    return `http://127.0.0.1:${env.GOAAL_APP_PORT}`;
  })();
  async function api<T = any>(method: string, path: string, body?: unknown): Promise<{ status: number; body: T }> {
    const response = await fetch(`${await url()}/api/${path}`, { method, ...(body === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }) });
    return { status: response.status, body: await response.json() as T };
  }

  // Sharing starts the background app, which syncs by itself. Stop it, so a test says when to sync.
  async function quietly<T>(...args: string[]): Promise<T> {
    const result = await cli<T>(...args);
    if (!address) await run(['stop']);
    return result;
  }
  const profileArgs = (profile?: Profile): string[] => profile ? ['--name', profile.name, ...(profile.providerHandle ? ['--provider', profile.providerHandle] : [])] : [];
  const shares = {
    file: join(data, 'shares.json'),
    share: (tabId: string, relayUrl?: string, { chats = true } = {}) => quietly<Share>('share', 'create', tabId, ...(relayUrl ? ['--relay', relayUrl] : []), ...(chats ? [] : ['--no-chats'])),
    join: (code: string, profile?: Profile) => quietly<Share>('share', 'join', code, ...profileArgs(profile)),
    status: () => cli<ShareStatus>('share', 'status'),
    sync: () => cli<{ synced: number }>('share', 'sync'),
    members: (tabId: string) => cli<{ joined: number; members: Member[] | null }>('share', 'members', tabId),
    remove: (tabId: string, memberId: string) => cli('share', 'remove', memberId, tabId),
    stop: (tabId: string) => cli('share', 'stop', tabId),
    leave: (tabId: string) => cli('share', 'leave', tabId),
    setChats: (tabId: string, on: boolean) => cli('share', 'chats', on ? 'on' : 'off', tabId),
    setRelay: (relayUrl: string) => cli<{ relay: string | null; default: string | null }>('share', 'relay', ...(relayUrl ? [relayUrl] : ['--reset'])),
    updateProfile: (tabId: string, profile: Profile) => cli('share', 'profile', tabId, ...profileArgs(profile)),
  };

  const query = (text: string, ...values: Value[]): Row[] => sql(data, text, ...values);
  return {
    home, directory: data, env, run, spawn: start, cli, mcp, tool, api, url, stop, shares, sql: query,
    // All goals, as `goaal export` gives them.
    async read(): Promise<{ revision: number; workspace: Workspace }> {
      const { workspace } = await tool<{ workspace: Workspace }>('export_workspace');
      const saved = existsSync(join(data, 'goaal.db')) ? query('SELECT revision FROM workspace') : [];
      return { revision: Number(saved[0]?.revision ?? 0), workspace };
    },
    // All goals as the web app gets them: images by their SHA-256.
    saved: async () => (await api<{ revision: number; workspace: Workspace }>('GET', 'workspace')).body,
    // Saves changed goals as the web app does.
    async update<T>(change: (workspace: Workspace) => T): Promise<T> {
      const { body: saved } = await api<{ revision: number; workspace: Workspace | null }>('GET', 'workspace');
      const workspace = saved.workspace ?? { tabs: [] };
      const result = change(workspace);
      const { status, body } = await api('PUT', 'workspace', { revision: saved.revision, workspace });
      assert.equal(status, 200, JSON.stringify(body));
      return result;
    },
    // Lets time pass, by making everything that is saved that much older.
    wait(seconds: number): void { age(data, seconds * 1000); },
  };
}
export type Goaal = ReturnType<typeof goaal>;

// Goaal's relay (packages/relay) on this computer. scripts/with-relay.ts starts it for all tests.
export async function relay(_t: TestContext): Promise<{ url: string }> {
  const url = process.env.GOAAL_TEST_RELAY_URL;
  if (!url) throw new Error('This test shares goals through a relay. Start it with: node scripts/with-relay.ts node --test <file>');
  return { url };
}

// The goal as the relay has it: encrypted. `computer` is one that shares it.
export async function onRelay(computer: Goaal, code: string): Promise<{ text: string; payload: EncryptedPayload }> {
  const { shareId, key, relay: address } = parseCode(code);
  const { memberId } = JSON.parse(readFileSync(computer.shares.file, 'utf8')).shares.find((share: { shareId: string }) => share.shareId === shareId);
  const response = await fetch(`${address}/v2/share/read`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Goaal ${await deriveRoomAuth(key, shareId)}` }, body: JSON.stringify({ shareId, memberId, knownVersion: 0 }),
  });
  const text = await response.text();
  return { text, payload: JSON.parse(text).data.payload };
}

// Passes everything on to a relay, and counts how often a goal was sent to it.
export async function counting(t: TestContext, to: string): Promise<{ url: string; updates(): number }> {
  let updates = 0;
  const server = createHttpServer(async (req, res) => {
    if (req.url!.endsWith('/update')) updates++;
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const { host: _host, connection: _connection, 'content-length': _length, 'transfer-encoding': _encoding, ...headers } = req.headers;
    const response = await fetch(to + req.url, { method: req.method, headers: headers as Record<string, string>, ...(chunks.length ? { body: Buffer.concat(chunks) } : {}) });
    res.writeHead(response.status, { 'content-type': response.headers.get('content-type') ?? 'application/json' }).end(Buffer.from(await response.arrayBuffer()));
  });
  // A socket goes to the relay as it is.
  const sockets = new Set<Socket>();
  server.on('upgrade', (req, socket: Socket, head: Buffer) => {
    const { hostname, port } = new URL(to);
    const relay = connect(Number(port), hostname, () => {
      const lines = req.rawHeaders.flatMap((name, index, all) => index % 2 ? [] : [`${name}: ${all[index + 1]}`]);
      relay.write(`${req.method} ${req.url} HTTP/1.1\r\n${lines.join('\r\n')}\r\n\r\n`);
      relay.write(head);
      relay.pipe(socket).pipe(relay);
    });
    for (const one of [socket, relay]) {
      sockets.add(one);
      one.on('error', () => {}).on('close', () => { socket.destroy(); relay.destroy(); });
    }
  });
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
  t.after(() => { for (const socket of sockets) socket.destroy(); server.closeAllConnections(); server.close(); });
  return { url: `http://127.0.0.1:${(server.address() as { port: number }).port}`, updates: () => updates };
}

// Opening a database that is not there would make an empty one.
function open(directory: string): DatabaseSync {
  const path = join(directory, 'goaal.db');
  assert.ok(existsSync(path), `there is a database in ${directory}`);
  return new DatabaseSync(path);
}

// Looks into the saved database, or changes it.
export function sql(directory: string, text: string, ...values: Value[]): Row[] {
  const database = open(directory);
  try {
    database.exec('PRAGMA busy_timeout = 10000; PRAGMA foreign_keys = ON');
    return database.prepare(text).all(...values).map(row => ({ ...row }) as Row);
  } finally { database.close(); }
}

const TIME = /\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z/g;
function age(directory: string, ms: number): void {
  const database = open(directory);
  try {
    database.exec('PRAGMA busy_timeout = 10000; BEGIN IMMEDIATE');
    const tables = database.prepare("SELECT name FROM sqlite_schema WHERE type = 'table'").all() as { name: string }[];
    for (const { name } of tables) {
      const columns = (database.prepare(`PRAGMA table_info(${name})`).all() as { name: string; type: string }[]).filter(column => /TEXT/i.test(column.type)).map(column => column.name);
      for (const column of columns) {
        const change = database.prepare(`UPDATE ${name} SET ${column} = ? WHERE rowid = ?`);
        for (const row of database.prepare(`SELECT rowid AS id, ${column} AS text FROM ${name} WHERE ${column} LIKE '%T__:__:__.___Z%'`).all() as { id: number; text: string }[]) {
          change.run(row.text.replace(TIME, time => new Date(Date.parse(time) - ms).toISOString()), row.id);
        }
      }
    }
    database.exec('COMMIT');
  } finally { database.close(); }
}

function ended(child: ChildProcess): Promise<void> {
  return new Promise(done => {
    if (child.exitCode !== null || child.signalCode !== null) return done();
    child.once('exit', () => done());
    child.kill();
  });
}

// Speaks MCP over stdin and stdout, as an AI app does.
class Mcp {
  private readonly child: ChildProcess;
  private readonly waiting = new Map<number, { done(reply: Reply): void; failed(error: Error): void }>();
  private next = 1;
  private rest = '';
  instructions = '';

  private constructor(child: ChildProcess) {
    this.child = child;
    child.stdin!.on('error', () => {});
    child.stderr!.resume();
    child.stdout!.setEncoding('utf8').on('data', (text: string) => {
      const lines = (this.rest + text).split('\n');
      this.rest = lines.pop()!;
      for (const line of lines) {
        const message = JSON.parse(line) as Reply & { id: number };
        this.waiting.get(message.id)?.done(message);
        this.waiting.delete(message.id);
      }
    });
    child.once('exit', () => { for (const { failed } of this.waiting.values()) failed(new Error('goaal mcp stopped.')); });
  }

  static async start([file, args]: [string, string[]], env: Record<string, string>, cwd: string): Promise<Mcp> {
    const mcp = new Mcp(spawn(file, args, { env, cwd }));
    const started = await mcp.request<{ result?: { instructions?: string } }>('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'tests', version: '1' } });
    mcp.instructions = started.result!.instructions!;
    mcp.child.stdin!.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n');
    return mcp;
  }
  request<T = Reply>(method: string, params: unknown = {}): Promise<T> {
    const id = this.next++;
    return new Promise((done, failed) => {
      this.waiting.set(id, { done: reply => done(reply as T), failed });
      this.child.stdin!.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    });
  }
  call(name: string, args: Args = {}): Promise<Reply> { return this.request('tools/call', { name, arguments: args }); }
  close(): Promise<void> { return ended(this.child); }
}

// Syncs one computer after the other, and expects no errors.
export async function syncAll(...computers: Pick<Goaal, 'shares'>[]): Promise<void> {
  for (const { shares } of computers) {
    await shares.sync();
    // As `goaal share status` shows it, without starting another process.
    for (const share of JSON.parse(readFileSync(shares.file, 'utf8')).shares as { error?: string }[]) assert.equal(share.error ?? null, null);
  }
}

export type Added = { tabId: string; rootId: string; added: GoalNode };
