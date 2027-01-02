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
  taskId?: string;
  shortId?: string | null;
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

test('typed task completion, review, send-back, handoff events and goaal wait wake listeners', async t => {
  const state = await fixture(t);
  const stream = await listen(t, state.url);
  await stream.next('ready');

  const goal = await state.cli<{ tabId: string; rootId: string }>('goal', 'create', 'Notify goal');
  await state.cli('goal', 'review', goal.tabId, '--on');
  const { added: taskA } = await state.cli<{ added: { id: string; shortId: string } }>('task', 'add', 'Build API', '--parent', goal.rootId);
  const { added: taskB } = await state.cli<{ added: { id: string; shortId: string } }>('task', 'add', 'Write docs', '--parent', goal.rootId);

  // Start -> handoff emits task.handed_off
  await state.cli('task', 'start', taskA.shortId, '--provider', 'claude-code', '--name', 'Max');
  await state.cli('task', 'handoff', taskA.shortId, '--summary', 'Halfway', '--next', 'Finish API', '--to', 'Zoe');
  const handedOff = await stream.next('task.handed_off');
  assert.equal(handedOff.taskId, taskA.id);

  // A chat on that task is no second hand-off. The next one is.
  const { added: taskC } = await state.cli<{ added: { id: string; shortId: string } }>('task', 'add', 'Talk', '--parent', goal.rootId);
  const handOff = async (taskId: string) => {
    await state.cli('task', 'start', taskId, '--provider', 'claude-code', '--name', 'Max');
    await state.cli('task', 'handoff', taskId, '--summary', 'Begun', '--next', 'Write more');
    return (await stream.next('task.handed_off')).taskId;
  };
  assert.equal(await handOff(taskC.shortId), taskC.id);
  await state.cli('chat', 'create', taskC.shortId, '--request', 'Any news?', '--accept', 'An answer.');
  await stream.next('tick', 'messages.jsonl');
  assert.equal(await handOff(taskB.shortId), taskB.id);
  assert.equal(await handOff(taskC.shortId), taskC.id);
  await state.cli('task', 'toggle', taskC.shortId, '--done');

  // Start -> finish in a review goal emits task.review; sending back emits task.sent_back
  await state.cli('task', 'start', taskA.shortId, '--provider', 'claude-code', '--name', 'Zoe');
  const waitReview = state.run(['wait', taskA.shortId, '--state', 'review', '--timeout', '15']);
  await new Promise(resolve => setTimeout(resolve, 250));
  await state.cli('task', 'finish', taskA.shortId, '--summary', 'API ready');
  const reviewed = await stream.next('task.review');
  assert.equal(reviewed.taskId, taskA.id);
  const waitReviewRes = await waitReview;
  assert.equal(waitReviewRes.code, 0, waitReviewRes.err);
  assert.equal(JSON.parse(waitReviewRes.out).state, 'review');

  await state.cli('task', 'review', taskA.shortId, '--back', '--reason', 'Add edge case');
  const sentBack = await stream.next('task.sent_back');
  assert.equal(sentBack.taskId, taskA.id);

  // Completing taskB (after turning review off) wakes `goaal wait` and `goaal events --type task.completed --once`
  await state.cli('goal', 'review', goal.tabId, '--off');
  const waitComplete = state.run(['wait', taskB.shortId, '--timeout', '15']);
  const filteredEvent = state.run(['events', '--type', 'task.completed', '--once']);
  await new Promise(resolve => setTimeout(resolve, 250));
  await state.cli('task', 'finish', taskB.shortId, '--summary', 'Docs done');
  const completed = await stream.next('task.completed');
  assert.equal(completed.taskId, taskB.id);

  const waitCompleteRes = await waitComplete;
  assert.equal(waitCompleteRes.code, 0, waitCompleteRes.err);
  const waited = JSON.parse(waitCompleteRes.out);
  assert.deepEqual([waited.taskId, waited.state, waited.summary], [taskB.id, 'complete', 'Docs done']);

  const filteredRes = await filteredEvent;
  assert.equal(filteredRes.code, 0, filteredRes.err);
  assert.equal(JSON.parse(filteredRes.out.trim()).type, 'task.completed');

  // Calling `goaal wait` on an already-complete task returns immediately
  const instant = await state.run(['wait', taskB.shortId, '--timeout', '5']);
  assert.equal(instant.code, 0, instant.err);
  assert.equal(JSON.parse(instant.out).state, 'complete');
});
