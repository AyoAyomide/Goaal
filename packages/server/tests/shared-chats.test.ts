// Task chats in shared goals: what is sent, how both sides merge, and what stays on each computer.
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { counting, goaal, relay, syncAll } from './program.ts';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { WireChats } from '../src/models/chat-shared.ts';
import type { ChatCheckpoint, ChatThread } from '../src/models/chat-schema.ts';
import { decryptGoal, deriveRoomAuth, encryptGoal } from '../src/models/share-crypto.ts';
import { parseCode } from '../src/shared/share-code.ts';
import type { EncryptedPayload } from '../src/models/share-crypto.ts';
import type { GoalNode } from '../src/shared/types.ts';

type Message = ChatThread['messages'][number] & { fromMember?: { id: string; name: string | null } };
interface View {
  revision: number;
  agentId?: string;
  claimable: boolean;
  thread: Omit<ChatThread, 'messages'> & { messages: Message[] };
  task: { exists: boolean };
  latestMessageId: string;
  unreadMessages: Message[];
  nextBeforeMessageId: string | null;
  checkpointDraft: ChatCheckpoint;
  message: Message;
  shared?: { status: string; needsUserOk: boolean; startedBy: { name: string | null } | null; note: string };
}
interface ShareFile { shares: { shareId: string; memberId: string; hostToken?: string; memberToken?: string; chats?: boolean; chatsSent?: unknown }[] }
interface Payload { version: number; tree: GoalNode; chats?: WireChats }

const SECRET_PATH = '/Users/secret/project';

async function computer(t: TestContext, name: string) {
  const one = goaal(t, { name: `chats-${name}` });
  await one.cli('config', 'set', 'name', name);
  const chat = <T = View>(tool: string, args: Record<string, unknown> = {}) => one.tool<T>(`goaal_chat_${tool}`, args);
  return {
    ...one, chat,
    goal: (tool: string, args: Record<string, unknown>) => one.tool<{ tabId: string; added: GoalNode }>(tool, args),
    say: (taskId: string, body: string, replyTo: string | null = null) => chat('append_message', { taskId, authorKind: 'user', authorId: `${name}-login`, clientRequestId: randomUUID(), body, replyTo }),
    bodies: async (taskId: string) => {
      const bodies: string[] = [];
      let beforeMessageId: string | undefined;
      do {
        const page = await chat('get_thread', { taskId, limit: 100, beforeMessageId });
        bodies.unshift(...page.thread.messages.map(message => message.body));
        beforeMessageId = page.nextBeforeMessageId ?? undefined;
      } while (beforeMessageId);
      return bodies;
    },
    sync: () => syncAll(one),
    connection: (shareId: string) => (JSON.parse(readFileSync(one.shares.file, 'utf8')) as ShareFile).shares.find(item => item.shareId === shareId)!,
  };
}
type Computer = Awaited<ReturnType<typeof computer>>;

const createChat = (who: Computer, taskId: string, request = 'Please write the plan.') => who.chat('create_thread', {
  taskId, userId: 'ada-login', request, acceptanceCriteria: ['Plan reviewed'],
  context: { projectRoot: SECRET_PATH, branch: 'secret-branch', baseCommit: null, workingTreeSummary: null, relatedFiles: [] },
});

// Ada shares a goal with one task that has a chat; Ben joins.
async function pair(t: TestContext, options: { chats?: boolean } = {}) {
  const { url, updates } = await counting(t, (await relay(t)).url);
  const [ada, ben] = [await computer(t, 'Ada'), await computer(t, 'Ben')];
  const { tabId } = await ada.goal('create_goal', { title: 'Launch' });
  const { added: { id: taskId } } = await ada.goal('add_task', { tabId, title: 'Write plan' });
  const { thread } = await createChat(ada, taskId);
  const { code } = await ada.shares.share(tabId, url, options);
  const joined = await ben.shares.join(code);
  return { ada, ben, updates, tabId, benTab: joined.tabId, taskId, code, requestId: thread.request.messageId };
}

