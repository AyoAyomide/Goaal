#!/usr/bin/env node
// Sends the same requests, byte for byte, to two background apps and compares the answers: also
// requests that no browser would send. Each one gets its own data folder, with the same made-up goal.
//
//   node scripts/compare-server.ts target/release/goaal                  # with the source, on Node
//
// A Rust program is started with its hidden `__background` commands until it has `goaal start` itself.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const HOSTED = 'https://goaal.app';
const PIXEL = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8ffff3f0005fe02fea7d6a4a40000000049454e44ae426082', 'hex');

interface Answer { status: number; headers: Record<string, string>; body: string }
interface Side { program: string; start(): void; stop(): void; port: number; token: string; control: string; folder: string }

function side(program: string, name: string): Side {
  const home = realpathSync(mkdtempSync(join(tmpdir(), `goaal-compare-${name}-`)));
  const folder = join(home, 'data');
  const env = { ...process.env, HOME: home, USERPROFILE: home, GOAAL_DATA_DIR: folder, GOAAL_CACHE_DIR: join(home, 'cache'), GOAAL_RELAY_URL: 'http://127.0.0.1:9', GOAAL_APP_PORT: undefined };
  const run = (...args: string[]): string => {
    const [file, first] = program.endsWith('.ts') ? [process.execPath, [program]] : [program, isRust ? ['__background'] : []];
    const { stdout, stderr, status } = spawnSync(file, [...first, ...args], { env: env as NodeJS.ProcessEnv, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    if (status !== 0) throw new Error(`${name}: ${args.join(' ')}: ${stderr}`);
    return stdout;
  };
  // The server has no command for this. The Rust program makes a code in the same folder.
  const pair = (): string => spawnSync(join(ROOT, 'target/release/goaal'), ['pair'], { env: env as NodeJS.ProcessEnv, encoding: 'utf8' }).stdout;
  const isRust = !program.endsWith('.ts') && spawnSync(program, ['__background', 'status'], { env: env as NodeJS.ProcessEnv }).status === 0;
  const one: Side = {
    program, port: 0, token: '', control: '', folder,
    start() {
      // A free port, which the first try may find in use.
      for (let attempt = 0; ; attempt++) {
        const port = 20_000 + Math.floor(Math.random() * 20_000);
        try { run('start', ...(program.endsWith('.ts') ? [] : ['--no-open']), '--port', String(port)); one.port = port; break; } catch (error) { if (attempt > 5) throw error; }
      }
      one.control = JSON.parse(readFileSync(join(folder, 'preview.json'), 'utf8')).token;
    },
    stop() { run('stop'); rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); },
  };
  one.start();
  one.token = /Pairing code: (\S+)/.exec(program.endsWith('.ts') ? pair() : run('pair'))![1]!;
  return one;
}

// Sends bytes, and reads until the other side closes, or says nothing for a while.
function send(port: number, request: Buffer, quiet: number): Promise<Answer> {
  return new Promise(done => {
    const chunks: Buffer[] = [];
    const socket = connect(port, '127.0.0.1');
    let timer = setTimeout(() => socket.destroy(), quiet);
    socket.on('data', chunk => { chunks.push(chunk); clearTimeout(timer); timer = setTimeout(() => socket.destroy(), quiet); });
    socket.on('error', () => {});
    socket.on('close', () => { clearTimeout(timer); done(parse(Buffer.concat(chunks))); });
    socket.write(request);
  });
}

// How an answer is cut into parts, and how long a connection lives, may differ.
const TRANSPORT = ['date', 'connection', 'keep-alive', 'transfer-encoding', 'content-length'];
function parse(bytes: Buffer): Answer {
  if (bytes.toString('latin1', 0, 12) === 'HTTP/1.1 100') return parse(bytes.subarray(bytes.indexOf('\r\n\r\n') + 4));
  const end = bytes.indexOf('\r\n\r\n');
  if (end < 0) return { status: 0, headers: {}, body: bytes.toString('latin1') };
  const [first, ...lines] = bytes.subarray(0, end).toString('latin1').split('\r\n');
  const all = Object.fromEntries(lines.map(line => { const colon = line.indexOf(':'); return [line.slice(0, colon).toLowerCase(), line.slice(colon + 1).trim()]; }));
  let body = bytes.subarray(end + 4);
  if (all['transfer-encoding'] === 'chunked') {
    const parts: Buffer[] = [];
    for (let at = 0; at < body.length;) {
      const line = body.indexOf('\r\n', at);
      const size = line < 0 ? 0 : parseInt(body.subarray(at, line).toString('latin1'), 16);
      if (!size) break;
      parts.push(body.subarray(line + 2, line + 2 + size));
      at = line + 4 + size;
    }
    body = Buffer.concat(parts);
  } else if (all['content-length']) body = body.subarray(0, Number(all['content-length']));
  const headers = Object.fromEntries(Object.entries(all).filter(([name]) => !TRANSPORT.includes(name)).sort());
  return { status: Number(first!.split(' ')[1]), headers, body: body.toString('utf8') };
}

interface Case { name: string; request: string | Buffer; body?: string | Buffer; quiet?: number }
const cases: Case[] = [];
type Headers = Record<string, string | string[] | null>;
function add(method: string, target: string, headers: Headers = {}, body?: string | Buffer, quiet?: number): void {
  const all: Headers = { Host: '127.0.0.1:{port}', Connection: 'close', ...(body === undefined ? {} : { 'Content-Type': 'application/json', 'Content-Length': String(Buffer.byteLength(body)) }), ...headers };
  const lines = Object.entries(all).flatMap(([name, value]) => value === null ? [] : [value].flat().map(item => `${name}: ${item}`));
  const shown = Object.entries(headers).map(([name, value]) => ` ${name}: ${String(value).slice(0, 60)}`).join(',');
  cases.push({ name: `${method} ${target.slice(0, 80)}${shown}${body === undefined ? '' : ` [${Buffer.byteLength(body)}: ${body.toString().slice(0, 60)}]`}`, request: `${method} ${target} HTTP/1.1\r\n${lines.join('\r\n')}\r\n\r\n`, body, quiet });
}

const hosts: Headers[] = [
  { Host: 'localhost:{port}' }, { Host: '[::1]:{port}' }, { Host: '127.0.0.1' }, { Host: 'localhost' }, { Host: 'LOCALHOST:{port}' }, { Host: '127.0.0.1:1' }, { Host: '127.0.0.1:{port} ' },
  { Host: 'evil.example' }, { Host: 'evil.example:{port}' }, { Host: '127.0.0.1:{port}.evil.example' }, { Host: 'localhost.:{port}' }, { Host: '0.0.0.0:{port}' }, { Host: '' }, { Host: null },
  { Host: ['127.0.0.1:{port}', 'evil.example'] }, { Host: ['evil.example', '127.0.0.1:{port}'] }, { 'X-Forwarded-Host': 'evil.example' },
];
const origins: Headers[] = [
  'http://127.0.0.1:{port}', 'http://localhost:{port}', 'http://[::1]:{port}', 'https://127.0.0.1:{port}', 'http://127.0.0.1', 'http://127.0.0.1:1', '127.0.0.1:{port}', 'http://http://127.0.0.1:{port}', 'null', '', ' ',
  'https://evil.example', 'http://goaal.app', 'https://goaal.app:443', 'https://goaal.app/', 'https://goaal.app.evil.example', 'https://GOAAL.app', HOSTED, 'file://', 'http://127.0.0.1:{port}@evil.example',
].map(Origin => ({ Origin }));
origins.push({ Origin: [HOSTED, 'https://evil.example'] }, { Origin: ['http://127.0.0.1:{port}', 'http://127.0.0.1:{port}'] });
const tokens = ['Bearer {token}', 'bearer {token}', 'Bearer  {token}', 'Bearer {token} x', 'Bearer {token}\t', 'Basic {token}', '{token}', 'Bearer ', 'Bearer', 'Bearer made-up'];

for (const headers of hosts) for (const path of ['/', '/api/info', '/api/workspace', '/api/goaal/status']) add('GET', path, headers);
for (const headers of origins) {
  for (const path of ['/', '/api/info', '/api/workspace', '/api/goal-history?goalId=tab_x', '/api/chats', '/api/settings', '/api/nothing', '/api/goaal/status']) add('GET', path, headers);
  add('OPTIONS', '/api/workspace', headers);
  add('OPTIONS', '/', headers);
  add('PUT', '/api/workspace', headers, '{}');
  add('POST', '/api/pair', headers, '{"code":"WRONG234"}');
  add('POST', '/api/shares', headers, '{"action":"nope"}');
  add('GET', '/api/events', headers, undefined, 250);
}
add('OPTIONS', '/api/workspace', { Origin: HOSTED, 'Access-Control-Request-Private-Network': 'true' });
add('OPTIONS', '/api/workspace', { Origin: HOSTED, 'Access-Control-Request-Private-Network': 'yes' });
for (const Authorization of tokens) {
  for (const path of ['/api/info', '/api/workspace', '/api/settings', '/api/nothing', '/index.html']) add('GET', path, { Origin: HOSTED, Authorization });
  add('PUT', '/api/workspace', { Origin: HOSTED, Authorization }, '{"revision":1}');
  add('GET', '/api/events', { Origin: HOSTED, Authorization }, undefined, 250);
  add('GET', '/api/goaal/status', { Authorization });
}
for (const Authorization of ['Bearer {control}', 'bearer {control}', 'Bearer {control}x', 'Bearer wrong']) {
  for (const headers of [{}, { Origin: '' }, { Origin: 'http://127.0.0.1:{port}' }, { Origin: 'null' }, { Host: 'localhost:{port}' }] as Headers[]) {
    add('GET', '/api/goaal/status', { Authorization, ...headers });
    add('POST', '/api/goaal/status', { Authorization, ...headers });
    add('GET', '/api/goaal/stop', { Authorization, ...headers });
    add('GET', '/api/goaal/', { Authorization, ...headers });
    add('GET', '/api/goaal', { Authorization, ...headers });
  }
}

const paths = [
  '/', '/index.html', '/index.html/', '/index.html?x=1', '/index.html#x', '//', '///index.html', '//evil.example/index.html', '//evil.example/api/workspace', '/\\evil.example/', '/any/page', '/any.page/', '/any/page.html', '/.env', '/.env.local', '/foo.', '/foo..', '/..',
  '/../index.html', '/../../etc/passwd', '/%2e%2e/%2e%2e/etc/passwd', '/%2e%2e%2f%2e%2e%2fetc%2fpasswd', '/..%2fpackage.json', '/..%5cpackage.json', '/assets', '/assets/', '/assets/..%2findex.html', '/assets/%2e%2e%2findex.html', '/assets%2f..', '/assets/.%2f..%2findex.html', '/x/..%2f..%2findex.html', '/%2fetc%2fpasswd', '/%2Findex.html',
  '/%', '/%zz', '/%ff', '/%c3%a9', '/%00', '/index.html%00', '/index.html%00.png', '/sw.js', '/manifest.webmanifest', '/preview.json', '/goaal.db', '/missing.js', '/missing.JS', '/a;b=c', '/a|b', '/a{b}', '/a^b', '/a[b]', "/a'b", '/a"b', '/~a', '/a@b:c', '/:80', '/ü'.normalize(), '/api', '/API/info', '/Api/workspace', '*',
  'http://127.0.0.1:{port}/', 'http://127.0.0.1:{port}/api/info', 'http://evil.example/api/workspace', 'https://evil.example/index.html', 'index.html', 'file:///etc/passwd', '?x', '/?/../api/info',
  '/api/', '/api//', '/api/info/', '/api/info?', '/api/info?a=/api/goaal/', '/api/info/x', '/api/./info', '/api/x/../info', '/api/../index.html', '/api/../../api/info', '/api/%2e%2e/index.html', '/api/%69nfo', '/api/info%20', '/api/info%00', '/api\\info', '/api/\\info', '/x/../api/info', '/./api/info', '//api/info', '/api/../api/events', '/api/./events', '/api/events/',
  '/api/goaal/../info', '/api/x/../goaal/status', '/api/workspace/', '/api/workspace/x', '/api/constructor', '/api/__proto__', '/api/attachments', '/api/attachments/', '/api/attachments/x', '/api/attachments/x/y', '/api/attachments/..', '/api/attachments/..%2f..%2fworkspace.json', `/api/attachments/${'a'.repeat(64)}`, `/api/attachments/${'A'.repeat(64)}`,
];
for (const path of paths) for (const method of ['GET', 'HEAD']) add(method, path);
for (const method of ['HEAD', 'POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS', 'TRACE', 'PROPFIND', 'FOO', 'get']) {
  for (const path of ['/', '/api/info', '/api/settings', '/api/workspace', '/api/goal-history', '/api/chats', '/api/work', '/api/attachments', '/api/attachments/x', '/api/shares', '/api/nope', '/api/events', '/api/pair', '/api/goaal/stop']) add(method, path);
}

for (const query of ['', 'goalId=', 'goalId=tab_x', 'goalId=..%2fx', 'goalId=a&goalId=..', 'goalid=x', 'goalId=tab_x&version=', 'goalId=tab_x&version=x', 'goalId=tab_x&version=../x', 'goalId=%ff', 'goalId=a+b', `goalId=${'a'.repeat(100)}`, `goalId=${'a'.repeat(101)}`]) add('GET', `/api/goal-history?${query}`);
for (const query of ['', 'goalId=', 'goalId=tab_x&limit=0', 'goalId=tab_x&limit=-1', 'goalId=tab_x&limit=1.5', 'goalId=tab_x&limit=100001', 'goalId=tab_x&limit=x', 'goalId=tab_x&limit=1e3', 'goalId=tab_x&limit=99999999999999999999999', 'goalId=tab_x&limit=%D9%A1']) for (const path of ['chats', 'work']) add('GET', `/api/${path}?${query}`);
for (const query of ['goalId=../x', 'goalId=a%20b', 'goalId=%00']) add('GET', `/api/work?${query}`);

const types = ['application/json', 'application/json; charset=utf-8', 'application/jsonx', 'Application/JSON', 'text/json', 'text/plain', '', 'application/octet-stream', 'application/octet-stream; x', 'multipart/form-data'];
for (const type of types) {
  add('PUT', '/api/workspace', { 'Content-Type': type }, '{}');
  add('PUT', '/api/settings', { 'Content-Type': type }, '{"open":"local"}');
  add('POST', '/api/chats', { 'Content-Type': type }, '{}');
  add('POST', '/api/shares', { 'Content-Type': type }, '{}');
  add('POST', '/api/attachments', { 'Content-Type': type }, PIXEL);
}
add('PUT', '/api/workspace', { 'Content-Type': null }, '{}');
add('PUT', '/api/workspace', { 'Content-Type': ['application/json', 'text/plain'] }, '{}');
add('PUT', '/api/workspace', { 'Content-Type': ['text/plain', 'application/json'] }, '{}');

const goal = (id: unknown, more: object = {}) => ({ id, tree: { id: `${id}_root`, title: 'T', ...more } });
const bodies = [
  '', ' ', '{', 'null', '[]', '1', '"x"', 'true', '{}', '\ufeff{}', '{"a":1}x', "{'a':1}", '{"a":\u0001}', '[[[[', '{"revision":1}', '{"revision":"1","workspace":{}}', '{"revision":1.5,"workspace":{"tabs":[]}}', '{"revision":1e99,"workspace":{"tabs":[]}}', '{"revision":1,"workspace":null}', '{"revision":1,"workspace":[]}', '{"revision":1,"workspace":{"tabs":{}}}', '{"revision":1,"workspace":{"tabs":[]}}',
  '{"revision":1,"workspace":{"tabs":[null]}}', '{"revision":1,"restore":null}', '{"revision":1,"restore":[]}', '{"revision":1,"restore":{"goalId":"a","version":"../b"}}', '{"revision":1,"restore":{"goalId":"tab_x","version":"x"}}', '{"revision":"x","restore":{"goalId":"tab_x","version":"x"}}', '{"__proto__":{"revision":1},"workspace":{"tabs":[]}}',
  ...[goal('../x'), goal(1), goal('t', { title: 1 }), goal('t', { children: {} }), goal('t', { children: [{ id: 't_root', title: 'twice' }] }), goal('t', { notes: 'x'.repeat(20_001) }), goal('t', { title: 'x'.repeat(10_001) })].map(tab => JSON.stringify({ revision: 0, workspace: { tabs: [tab] } })),
  // Not on top of the newest revision: nothing is saved.
  ...[undefined, null, 1, [], {}, { goals: 'x' }, { goals: ['../x'] }, { goals: [1] }, { goals: Array(1001).fill('a') }].map(changes => JSON.stringify({ revision: 0, workspace: { tabs: [goal('t')] }, changes })),
];
for (const body of bodies) add('PUT', '/api/workspace', {}, body);
add('PUT', '/api/workspace', {}, Buffer.from([0x7b, 0x22, 0xff, 0x22, 0x3a, 0x31, 0x7d]));
for (const body of ['', '{', 'null', '[]', '{}', '{"open":"local"}', '{"open":"hosted"}', '{"open":"local","hostedUrl":"https://evil.example/","name":"x"}', '{"open":["local"]}', '{"open":"sideways"}', `{"open":"local","x":"${'x'.repeat(5000)}"}`, '\ufeff{"open":"local"}']) add('PUT', '/api/settings', {}, body);
for (const body of ['', '{', 'null', '{}', '{"goalId":"a"}', '{"goalId":"../a","sendBack":"b"}', '{"goalId":"missing","sendBack":"b"}', `{"goalId":"a","sendBack":"${'b'.repeat(5000)}"}`]) add('POST', '/api/chats', {}, body);
for (const body of ['', '{', 'null', '{}', '{"action":"constructor"}', '{"action":["create"]}', '{"action":1}', '{"action":"chats","tabId":"x"}', '{"action":"chats","tabId":"x","on":"yes"}', '{"action":"remove","tabId":"x"}', `{"action":"remove","tabId":"x","memberId":"${'x'.repeat(5000)}"}`, `{"action":"join","code":"${'x'.repeat(20_000)}"}`]) add('POST', '/api/shares', {}, body);
for (const body of ['', '{', 'null', '[]', '{}', '{"code":1}', '{"code":null}', '{"code":""}', '{"code":"WRONG234"}', `{"code":"${'x'.repeat(4000)}"}`, '\ufeff{}']) add('POST', '/api/pair', { Origin: HOSTED }, body);
for (const body of ['{"code":"WRONG234"}', '{}']) add('POST', '/api/pair', {}, body);

const image = { 'Content-Type': 'application/octet-stream' };
for (const body of ['', 'x', PIXEL.subarray(0, 23), PIXEL, 'GIF89a', 'GIF89a       ', 'RIFF1234WEBP', '<svg xmlns="http://www.w3.org/2000/svg"/>', Buffer.concat([PIXEL, Buffer.alloc(1024 * 1024 - PIXEL.length)]), Buffer.concat([PIXEL, Buffer.alloc(1024 * 1024 - PIXEL.length + 1)])]) add('POST', '/api/attachments', image, body);
const sha256 = 'd6ea55c8b1b1d4b8c1f0b1c8c1b3e2a1f1b6a8d3a5c4e2b7f9d8c6b5a4938271';
add('GET', `/api/attachments/${sha256}`);
add('PUT', '/api/workspace', {}, Buffer.alloc(32 * 1024 * 1024 + 1, 'x'), 3000);

// Parts, lengths that lie, and lines that are not HTTP.
const raw = (name: string, request: string, quiet = 700): void => { cases.push({ name, request, quiet }); };
const top = 'Host: 127.0.0.1:{port}\r\n';
raw('chunked body', `PUT /api/settings HTTP/1.1\r\n${top}Connection: close\r\nTransfer-Encoding: chunked\r\n\r\n10\r\n{"open":"local"}\r\n0\r\n\r\n`);
raw('chunked body with a bad size', `PUT /api/settings HTTP/1.1\r\n${top}Transfer-Encoding: chunked\r\n\r\nzz\r\n{}\r\n0\r\n\r\n`);
raw('both lengths', `PUT /api/settings HTTP/1.1\r\n${top}Transfer-Encoding: chunked\r\nContent-Length: 5\r\n\r\n0\r\n\r\n`);
raw('two lengths', `PUT /api/settings HTTP/1.1\r\n${top}Content-Length: 2\r\nContent-Length: 3\r\n\r\n{}`);
raw('a negative length', `PUT /api/settings HTTP/1.1\r\n${top}Content-Length: -1\r\n\r\n{}`);
raw('a body that is cut off', `PUT /api/workspace HTTP/1.1\r\n${top}Content-Type: application/json\r\nContent-Length: 50\r\n\r\n{"revision":`);
raw('HTTP/1.0 without a host', 'GET /api/info HTTP/1.0\r\n\r\n');
raw('HTTP/1.0', `GET /api/info HTTP/1.0\r\n${top}\r\n`);
raw('HTTP/2.0', `GET /api/info HTTP/2.0\r\n${top}\r\n`);
raw('no version', 'GET /api/info\r\n\r\n');
raw('not HTTP', 'hello\r\n\r\n');
raw('TLS', '\x16\x03\x01\x02\x00\x01\x00\x01\xfc\x03\x03');
raw('a header without a colon', `GET /api/info HTTP/1.1\r\n${top}nonsense\r\n\r\n`);
raw('a space before the colon', `GET /api/info HTTP/1.1\r\nHost : 127.0.0.1:{port}\r\n\r\n`);
raw('a folded header', `GET /api/info HTTP/1.1\r\n${top}X: a\r\n b\r\n\r\n`);
raw('long headers', `GET /api/info HTTP/1.1\r\n${top}X: ${'x'.repeat(20_000)}\r\n\r\n`);
raw('headers of 15 KB', `GET /api/info HTTP/1.1\r\n${top}Connection: close\r\nX: ${'x'.repeat(15_000)}\r\n\r\n`);
raw('150 headers', `GET /api/info HTTP/1.1\r\n${top}Connection: close\r\n${Array.from({ length: 150 }, (_, i) => `X-${i}: 1\r\n`).join('')}\r\n`);
raw('odd bytes in a header', `GET /api/info HTTP/1.1\r\n${top}Connection: close\r\nOrigin: https://goaal.app\u00e9\r\n\r\n`);
raw('Expect', `PUT /api/settings HTTP/1.1\r\n${top}Connection: close\r\nExpect: 100-continue\r\nContent-Length: 16\r\n\r\n{"open":"local"}`);
raw('a WebSocket', `GET /api/events HTTP/1.1\r\n${top}Connection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n`, 250);
raw('CONNECT', `CONNECT evil.example:443 HTTP/1.1\r\n${top}\r\n`);
raw('Last-Event-ID', `GET /api/events HTTP/1.1\r\n${top}Last-Event-ID: x:1\r\n\r\n`, 250);
raw('two requests at once', `GET /api/nope HTTP/1.1\r\n${top}\r\nGET /api/info HTTP/1.1\r\n${top}Connection: close\r\n\r\n`);

// Answers that differ from a program on Node, and may. None of them can be sent by a browser, apart from
// addresses that lead nowhere. All of them are refused by one side or give nothing away.
const KNOWN: [RegExp, string][] = [
  [/^TRACE \/api\//, 'the source fails with 500, because its Request class does not know TRACE'],
  [/^(FOO|get) /, 'Node knows a fixed list of methods; here an unknown one gets the answer for a wrong method'],
  [/^(GET|HEAD) (\/\/\/index\.html|file:)/, 'refused as an address, where the source gives the app page'],
  [/ Origin: 127\.0\.0\.1:\{port\}( \[|$)/, 'an Origin without http:// is not an address of this computer; the source takes it for one'],
  [/^(chunked body with a bad size|both lengths|HTTP\/2\.0|no version|CONNECT)$/, 'not a proper request: another error, or the answer to its proper part'],
];

const programs = [process.argv[2] ?? '', process.argv[3] ?? 'packages/server/src/local/start.ts'].map(program => resolve(ROOT, program));
const sides: Side[] = [];
let different = 0, known = 0;
const LONGEST = Number(process.env.LONGEST ?? 300);
try {
  sides.push(side(programs[0]!, 'one'), side(programs[1]!, 'two'));
  // Trade the pairing codes for tokens.
  for (const one of sides) {
    const body = JSON.stringify({ code: one.token });
    const { body: answer } = await send(one.port, Buffer.from(`POST /api/pair HTTP/1.1\r\nHost: 127.0.0.1:${one.port}\r\nOrigin: ${HOSTED}\r\nConnection: close\r\nContent-Length: ${body.length}\r\n\r\n${body}`), 3000);
    one.token = JSON.parse(answer).token;
  }
  const first = JSON.stringify({ revision: 0, workspace: { tabs: [{ id: 'tab_x', tree: { id: 'root_x', title: 'Zoë 👍', code: 'kfm', shortId: 'gl_kfm', later: [1.0, 1e21], children: [{ id: 'one', title: 'One', number: 1, shortId: 'gl_kfm1' }] } }] } });
  add('PUT', '/api/workspace', {}, first);
  cases.unshift(cases.pop()!);
  const HIDDEN = /"(version|pid|startedAt|timestamp|directory|id)":("[^"]*"|\d+)/g;
  for (const { name, request, body, quiet = 5000 } of cases) {
    const [mine, theirs] = await Promise.all(sides.map(async one => {
      const text = request.toString().replaceAll('{port}', String(one.port)).replaceAll('{token}', one.token).replaceAll('{control}', one.control);
      const answer = await send(one.port, Buffer.concat([Buffer.from(text, 'latin1'), Buffer.from(body ?? '')]), quiet);
      const plain = (value: string): string => value.replaceAll(String(one.port), '{port}').replace(HIDDEN, '"$1":"…"').replace(/^id: .*$/m, 'id: …');
      return JSON.stringify({ ...answer, headers: Object.fromEntries(Object.entries(answer.headers).map(([key, value]) => [key, plain(value)])), body: plain(answer.body) });
    }));
    // The change that it made must not show up in the event streams below.
    if (cases[0]!.name === name) await new Promise(done => setTimeout(done, 1500));
    if (mine === theirs) continue;
    if (KNOWN.some(([pattern]) => pattern.test(name))) { known++; continue; }
    different++;
    console.log(`${name}\n  one: ${mine!.slice(0, LONGEST)}\n  two: ${theirs!.slice(0, LONGEST)}`);
  }
} finally { for (const one of sides) one.stop(); }
console.log(`${cases.length} requests: ${cases.length - known - different} equal, ${known} different as described in KNOWN, ${different} different.`);
process.exitCode = different ? 1 : 0;
