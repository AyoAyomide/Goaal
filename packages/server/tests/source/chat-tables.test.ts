// The tables of the work and chats, in goaal.db and in a shard: what no tool can cause by itself.
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readSettings } from '../../src/config.ts';
import type { ChatRepository } from '../../src/models/chat-repository.ts';
import { createChatRepository } from '../../src/models/chat-store.ts';
import { createShardChats } from '../../src/models/shard-chats.ts';
import { createShardRepository } from '../../src/models/shard-repository.ts';
import type { ChatTables } from '../../src/models/sqlite/chat-tables.ts';
import { openDatabase } from '../../src/models/sqlite/database.ts';
import { createShardTables } from '../../src/models/sqlite/shard-tables.ts';
import { createWorkspaceFiles } from '../../src/models/workspace-files.ts';
import { callGoalTool } from '../../src/tools/goal-tools.ts';
import { callChatTool } from '../../src/tools/chat-tools.ts';

interface Place { chats: ChatRepository; tables: () => ChatTables }

async function folder(t: TestContext): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'goaal-chat-tables-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}
const places: Record<string, (t: TestContext) => Promise<Place>> = {
  async 'goaal.db'(t) {
    const chats = createChatRepository(await folder(t));
    t.after(() => chats.workspace.close());
    return { chats, tables: () => chats.workspace.tables()!.chats };
  },
  async 'a shard'(t) {
    const database = openDatabase(join(await folder(t), 'shard_0.db'));
    t.after(() => database.close());
    const shard = createShardTables(database);
    shard.addWorkspace('w_1');
    const workspace = shard.workspace('w_1');
    const files = createWorkspaceFiles('w_1', workspace.files, { put: async () => {}, get: async () => null, delete: async () => {} }, 0);
    return { chats: createShardChats(createShardRepository(workspace, files, readSettings({}).limits), workspace.chats), tables: () => workspace.chats };
  },
};

for (const [name, open] of Object.entries(places)) {
  const setUp = async (t: TestContext) => {
    const { chats, tables } = await open(t);
    const { tabId, rootId } = await callGoalTool(chats.workspace, 'create_goal', { title: 'Goal' }) as { tabId: string; rootId: string };
    await callChatTool(chats, 'goaal_chat_create_thread', { taskId: rootId, userId: 'sam', request: 'Work.', acceptanceCriteria: ['Done'] });
    return { chats, tables: tables(), tabId, rootId };
  };

  test(`${name}: a save of the work made from an older read changes nothing`, async t => {
    const { tables, tabId } = await setUp(t);
    const old = tables.read(tabId);
    const stale = structuredClone(old);
    old.threads[0].title = 'First';
    tables.save(old);
    stale.threads[0].title = 'Second';
    assert.throws(() => tables.save(stale), /changed by another Goaal process/);
    assert.equal(tables.read(tabId).threads[0].title, 'First');
  });

  test(`${name}: reads a history with thousands of messages, whole and in part`, async t => {
    const { tables, tabId } = await setUp(t);
    const chats = tables.read(tabId);
    const { messages } = chats.threads[0];
    for (let index = 0; index < 6000; index++) {
      messages.push({ id: `msg_${index}`, clientRequestId: `r${index}`, sequence: index + 2, author: { kind: 'user', id: 'sam' }, type: 'progress', createdAt: new Date(Date.now() + index).toISOString(), replyTo: index ? null : messages[0].id, body: `Post ${index}` });
    }
    tables.save(chats);
    const all = tables.page(tabId, { newest: 1_000_000 });
    assert.deepEqual(all.threads[0].messages, messages);
    const part = tables.page(tabId, { newest: 5500 });
    // The request too, which says who started the chat.
    assert.deepEqual([part.more, part.threads[0].messages.length, part.totals.get(chats.threads[0].taskId)], [true, 5501, 6001]);
  });
}
