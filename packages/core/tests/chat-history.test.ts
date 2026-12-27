// GET /api/chats: the read-only chat history the web app shows for one goal.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { once } from 'node:events';
import { createAppHandler, type AppHandler } from '../src/local/app-server.ts';
import { createChatRepository } from '../src/models/chat-repository.ts';
import { callChatTool } from '../src/tools/chat-tools.ts';
import { callGoalTool } from '../src/tools/goal-tools.ts';
import { createPairing } from '../src/local/pairing.ts';
import { createSettings } from '../src/local/settings.ts';
import type { ChatHistory, GoalNode } from '../src/shared/types.ts';

const SITE = 'https://goals.example';

async function fixture(t: TestContext) {
  const directory = await mkdtemp(join(tmpdir(), 'goaal-chat-history-'));
  await createSettings(directory).write({ hostedUrl: `${SITE}/` });
  const repository = createChatRepository(directory);
  let handler!: AppHandler;
  const server = createServer((req, res) => handler(req, res));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;
  handler = createAppHandler({ directory, port });
  t.after(async () => { server.closeAllConnections(); server.close(); await rm(directory, { recursive: true, force: true }); });

  const goal = async (title: string) => (await callGoalTool(repository.workspace, 'create_goal', { title }) as { tabId: string }).tabId;
  const chat = async (tabId: string, title: string) => {
    const { added } = await callGoalTool(repository.workspace, 'add_task', { tabId, title }) as { added: GoalNode };
    await callChatTool(repository, 'goaal_chat_create_thread', { taskId: added.id, userId: 'sam', request: `Please do ${title}`, acceptanceCriteria: ['Done'] });
    return added.id;
  };
  const get = (query: string, init: RequestInit = {}) => fetch(`http://127.0.0.1:${port}/api/chats${query}`, init);
  return { directory, repository, goal, chat, get };
}

test('a goal gets only its own chats, newest first, without lease IDs or local paths', async t => {
  const f = await fixture(t);
  const [first, other, empty] = [await f.goal('First'), await f.goal('Other'), await f.goal('Empty')];
  const older = await f.chat(first, 'Older task');
  await new Promise(resolve => setTimeout(resolve, 5));
  const newer = await f.chat(first, 'Newer task');
  await f.chat(other, 'Other task');
  await callChatTool(f.repository, 'goaal_chat_claim_task', { taskId: newer, expectedRevision: 1, providerHandle: 'claude', agentName: 'max' });

  const response = await f.get(`?goalId=${first}`);
  assert.equal(response.status, 200);
  const history = await response.json() as ChatHistory;
  // Grows with each message and each change of state, so the web app knows when to redraw.
  const { revision } = history;
  await callChatTool(f.repository, 'goaal_chat_append_message', { taskId: older, authorKind: 'user', authorId: 'sam', clientRequestId: 'one', body: 'Any news?' });
  assert.ok((await (await f.get(`?goalId=${first}`)).json() as ChatHistory).revision > revision);
  assert.deepEqual(history.threads.map(thread => thread.taskId), [newer, older]);
  assert.equal(history.threads[0].status, 'in_progress');
  assert.deepEqual(Object.keys(history.threads[0]).sort(), ['agents', 'id', 'messages', 'missingSkills', 'needs', 'status', 'taskId', 'title', 'updatedAt']);
  assert.deepEqual(Object.keys(history.threads[0].messages[0]).sort(), ['author', 'body', 'createdAt', 'id', 'replies', 'replyTo', 'type']);
  assert.equal(history.threads[0].messages[0].body, 'Please do Newer task');
  assert.equal(history.threads[0].messages[0].replyTo, null);
  assert.ok(!JSON.stringify(history).includes(f.directory));

  assert.deepEqual((await (await f.get(`?goalId=${empty}`)).json() as ChatHistory).threads, []);
});

test('chat history takes no edits, needs a goal, and is refused to unpaired sites', async t => {
  const f = await fixture(t);
  assert.equal((await f.get('')).status, 400);
  assert.deepEqual((await (await f.get('?goalId=..%2F..')).json() as ChatHistory).threads, []);
  // The only POST sends a task back from Review (task-review.test.ts).
  assert.equal((await f.get('', { method: 'POST' })).status, 415);
  assert.equal((await f.get('', { method: 'POST', headers: { Origin: 'https://evil.example' } })).status, 403);
  assert.equal((await f.get('', { method: 'POST', headers: { Origin: SITE } })).status, 401);
  for (const method of ['PUT', 'DELETE']) assert.equal((await f.get('?goalId=x', { method })).status, 405, method);
  assert.equal((await f.get('?goalId=x', { headers: { Origin: 'https://evil.example' } })).status, 403);
  assert.equal((await f.get('?goalId=x', { headers: { Origin: SITE } })).status, 401);

  const pairing = createPairing(f.directory);
  const token = await pairing.redeem((await pairing.createCode()).code, SITE);
  assert.equal((await f.get('?goalId=x', { headers: { Origin: SITE, Authorization: `Bearer ${token}` } })).status, 200);
});

test('each message says which earlier message it replies to', async t => {
  const f = await fixture(t);
  const tabId = await f.goal('Replies');
  const taskId = await f.chat(tabId, 'Talk');
  const read = async () => ((await (await f.get(`?goalId=${tabId}`)).json()) as ChatHistory).threads[0].messages;
  const [request] = await read();
  await callChatTool(f.repository, 'goaal_chat_append_message', { taskId, authorKind: 'user', authorId: 'sam', clientRequestId: 'reply', replyTo: request.id, body: 'More detail' });
  const messages = await read();
  assert.equal(messages[0].replyTo, null);
  assert.equal(messages.at(-1)!.replyTo, request.id);
  assert.equal(messages.at(-1)!.body, 'More detail');
});
