// One scenario: a few made-up computers, each with its own home and data folder, and a list of
// what was asked of Goaal and what it answered. Never uses the real home folder or data.
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import type { ChildProcess } from 'node:child_process';
import { chmodSync, closeSync, copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { request } from 'node:http';
import type { OutgoingHttpHeaders } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { gunzipSync } from 'node:zlib';
import { Mask } from './mask.ts';

export type Json = any;
export interface Step { do: string; [field: string]: Json }
interface Saved { step: Step; at: number }
export interface CliResult { code: number; out: string; err: string; json: Json }
export interface HttpResult { status: number; headers: Record<string, string>; text: string; json: Json }

// Long answers are saved as a hash, a length and their start.
const LONGEST = 30_000;
const HEADERS = ['content-type', 'cache-control', 'allow', 'vary', 'access-control-allow-origin', 'access-control-allow-methods', 'access-control-allow-headers', 'access-control-max-age', 'access-control-allow-private-network', 'x-content-type-options', 'x-frame-options', 'referrer-policy', 'content-security-policy', 'last-modified', 'etag'];

const parse = (text: string): Json => { try { return JSON.parse(text); } catch { return undefined; } };

// JSON is saved as JSON, which is easier to read and compare, with a note of how it was written.
// `JSON.stringify` gives back the exact same text, or the text is saved as it is.
export function readable(text: string): Json {
  const value = parse(text);
  if (value === null || typeof value !== 'object') return text;
  for (const [name, space, end] of [['json', 0, ''], ['json, 2 spaces', 2, ''], ['json, 2 spaces, new line', 2, '\n'], ['json, new line', 0, '\n']] as const) {
    if (JSON.stringify(value, null, space) + end === text) return { [name]: value };
  }
  return text;
}

export async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as { port: number };
  await new Promise(resolve => server.close(resolve));
  return port;
}

export class Scenario {
  readonly mask = new Mask();
  readonly root = realpathSync(mkdtempSync(join(tmpdir(), 'goaal-record-')));
  readonly program: string;
  private readonly saved: Saved[] = [];
  private readonly cleanups: (() => unknown)[] = [];

  constructor(program: string) {
    this.program = program;
    this.mask.hide(program, 'program');
  }

  add(step: Step, at = Date.now()): void { this.saved.push({ step, at }); }
  // A heading, to find your way in a recording.
  note(text: string): void { this.add({ do: 'note', text }); }
  onEnd(action: () => unknown): void { this.cleanups.push(action); }

  async computer(name: string): Promise<Computer> { return new Computer(this, name, await freePort()); }

  async end(): Promise<void> {
    for (const action of this.cleanups.reverse()) { try { await action(); } catch { /* It may have stopped already. */ } }
    rmSync(this.root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }

  steps(full = false): Step[] {
    return this.saved.map(({ step, at }) => {
      if (step.do === 'database') {
        for (const rows of Object.values(step.tables as Record<string, Json[]>)) {
          // The order of random IDs is random. Sort on what stays the same.
          const keys = new Map(rows.map(row => [row, JSON.stringify(this.mask.value(row, at, false))]));
          rows.sort((a, b) => keys.get(a)! < keys.get(b)! ? -1 : 1);
        }
      }
      const masked = this.mask.value(step, at);
      if (full) return masked;
      for (const [field, value] of Object.entries(masked)) {
        const text = typeof value === 'string' ? value : JSON.stringify(value) ?? '';
        if (field !== 'tables' && text.length > LONGEST) masked[field] = { long: true, characters: text.length, sha256: sha256(text), start: text.slice(0, 400) };
      }
      return masked;
    });
  }
}

export const sha256 = (value: string | Uint8Array): string => createHash('sha256').update(value).digest('hex');

export class Computer {
  readonly home: string;
  readonly data: string;
  readonly port: number;
  readonly env: Record<string, string>;
  readonly scenario: Scenario;
  readonly name: string;
  private client?: McpClient;
  private runs = 0;