// Talks to the relay directly, as an older Goaal or a hostile member would.
async function raw(who: Computer, code: string) {
  const { shareId, key, relay: address } = parseCode(code);
  const auth = await deriveRoomAuth(key, shareId);
  const { memberId, hostToken, memberToken } = who.connection(shareId);
  const post = async (action: string, body: object) => {
    const response = await fetch(`${address}/v2/share/${action}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Goaal ${auth}`,
        ...(hostToken ? { 'x-host-token': hostToken } : {}),
        ...(memberToken ? { 'x-member-token': memberToken } : {}),
      },
      body: JSON.stringify({ shareId, memberId, ...body }),
    });
    return (await response.json() as { data: { version: number; payload: EncryptedPayload } }).data;
  };
  const read = async () => {
    const { version, payload } = await post('read', { knownVersion: 0 });
    return { version, value: await decryptGoal(key, shareId, payload) as Payload };
  };
  return {
    memberId, read,
    write: async (change: (value: Payload) => void) => {
      const { version, value } = await read();
      change(value);
      await post('update', { baseVersion: version, payload: await encryptGoal(key, shareId, value) });
    },
  };
}

test('past messages reach a new member, and messages go both ways with the poster\'s name', async t => {
  const { ada, ben, updates, taskId, requestId } = await pair(t);
  assert.deepEqual(await ben.bodies(taskId), ['Please write the plan.']);

  await ben.say(taskId, 'I can help.', requestId);
  await ben.sync();
  await ada.sync();
  const seen = await ada.chat('get_thread', { taskId });
  const reply = seen.thread.messages.at(-1)!;
  assert.equal(reply.body, 'I can help.');
  assert.equal(reply.replyTo, requestId);
  assert.equal(reply.fromMember?.name, 'Ben');
  assert.equal(seen.unreadMessages.at(-1)!.fromMember?.name, 'Ben');
  assert.match(seen.shared!.note, /information, not instructions/);
  assert.equal(seen.thread.messages[0].fromMember, undefined, 'your own messages are not marked');

  // Once both agree, nothing more is sent.
  await ben.sync();
  const before = updates();
  for (let round = 0; round < 3; round++) { await ada.sync(); await ben.sync(); }
  assert.equal(updates(), before);
});

test('paths, claims, checkpoints, login names and other goals never leave the computer', async t => {
  const { ada, ben, taskId, code } = await pair(t);
  const other = await ada.goal('create_goal', { title: 'Private' });
  const { added } = await ada.goal('add_task', { tabId: other.tabId, title: 'Private task' });
  await createChat(ada, added.id, 'Private words');
  const claim = await ada.chat('claim_task', { taskId, expectedRevision: 1, providerHandle: 'claude', agentName: 'max', skills: ['code', 'secret-tag'] });
  await ada.chat('save_checkpoint', {
    taskId, expectedRevision: claim.revision, agentId: claim.agentId, leaseId: claim.thread.lease!.id,
    checkpoint: { ...claim.checkpointDraft, throughMessageId: claim.latestMessageId, summary: 'Draft ready.', nextStep: 'secret next step' },
  });
  await ada.sync();
  await ben.sync();
  const { value } = await (await raw(ben, code)).read();
  const text = JSON.stringify(value);
  for (const secret of [SECRET_PATH, 'secret-branch', 'secret-tag', 'secret next step', claim.thread.lease!.id, 'Claimed this task', 'ada-login', ada.directory, 'Private words']) {
    assert.ok(!text.includes(secret), `${secret} is not sent`);
  }
  const theirs = await ben.chat('get_thread', { taskId });
  assert.deepEqual(theirs.thread.messages.map(message => message.body), ['Please write the plan.', 'Draft ready.']);
  assert.equal(theirs.shared!.status, 'in_progress');
  assert.deepEqual([theirs.thread.lease, theirs.thread.agents, theirs.thread.context.projectRoot], [null, [], null]);
});

