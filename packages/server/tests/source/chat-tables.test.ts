// Saving the work on a task: a save made from an older read is refused as a whole.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createChatRepository } from '../../src/models/chat-repository.ts';
import { callGoalTool } from '../../src/tools/goal-tools.ts';
import { callChatTool } from '../../src/tools/chat-tools.ts';

test('a save of the work made from an older read changes nothing', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'goaal-chat-tables-'));
  const chats = createChatRepository(directory);
  t.after(async () => { chats.workspace.close(); await rm(directory, { recursive: true, force: true }); });
  const { tabId, rootId } = await callGoalTool(chats.workspace, 'create_goal', { title: 'Goal' }) as { tabId: string; rootId: string };
  await callChatTool(chats, 'goaal_chat_create_thread', { taskId: rootId, userId: 'sam', request: 'Work.', acceptanceCriteria: ['Done'] });
  const tables = chats.workspace.tables()!.chats;
  const old = tables.read(tabId);
  const stale = structuredClone(old);
  old.threads[0].title = 'First';
  tables.save(old);
  stale.threads[0].title = 'Second';
  assert.throws(() => tables.save(stale), /changed by another Goaal process/);
  assert.equal(tables.read(tabId).threads[0].title, 'First');
});
