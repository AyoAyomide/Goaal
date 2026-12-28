import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { goaal } from './program.ts';
import { copyFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

interface StreamEvent {
  type: string;
  id: string;
  file?: string;
  files?: string[];
  goalId?: string;
  change?: string;
  reason?: string;
  token?: unknown;
  content?: unknown;
}

async function fixture(t: TestContext) {
  const one = goaal(t, { name: 'events' });
  return { ...one, start: one.url, url: await one.url() };
}

async function listen(t: TestContext, url: string, cursor?: string) {
  const controller = new AbortController();
  const response = await fetch(`${url}/api/events`, {
    headers: cursor ? { 'Last-Event-ID': cursor } : {},
    signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]),
  });
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type') ?? '', /text\/event-stream/);
  t.after(() => controller.abort());
  const body = response.body!;
  async function* parse(): AsyncGenerator<StreamEvent> {
    const decoder = new TextDecoder();
    let buffer = '';
    for await (const chunk of body) {
      buffer += decoder.decode(chunk, { stream: true });
      let end: number;
      while ((end = buffer.indexOf('\n\n')) >= 0) {
        const frame = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        const data = frame.split('\n').find(line => line.startsWith('data: '));
        if (data) yield JSON.parse(data.slice(6)) as StreamEvent;
      }
    }
  }
  const iterator = parse();
  return {
    close: () => controller.abort(),
    async next(type: string, file?: string): Promise<StreamEvent> {
      for (;;) {
        const { value, done } = await iterator.next();
        assert.equal(done, false, 'Stream ended before the expected event');
        if (value.type === type && (!file || value.file === file)) return value;
      }
    },
  };
}

test('ticks reach multiple listeners for CLI saves, chat writes, claims, and deletion', async t => {
  const state = await fixture(t);
  const a = await listen(t, state.url);
  const b = await listen(t, state.url);
  assert.deepEqual((await a.next('ready')).files, ['workspace.json', 'task-status.json', 'messages.jsonl']);
  await b.next('ready');
  const goal = await state.cli('goal', 'create', 'Event goal');
  const first = await a.next('tick', 'workspace.json');
  assert.equal(first.change, 'created');
  assert.equal((await b.next('tick', 'workspace.json')).id, first.id);
  assert.equal(first.token, undefined);
  assert.equal(first.content, undefined);

  await state.cli('chat', 'create', goal.rootId,
    '--request', 'Verify chat events.', '--accept', 'A tick is emitted.');
  // Ticks about chats name the goal.
  const created = await a.next('tick', 'task-status.json');
  assert.deepEqual([created.change, created.goalId], ['created', goal.tabId]);
  await state.cli('chat', 'send', goal.rootId, '--text', 'Hello');
  // The first message may still be announced as a new file.
  let said = await a.next('tick', 'messages.jsonl');
  if (said.change === 'created') said = await a.next('tick', 'messages.jsonl');
  assert.deepEqual([said.change, said.goalId], ['updated', goal.tabId]);
  await state.cli('task', 'start', goal.rootId, '--provider', 'claude', '--name', 'max');
  assert.equal((await a.next('tick', 'task-status.json')).change, 'updated');
  await state.cli('goal', 'create', 'Another goal');
  await state.cli('goal', 'close', goal.tabId);
  assert.equal((await a.next('tick', 'task-status.json')).change, 'deleted');

  assert.equal((await fetch(`${state.url}/api/events`, { method: 'POST' })).status, 405);
  assert.equal((await fetch(`${state.url}/api/events`, { headers: { Origin: 'https://untrusted.example' } })).status, 403);
});

test('reconnection replays missed ticks and a restarted server asks listeners to reread state', async t => {
  const state = await fixture(t);
  const a = await listen(t, state.url);
  const cursor = (await a.next('ready')).id;
  await state.tool('create_goal', { title: 'A change' });
  const tick = await a.next('tick', 'workspace.json');
  const resumed = await listen(t, state.url, cursor);
  assert.equal((await resumed.next('tick')).id, tick.id);
  a.close();
  resumed.close();
  await state.stop();
  const fresh = await listen(t, await state.start(), tick.id);
  assert.equal((await fresh.next('reset')).reason, 'history_unavailable');
});

test('goaal events --once prints JSON and exits on a file tick', async t => {
  const state = await fixture(t);
  const child = state.spawn(['events', '--once']);
  child.stdin.end();
  t.after(() => { if (child.exitCode === null) child.kill(); });
  let stdout = '';
  let stderr = '';
  child.stderr.on('data', chunk => { stderr += chunk; });
  const exited = once(child, 'exit', { signal: AbortSignal.timeout(15000) });
  await new Promise<void>((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error(`CLI listener did not connect: ${stderr}`)), 5000);
    child.stdout.on('data', chunk => {
      stdout += chunk;
      if (stdout.includes('"type":"ready"')) { clearTimeout(timeout); resolve(); }
    });
    child.once('error', reject);
  });
  await state.tool('create_goal', { title: 'A change' });
  const [code] = await exited;
  assert.equal(code, 0, stderr);
  const messages = stdout.trim().split('\n').map(line => JSON.parse(line) as StreamEvent);
  assert.equal(messages[0].type, 'ready');
  assert.equal(messages.at(-1)!.type, 'tick');
  assert.equal(messages.at(-1)!.file, 'workspace.json');
  await state.stop();
  await assert.rejects(state.cli('events', '--once'), /not running/);
});

test('a backup that is copied back while Goaal runs reaches listeners, without another question', async t => {
  const state = await fixture(t);
  const goal = await state.tool('create_goal', { title: 'As it was' });
  await state.tool('create_goal', { title: 'Another' });
  const saved = await state.read();
  await state.tool('close_goal', { tabId: goal.tabId });
  // The goals as they were are in a backup, because something was deleted.
  const folder = join(state.directory, 'backups');
  const backup = (await readdir(folder)).find(name => name.endsWith('.json'))!;
  const listener = await listen(t, state.url);
  await listener.next('ready');
  await copyFile(join(folder, backup), join(state.directory, 'workspace.json'));
  await listener.next('tick', 'workspace.json');
  assert.deepEqual((await state.read()).workspace, saved.workspace);
  // One that can't be read is reported, and changes nothing.
  await writeFile(join(state.directory, 'workspace.json'), '{}');
  assert.equal((await listener.next('reset')).reason, 'file_unreadable');
  await assert.rejects(state.tool('list_goals'), /Invalid workspace file/);
});
