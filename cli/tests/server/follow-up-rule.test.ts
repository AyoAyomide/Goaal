// Agents are told to record follow-up work they find as subtasks, not to do it quietly or drop it.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

test('the chat protocol tells agents to add follow-up work as subtasks', async () => {
  const protocol = JSON.parse(await readFile(new URL('../../protocol/chat-protocol.json', import.meta.url), 'utf8'));
  const step = (protocol.startOrResume as string[]).find(line => line.includes('follow-up work'));
  assert.ok(step, 'startOrResume has a follow-up step');
  assert.match(step, /add_task/);
  assert.match(step, /goaal task add/);
  assert.ok((protocol.checkpointRules as string[]).some(line => /follow-up tasks you added/.test(line)), 'checkpoints list the added tasks');
});
