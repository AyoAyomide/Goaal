import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { goaal } from './program.ts';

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