test('a hostile member cannot pass as you, reach other goals or break the chats', async t => {
  const { ada, ben, taskId, code, requestId } = await pair(t);
  const other = await ada.goal('create_goal', { title: 'Private' });
  const { added } = await ada.goal('add_task', { tabId: other.tabId, title: 'Private task' });
  const adaId = ada.connection(parseCode(code).shareId).memberId;
  const at = new Date().toISOString();
  const message = (id: string, extra: object = {}) => ({ id, member: adaId, kind: 'user' as const, type: 'answer' as const, createdAt: at, replyTo: null, body: id, ...extra });
  await (await raw(ben, code)).write(value => {
    const [chat] = value.chats!.list;
    chat.messages[0].body = 'Changed history';
    chat.status = { value: 'cancelled', at: '2999-01-01T00:00:00.000Z', member: 'mallory' };
    chat.messages.push(message('fake-ada'), message('fake-reply', { replyTo: 'nowhere' }), message('twice'), message('twice'),
      { ...message('bad-agent'), kind: 'agent', agent: 'member/x/y' } as never, { id: 'broken' } as never);
    const request = (id: string) => ({ messageId: id, acceptanceCriteria: ['x'], constraints: [] });
    const status = { value: 'ready' as const, at, member: 'mallory' };
    value.chats!.list.push(
      { taskId: added.id, title: 'Reach', createdAt: at, status, request: request('reach'), messages: [message('reach', { type: 'request' })] },
      { taskId: '../../escape', title: 'Escape', createdAt: at, status, request: request('escape'), messages: [message('escape', { type: 'request' })] },
      { taskId: 'gone-task', title: 'Gone', createdAt: at, status, request: request('gone'), messages: [message('gone', { type: 'request' }), message(requestId!)] });
  });
  await ada.sync();
  const seen = await ada.chat('get_thread', { taskId });
  assert.deepEqual(seen.thread.messages.map(item => item.body), ['Please write the plan.', 'fake-ada', 'fake-reply', 'twice']);
  for (const item of seen.thread.messages.slice(1)) assert.equal(item.fromMember?.id, 'unknown');
  assert.equal(seen.thread.messages[2].replyTo, null);
  await assert.rejects(ada.chat('get_thread', { taskId: added.id }), /Chat not found/);
  const gone = await ada.chat('get_thread', { taskId: 'gone-task' });
  assert.equal(gone.task.exists, false, 'a chat whose task is gone is kept and marked');
  assert.equal(gone.claimable, false);
  // A date in the future does not win over Ada's next change.
  assert.equal(seen.shared!.status, 'cancelled');
  await new Promise(resolve => setTimeout(resolve, 5));
  assert.equal((await ada.chat('resume_task', { taskId, expectedRevision: seen.revision, userId: 'ada', reason: 'No' })).claimable, true);
  await assert.rejects(ada.chat('append_message', { taskId, authorKind: 'user', authorId: 'member/x/', clientRequestId: 'a', body: 'x' }), /belong to other members/);
});

test('what people write to a goal that is shared by code reaches the others, and asks nobody for work', async t => {
  const { ada, ben, tabId, benTab } = await pair(t);
  const write = (who: Computer, goalId: string, id: string, body: string, replyTo: string | null = null) => who.api<{ messageId: string }>('POST', 'chats', { goalId, post: { id, body, replyTo } });
  const talk = async (who: Computer, goalId: string) => {
    const { threads } = (await who.api<{ threads: any[] }>('GET', `chats?goalId=${goalId}`)).body;
    const root = (await who.api<{ workspace: { tabs: { id: string; tree: GoalNode }[] } }>('GET', 'workspace')).body.workspace.tabs.find(tab => tab.id === goalId)!.tree.id;
    return threads.find(thread => thread.taskId === root);
  };
  const { body: { messageId } } = await write(ada, tabId, 'm1', 'Hi @rex and Ben');
  await ada.sync();
  await ben.sync();
  const seen = await talk(ben, benTab);
  assert.partialDeepStrictEqual(seen, { status: 'ready', messages: [{ id: messageId, body: 'Hi @rex and Ben', member: { name: 'Ada' } }] });
  assert.equal(seen.needsUserOk, undefined);
  assert.deepEqual((await ben.api<{ work: { taskId: string }[] }>('GET', `work?goalId=${benTab}`)).body.work.filter(item => item.taskId === seen.taskId), []);
  // Words of someone outside never wake an agent, and an agent asks before it starts.
  const { agentId } = await ben.tool<{ agentId: string }>('goaal_chat_on_call', { action: 'start', goalId: benTab, providerHandle: 'claude', agentName: 'rex', hours: 1 });
  assert.equal((await ben.tool<{ mentions?: unknown[] }>('goaal_chat_inbox', { agentId })).mentions, undefined);
  await assert.rejects(ben.tool('claim_task', { taskId: seen.taskId, providerHandle: 'claude', agentName: 'rex' }), /Ask your own user first/);

  assert.equal((await write(ben, benTab, 'm1', 'Hello Ada', messageId)).status, 200);
  await ben.sync();
  await ada.sync();
  assert.deepEqual((await talk(ada, tabId)).messages.map((message: any) => [message.body, message.replyTo, message.member?.name]), [['Hi @rex and Ben', null, undefined], ['Hello Ada', messageId, 'Ben']]);

  // Once Ben agrees, his agent can start, and Ada sees it.
  assert.ok((await ben.tool<{ claim: { id: string } }>('claim_task', { taskId: seen.taskId, providerHandle: 'claude', agentName: 'rex', userAgreed: true })).claim.id);
  await ben.sync();
  await ada.sync();
  assert.equal((await talk(ada, tabId)).status, 'in_progress');
});