  constructor(scenario: Scenario, name: string, port: number) {
    this.scenario = scenario;
    this.name = name;
    this.home = join(scenario.root, name);
    this.data = join(this.home, 'data');
    this.port = port;
    const bin = join(this.home, 'bin');
    mkdirSync(bin, { recursive: true });
    // Instead of a browser: writes down what would open.
    for (const command of ['open', 'xdg-open']) this.script(join(bin, command), `echo "$1" >> "${this.home}/opened.txt"`);
    this.script(join(bin, 'goaal-server'), `exec "${process.execPath}" "${join(import.meta.dirname, '../../packages/server/src/node/start.ts')}" "$@"`);
    this.env = {
      // Each scenario says when to sync.
      GOAAL_BACKGROUND_SYNC: '0',
      HOME: this.home, USERPROFILE: this.home, USER: 'tester', LOGNAME: 'tester', LANG: 'en_US.UTF-8', TZ: 'UTC',
      PATH: process.platform === 'win32' ? `${bin};${process.env.SystemRoot}\\System32` : `${bin}:/usr/bin:/bin`,
      ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}),
      TMPDIR: this.home, TEMP: this.home, TMP: this.home,
      GOAAL_DATA_DIR: this.data, GOAAL_CACHE_DIR: join(this.home, 'cache'), GOAAL_APP_PORT: String(port), GOAAL_APP_SERVER: '0',
      // Never the real relay. A scenario that shares sets a local one.
      GOAAL_RELAY_URL: 'http://127.0.0.1:9',
    };
    scenario.mask.hide(this.home, `${name}'s home`);
    scenario.mask.hide(String(port), `${name}'s port`);
    scenario.onEnd(() => this.client?.close());
    scenario.onEnd(() => this.quiet('stop'));
  }

  script(path: string, body: string): void {
    writeFileSync(path, `#!/bin/sh\n${body}\n`);
    chmodSync(path, 0o755);
  }
  file(name: string, content: string | Uint8Array): string {
    const path = join(this.home, name);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, content);
    return path;
  }
  read(name: string): string | null {
    const path = join(this.home, name);
    return existsSync(path) ? readFileSync(path, 'utf8') : null;
  }
  // Starts from a saved data folder instead of an empty one.
  useData(folder: string): void { cpSync(folder, this.data, { recursive: true }); }

  // Its own copy of the program, for commands that remove it.
  install(): string {
    // The source refuses to uninstall itself, so it needs no copy.
    if (this.scenario.program.endsWith('.ts')) return this.scenario.program;
    const path = join(this.home, 'bin', process.platform === 'win32' ? 'goaal.exe' : 'goaal');
    copyFileSync(this.scenario.program, path);
    chmodSync(path, 0o755);
    return path;
  }

  private command(program = this.scenario.program): [string, string[]] {
    return program.endsWith('.ts') ? [process.execPath, [program]] : [program, []];
  }

  spawn(args: string[], env: Record<string, string> = {}): ChildProcess {
    const [file, first] = this.command();
    return spawn(file, [...first, ...args], { env: { ...this.env, ...env }, cwd: this.home });
  }

  // Runs a command without recording it.
  quiet(...args: string[]): Promise<CliResult> { return this.run(args); }

  run(args: string[], { stdin, env = {}, program }: { stdin?: string; env?: Record<string, string>; program?: string } = {}): Promise<CliResult> {
    const [file, first] = this.command(program);
    // Through a file: 1.5.0 on Bun cuts off long output to a pipe (see docs/rust-migration.md).
    const path = join(this.home, `.out-${++this.runs}`);
    const output = openSync(path, 'w');
    return new Promise((resolve, reject) => {
      const child = spawn(file, [...first, ...args], { env: { ...this.env, ...env }, cwd: this.home, stdio: ['pipe', output, 'pipe'] });
      const timer = setTimeout(() => child.kill('SIGKILL'), 60_000);
      let err = '';
      child.stderr!.setEncoding('utf8').on('data', chunk => { err += chunk; });
      child.on('error', reject);
      // 'close' comes when all of stderr was read. The background app can keep stderr open, and then
      // it never comes.
      let isDone = false;
      const done = (code: number | null): void => {
        if (isDone) return;
        isDone = true;
        clearTimeout(timer);
        closeSync(output);
        const out = readFileSync(path, 'utf8');
        rmSync(path);
        if (code === null) reject(new Error(`goaal ${args.join(' ')} did not finish in 60 seconds.\n${err}`));
        else resolve({ code, out, err, json: parse(out) });
      };
      child.on('close', done);
      child.on('exit', code => setTimeout(done, 500, code));
      child.stdin!.on('error', () => {});
      child.stdin!.end(stdin ?? '');
    });
  }

  async cli(...args: string[]): Promise<Json> { return (await this.cliWith({}, ...args)).json; }
  async cliWith(options: { stdin?: string; env?: Record<string, string>; program?: string }, ...args: string[]): Promise<CliResult> {
    const at = Date.now();
    const result = await this.run(args, options);
    this.scenario.add({
      do: 'command', on: this.name, args, ...(options.stdin === undefined ? {} : { stdin: options.stdin }), ...(options.env ? { env: options.env } : {}),
      exit: result.code, out: readable(result.out), ...(result.err ? { err: result.err } : {}),
    }, at);
    return result;
  }

  async mcp(): Promise<McpClient> { return this.client ??= await McpClient.start(this); }

  // Calls an MCP tool. Returns the last text it answered, read as JSON: a safety note may come first.
  async tool(name: string, args: Record<string, unknown> = {}): Promise<Json> {
    const client = await this.mcp();
    const at = Date.now();
    const reply = await client.request('tools/call', { name, arguments: args });
    const { result, error } = reply;
    const content = result?.content?.map((part: Json) => part.type === 'text' ? { ...part, text: readable(part.text) } : part);
    // The same answer comes twice, as text and as data. It is saved once.
    const isSame = result?.structuredContent && content.some((part: Json) => typeof part.text === 'object' && JSON.stringify(Object.values(part.text)[0]) === JSON.stringify(result.structuredContent));
    this.scenario.add({ do: 'tool', on: this.name, name, args, answer: error ? { error } : { ...result, content, ...(isSame ? { structuredContent: 'the same as the text' } : {}) } }, at);
    return result?.isError || error ? undefined : parse(result.content.findLast((part: Json) => part.type === 'text')?.text);
  }

  async http(method: string, path: string, { body, headers = {}, type, host, keepBody = true }: { body?: Json; headers?: OutgoingHttpHeaders; type?: string; host?: string; keepBody?: boolean } = {}): Promise<HttpResult> {
    const at = Date.now();
    const isText = typeof body === 'string' || body instanceof Uint8Array;
    const bytes = body === undefined ? undefined : isText ? body : JSON.stringify(body);
    const sent = { ...(bytes === undefined ? {} : { 'content-type': type ?? 'application/json', 'content-length': Buffer.byteLength(bytes) }), ...headers, ...(host ? { host } : {}) };
    const result = await new Promise<HttpResult>((resolve, reject) => {
      const req = request({ host: '127.0.0.1', port: this.port, method, path, headers: sent, agent: false, timeout: 20_000 }, res => {
        const chunks: Buffer[] = [];
        res.on('data', chunk => chunks.push(chunk));
        res.on('end', () => {
          const text = Buffer.concat(chunks);
          const isBinary = /^(image|font)\//.test(res.headers['content-type'] ?? '');
          resolve({ status: res.statusCode!, headers: Object.fromEntries(HEADERS.flatMap(name => res.headers[name] === undefined ? [] : [[name, String(res.headers[name])]])), text: isBinary ? `sha256 ${sha256(text)}` : text.toString('utf8'), json: parse(text.toString('utf8')) });
        });
        res.on('error', reject);
      });
      // The server may answer, and close, before a body that is too large was sent.
      let answered = false;
      req.on('response', () => { answered = true; });
      req.on('error', (error: NodeJS.ErrnoException) => {
        if (answered) return;
        if (error.code === 'ECONNRESET' || error.code === 'EPIPE') resolve({ status: 0, headers: {}, text: 'The connection was closed without an answer.', json: undefined });
        else reject(error);
      });
      req.on('timeout', () => req.destroy(new Error(`${method} ${path} timed out.`)));
      req.end(bytes);
    });
    this.scenario.add({
      do: 'http', on: this.name, method, path, ...(Object.keys(headers).length ? { headers } : {}), ...(host ? { host } : {}), ...(type ? { type } : {}),
      ...(body === undefined ? {} : { body: body instanceof Uint8Array ? `${body.length} bytes, sha256 ${sha256(body)}` : typeof body === 'string' && body.length > 2000 ? `${body.length} characters` : body }),
      status: result.status, answerHeaders: result.headers, ...(keepBody ? { answer: readable(result.text) } : {}),
    }, at);
    return result;
  }

  // Changes the database directly, for what would otherwise need a long wait.
  sql(query: string): void {
    const database = new DatabaseSync(join(this.data, 'shard_0.db'));
    try { database.exec('PRAGMA busy_timeout = 10000'); database.exec(query); } finally { database.close(); }
  }

  // Everything that is saved: each table of the databases, and the files next to it.
  saveData(folder = this.data): void {
    const at = Date.now();
    const files = existsSync(folder) ? readdirSync(folder, { recursive: true, withFileTypes: true })
      .filter(entry => entry.isFile() && !/\.db-|\.log$|^preview\.json$/.test(entry.name))
      .map(entry => relative(folder, join(entry.parentPath, entry.name)).replaceAll('\\', '/')) : [];
    // The daily copies of the databases are named by day.
    const names = files.map(name => name.replace(/\d{4}-\d\d-\d\d(?=\.db$)/, '<day>').replace(/^(backups\/before-shards-[^/]+)\/.*/, '$1/…')).filter((name, index, all) => all.indexOf(name) === index);
    this.scenario.add({ do: 'files', on: this.name, files: names.map(name => this.scenario.mask.text(name, at, false)).sort() }, at);
    for (const name of ['workspace.json', 'settings.json']) if (files.includes(name)) this.scenario.add({ do: 'file', on: this.name, name, text: readable(readFileSync(join(folder, name), 'utf8')) }, at);
    for (const name of files.filter(name => /^[a-z0-9_]+\.db$/.test(name)).sort()) this.saveDatabase(name, folder, at);
  }

  private saveDatabase(file: string, folder: string, at: number): void {
    const database = new DatabaseSync(join(folder, file), { readOnly: true });
    try {
      const all = (query: string): Json[] => database.prepare(query).all().map(row => ({ ...row }));
      const tables: Record<string, Json[]> = {};
      for (const { name } of all("SELECT name FROM sqlite_schema WHERE type = 'table' ORDER BY name")) {
        tables[name] = all(`SELECT * FROM ${name}`).map(row => Object.fromEntries(Object.entries(row).map(([column, value]) =>
          [column, value instanceof Uint8Array ? { gzip: readable(gunzipSync(value).toString('utf8')) } : typeof value === 'string' ? readable(value) : value])));
      }
      this.scenario.add({ do: 'database', on: this.name, file, schema: all("SELECT sql FROM sqlite_schema WHERE sql IS NOT NULL ORDER BY name").map(row => row.sql), tables }, at);
    } finally { database.close(); }
  }
}

