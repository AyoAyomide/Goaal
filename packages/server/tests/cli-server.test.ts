// How the goaal command finds, starts and asks the server, for commands and for agents.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { goaal, PROGRAM } from './program.ts';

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
