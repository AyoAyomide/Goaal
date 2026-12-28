import { test } from 'node:test';
import assert from 'node:assert/strict';
import { relativeTime, ago, orList, replyCounts, onCallDetail } from '../../src/chat-posts.ts';
import type { ChatHistoryThread, ChatOnCall } from '../../../server/src/shared/types.ts';

const now = Date.parse('2026-06-15T12:00:00Z');
const before = (seconds: number): string => new Date(now - seconds * 1000).toISOString();

test('relativeTime gives now, minutes, hours, days, then a short date', () => {
  assert.equal(relativeTime(before(30), now), 'now');
  assert.equal(relativeTime(before(5 * 60), now), '5m');
  assert.equal(relativeTime(before(3 * 3600), now), '3h');
  assert.equal(relativeTime(before(2 * 86400), now), '2d');
  // A time in the future counts as now.
  assert.equal(relativeTime(before(-600), now), 'now');
  const sameYear = relativeTime(before(30 * 86400), now);
  assert.doesNotMatch(sameYear, /2026/);
  assert.match(relativeTime('2024-03-01T00:00:00Z', now), /2024/);
});

test('relativeTime and ago say now for a bad date, not Invalid Date or NaN', () => {
  for (const bad of ['', 'not a date', '2026-13-45']) {
    assert.equal(relativeTime(bad, now), 'now');
    assert.equal(ago(bad, now), 'just now');
  }
});

test('ago gives just now, minutes, hours and days', () => {
  assert.equal(ago(before(10), now), 'just now');
  assert.equal(ago(before(3 * 60), now), '3 min ago');
  assert.equal(ago(before(2 * 3600), now), '2 h ago');
  assert.equal(ago(before(86400), now), '1 day ago');
  assert.equal(ago(before(3 * 86400), now), '3 days ago');
});

test('orList joins words with commas and a final or', () => {
  assert.equal(orList([]), '');
  assert.equal(orList(['a']), 'a');
  assert.equal(orList(['a', 'b']), 'a or b');
  assert.equal(orList(['a', 'b', 'c']), 'a, b or c');
});

test('replyCounts counts direct replies per message', () => {
  const message = (id: string, replyTo?: string) => ({ id, replyTo, author: { kind: 'user', id: 'user' }, createdAt: before(0) });
  const thread = { messages: [message('m1'), message('m2', 'm1'), message('m3', 'm1'), message('m4', 'm2')] } as unknown as ChatHistoryThread;
  const counts = replyCounts(thread);
  assert.equal(counts.get('m1'), 2);
  assert.equal(counts.get('m2'), 1);
  assert.equal(counts.has('m3'), false);
});

test('onCallDetail shows the interval and the last check, or stale', () => {
  const entry = (extra: Partial<ChatOnCall>): ChatOnCall => ({
    agentId: 'claude:ada', provider: 'claude', name: 'ada', skills: [], intervalMinutes: 15, wakeMethod: null,
    startedAt: before(3600), lastCheckAt: before(3 * 60), endsAt: before(-3600), stale: false, ...extra,
  });
  assert.equal(onCallDetail(entry({}), now), 'every 15 min, checked 3 min ago');
  assert.equal(onCallDetail(entry({ intervalMinutes: 60 }), now), 'every hour, checked 3 min ago');
  assert.equal(onCallDetail(entry({ intervalMinutes: 120 }), now), 'every 2 hours, checked 3 min ago');
  assert.equal(onCallDetail(entry({ intervalMinutes: 90 }), now), 'every 90 min, checked 3 min ago');
  assert.equal(onCallDetail(entry({ lastCheckAt: null }), now), 'every 15 min, not checked yet');
  assert.equal(onCallDetail(entry({ intervalMinutes: 0 }), now), 'checked 3 min ago');
  assert.equal(onCallDetail(entry({ stale: true }), now), 'stale');
});
