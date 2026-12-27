// Which messages fit in a share, and when a computer has more than the relay.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fitChats, hasMore } from '../../src/models/chat-shared.ts';
import type { WireChats } from '../../src/models/chat-shared.ts';

test('two computers that keep a different number of old messages do not send back and forth', () => {
  const message = (index: number) => ({ id: `m${index}`, member: 'a', kind: 'user' as const, type: 'answer' as const, createdAt: new Date(index * 1000).toISOString(), replyTo: null, body: 'x'.repeat(100) });
  const all: WireChats = { shared: true, members: [], list: [{
    taskId: 't', title: 'T', createdAt: message(0).createdAt, status: { value: 'ready', at: message(0).createdAt, member: 'a' },
    request: { messageId: 'm0', acceptanceCriteria: ['x'], constraints: [] }, messages: Array.from({ length: 50 }, (_, index) => message(index)),
  }] };
  const more = fitChats(all, 6000).wire;
  const fewer = fitChats(all, 3000).wire;
  assert.ok(more.list[0].messages.length > fewer.list[0].messages.length);
  assert.equal(hasMore(more, fewer, 'a'), true);
  assert.equal(hasMore(fewer, more, 'b'), false);
  assert.deepEqual(fitChats(all, 10).wire.list, []);
});
