// How the goaal command finds, starts and asks the server, for commands and for agents.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { delimiter, dirname, join } from 'node:path';
import { freePort, goaal, PROGRAM, SERVER } from './program.ts';

// Speaks to `goaal mcp` line by line, for what the shared helper hides.
function agent(env: Record<string, string>, cwd: string) {
  const child = spawn(PROGRAM, ['mcp'], { env, cwd });
  let rest = '';
  const answers: any[] = [];
  const waiting: (() => void)[] = [];
  child.stdout.setEncoding('utf8').on('data', (text: string) => {
    const lines = (rest + text).split('\n');
    rest = lines.pop()!;
    answers.push(...lines.map(line => JSON.parse(line)));
    waiting.splice(0).forEach(done => done());
  });
  child.stderr.resume();
  const ended = new Promise<number | null>(done => child.on('close', done));
  return {
    send: (message: unknown) => child.stdin.write((typeof message === 'string' ? message : JSON.stringify({ jsonrpc: '2.0', ...message as object })) + '\n'),
    async next(): Promise<any> {
      while (!answers.length) await new Promise<void>(done => waiting.push(done));
      return answers.shift();
    },
    end: () => { child.stdin.end(); return ended; },
  };
}
const hello = (id: unknown, protocolVersion = '2025-06-18') => ({ id, method: 'initialize', params: { protocolVersion, capabilities: {}, clientInfo: { name: 'test', version: '1' } } });
const tool = (id: unknown, name: string, args: object = {}) => ({ id, method: 'tools/call', params: { name, arguments: args } });

test('the first command starts the server, the next ones use it, and status and stop do not start it', async t => {
  const one = goaal(t);
  assert.deepEqual(await one.cli('status'), { running: false, directory: one.directory });
  assert.equal((await one.cli('stop')).running, false);
  assert.ok(!existsSync(join(one.directory, 'preview.json')));
  const { tabId } = await one.cli('goal', 'create', 'First');
  const { pid } = await one.cli('status');
  assert.equal((await one.cli('list')).goals[0].tabId, tabId);
  assert.equal((await one.cli('status')).pid, pid);
  // Many commands at once start one server.
  await one.cli('stop');
  await Promise.all(Array.from({ length: 6 }, (_, index) => one.cli('goal', 'create', `Goal ${index}`)));
  assert.equal((await one.cli('list')).goals.length, 7);
});

test('each data folder has a server of its own, also when the usual port is in use', async t => {
  const one = goaal(t);
  const other = join(one.home, 'other');
  await one.cli('goal', 'create', 'Here');
  await one.cli('--data-dir', other, 'goal', 'create', 'There');
  assert.deepEqual((await one.cli('--data-dir', other, 'list')).goals.map((goal: { title: string }) => goal.title), ['There']);
  assert.deepEqual((await one.cli('list')).goals.map((goal: { title: string }) => goal.title), ['Here']);
  assert.notEqual((await one.cli('--data-dir', other, 'status')).url, (await one.cli('status')).url);
  // Someone who starts the app is told, because they look for it at the usual address.
  await one.cli('--data-dir', other, 'stop');
  assert.match((await one.run(['--data-dir', other, 'start', '--no-open'])).err, /already in use/);
});

test('a server ends by itself when its data folder is removed', async t => {
  const one = goaal(t);
  const other = join(one.home, 'other');
  await one.cli('--data-dir', other, 'goal', 'create', 'Short');
  const { url } = await one.cli('--data-dir', other, 'status');
  await rm(other, { recursive: true, maxRetries: 5 });
  const end = Date.now() + 20_000;
  while (Date.now() < end && await fetch(url).then(() => true, () => false)) await new Promise(done => setTimeout(done, 250));
  await assert.rejects(fetch(url));
});

test('other users of this computer cannot see the token of the server', { skip: process.platform === 'win32' }, async t => {
  const one = goaal(t);
  await one.cli('list');
  const { token, pid } = JSON.parse(await readFile(join(one.directory, 'preview.json'), 'utf8'));
  const args = execFileSync('ps', ['-o', 'args=', '-p', String(pid)], { encoding: 'utf8' });
  assert.match(args, /preview-worker/);
  assert.ok(!args.includes(token));
});

test('without the server, the goaal command says what to install', async t => {
  const one = goaal(t);
  const env = { GOAAL_SERVER: '', PATH: one.home };
  const { code, err } = await one.run(['list'], { env });
  assert.equal(code, 1);
  assert.match(err, /Install Node\.js from https:\/\/nodejs\.org, then run: npm install -g goaal-server/);
  // An agent gets the same words, and goaal mcp keeps running.
  const mcp = agent({ ...one.env, ...env }, one.home);
  mcp.send(hello(1));
  assert.match((await mcp.next()).error.message, /npm install -g goaal-server/);
  mcp.send({ id: 2, method: 'ping' });
  assert.deepEqual(await mcp.next(), { jsonrpc: '2.0', id: 2, result: {} });
  assert.equal(await mcp.end(), 0);
});