// Speaks MCP over stdin and stdout, as an AI app does.
export class McpClient {
  private readonly child: ChildProcess;
  private readonly waiting = new Map<number, (reply: Json) => void>();
  private next = 1;
  private buffer = '';
  readonly pid: number;

  private constructor(child: ChildProcess) {
    this.child = child;
    this.pid = child.pid!;
    child.stdin!.on('error', () => {});
    child.stdout!.setEncoding('utf8').on('data', (chunk: string) => {
      this.buffer += chunk;
      for (let end; (end = this.buffer.indexOf('\n')) >= 0;) {
        const message = JSON.parse(this.buffer.slice(0, end));
        this.buffer = this.buffer.slice(end + 1);
        this.waiting.get(message.id)?.(message);
        this.waiting.delete(message.id);
      }
    });
    child.stderr!.resume();
  }

  static async start(computer: Computer, version = '2025-06-18', record = true): Promise<McpClient> {
    const client = new McpClient(computer.spawn(['mcp']));
    const at = Date.now();
    const reply = await client.request('initialize', { protocolVersion: version, capabilities: {}, clientInfo: { name: 'recorder', version: '1' } });
    if (record) computer.scenario.add({ do: 'mcp', on: computer.name, method: 'initialize', version, answer: reply.result ?? reply.error }, at);
    client.child.stdin!.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n');
    return client;
  }

  request(method: string, params: Json = {}): Promise<Json> {
    const id = this.next++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`MCP ${method} ${params.name ?? ''} did not answer in 60 seconds.`)), 60_000);
      this.child.once('exit', () => reject(new Error(`MCP stopped during ${method}.`)));
      this.child.setMaxListeners(0);
      this.waiting.set(id, reply => { clearTimeout(timer); resolve(reply); });
      this.child.stdin!.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    });
  }

  close(): void { this.child.removeAllListeners('exit'); this.child.stdin!.end(); this.child.kill(); }
}