test('a server that is too old: the goaal command says how to update it', async t => {
  const one = goaal(t);
  // Answers like a server from before the goaal command needed one.
  const old = createServer((_req, res) => res.end(JSON.stringify({ app: 'goaal', pid: process.pid, directory: one.directory })));
  await new Promise<void>(done => old.listen(0, '127.0.0.1', done));
  t.after(() => old.close());
  const state = { pid: process.pid, port: (old.address() as AddressInfo).port, token: 'token', directory: one.directory, startedAt: '' };
  const script = join(one.home, 'old-server.mjs');
  await writeFile(script, `import { writeFileSync } from 'node:fs'; writeFileSync(${JSON.stringify(join(one.directory, 'preview.json'))}, ${JSON.stringify(JSON.stringify(state))}); console.log('{}');`);
  const { code, err } = await one.run(['list'], { env: { GOAAL_SERVER: script } });
  assert.equal(code, 1);
  assert.match(err, /too old for this version of goaal\. Update it with: npm install -g goaal-server@latest/);
  await rm(join(one.directory, 'preview.json'));
});

test('an app that starts goaal without a PATH finds the server where it ran before', async t => {
  const one = goaal(t);
  await one.cli('list');
  await one.stop();
  const env = { GOAAL_SERVER: '', PATH: one.home };
  assert.deepEqual((await one.run(['list'], { env })).code, 0);
  await one.stop();
  // Only the home folder says where the server is: a data folder can come from someone else.
  const saved = join(one.home, '.goaal', 'server.json');
  await writeFile(join(one.directory, 'server.json'), await readFile(saved));
  await writeFile(saved, JSON.stringify({ node: 'node', script: SERVER }));
  assert.equal((await one.run(['list'], { env })).code, 1);
});

test('goaal-server on the PATH is used', { skip: process.platform === 'win32' }, async t => {
  const one = goaal(t);
  const bin = join(one.home, 'bin');
  await mkdir(bin);
  await writeFile(join(bin, 'goaal-server'), `#!/bin/sh\necho used > "${one.home}/used"\nexec "${process.execPath}" "${SERVER}" "$@"\n`, { mode: 0o755 });
  const { code, err } = await one.run(['list'], { env: { GOAAL_SERVER: '', PATH: [bin, '/usr/bin', '/bin', dirname(process.execPath)].join(delimiter) } });
  assert.equal(code, 0, err);
  assert.ok(existsSync(join(one.home, 'used')));
});

test('agents agree on an MCP version', async t => {
  const one = goaal(t, { env: { GOAAL_APP_PORT: String(await freePort()) } });
  const mcp = agent(one.env, one.home);
  for (const [asked, answered] of [['2024-10-07', '2024-10-07'], ['2024-11-05', '2024-11-05'], ['2025-03-26', '2025-03-26'], ['2025-06-18', '2025-06-18'], ['2025-11-25', '2025-11-25'], ['1999-01-01', '2025-11-25']]) {
    mcp.send(hello(asked, asked));
    const { id, result } = await mcp.next();
    assert.equal(id, asked);
    assert.equal(result.protocolVersion, answered);
    assert.equal(result.serverInfo.name, 'goaal');
    assert.deepEqual(result.capabilities, { tools: { listChanged: true } });
  }
  assert.equal(await mcp.end(), 0);
});

test('agents get answers in order, also after the server was stopped, and none to what is no request', async t => {
  const one = goaal(t, { env: { GOAAL_APP_PORT: String(await freePort()) } });
  const mcp = agent(one.env, one.home);
  mcp.send('not a message');
  mcp.send('[{"jsonrpc":"2.0","id":9,"method":"ping"}]');
  mcp.send({ method: 'notifications/initialized' });
  for (let index = 0; index < 5; index++) mcp.send(tool(index, 'create_goal', { title: `Goal ${index}` }));
  for (let index = 0; index < 5; index++) assert.equal((await mcp.next()).id, index);
  await one.cli('stop');
  mcp.send(tool('later', 'list_goals'));
  const { id, result } = await mcp.next();
  assert.equal(id, 'later');
  assert.deepEqual(result.structuredContent.goals.map((goal: { title: string }) => goal.title), ['Goal 0', 'Goal 1', 'Goal 2', 'Goal 3', 'Goal 4']);
  mcp.send({ id: 'odd', method: 'no/such' });
  assert.equal((await mcp.next()).error.code, -32601);
  mcp.send(tool('bad', 'nope'));
  assert.equal((await mcp.next()).id, 'bad');
  // What was asked before stdin ends is still answered.
  mcp.send(tool('last', 'list_goals'));
  assert.equal(await mcp.end(), 0);
  assert.equal((await mcp.next()).id, 'last');
});
