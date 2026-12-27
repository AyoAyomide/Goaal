// Task chats in shared goals: what is sent, how both sides merge, and what stays on each computer.
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import type { AddressInfo } from 'node:net';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chatRows, sql } from './old-goals.ts';
import type { SqlValue } from '../src/models/sqlite/database.ts';
import { createChatRepository } from '../src/models/chat-repository.ts';
import { callChatTool } from '../src/tools/chat-tools.ts';
import { fitChats, hasMore } from '../src/models/chat-shared.ts';
import type { WireChats } from '../src/models/chat-shared.ts';
import type { ChatCheckpoint, ChatThread } from '../src/models/chat-schema.ts';
import { callGoalTool } from '../src/tools/goal-tools.ts';
import { startRelay } from '../src/local/relay.ts';
import { decryptGoal, encryptGoal, parseCode } from '../src/local/share-crypto.ts';
import type { EncryptedPayload } from '../src/local/share-crypto.ts';
import { createShares } from '../src/local/share-sync.ts';
import type { ShareState } from '../src/local/share-sync.ts';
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
interface Payload { version: number; tree: GoalNode; chats?: WireChats }

const SECRET_PATH = '/Users/secret/project';

async function computer(t: TestContext, name: string) {
  const directory = await mkdtemp(join(tmpdir(), `goaal-chats-${name}-`));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const chats = createChatRepository(directory);
  let updates = 0;
  const counted: typeof fetch = (input, init) => { if (String(input).endsWith('/update')) updates++; return fetch(input, init); };
  const shares = createShares(chats.workspace, { defaultRelay: '', name: async () => name, fetch: counted });
  const chat = async <T = View>(tool: string, args: Record<string, unknown> = {}) => await callChatTool(chats, `goaal_chat_${tool}`, args) as unknown as T;
  return {
    directory, chats, shares, chat, updates: () => updates,
    goal: (tool: string, args: Record<string, unknown>) => callGoalTool(chats.workspace, tool, args) as Promise<{ tabId: string; added: GoalNode }>,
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
    sync: async () => {
      await shares.sync();
      for (const share of (await shares.status()).shares) assert.equal(share.error, null);
    },
  };
}
type Computer = Awaited<ReturnType<typeof computer>>;

async function relay(t: TestContext): Promise<string> {
  if (process.env.GOAAL_TEST_RELAY_URL) return process.env.GOAAL_TEST_RELAY_URL;
  const directory = await mkdtemp(join(tmpdir(), 'goaal-relay-'));
  const server = await startRelay({ port: 0, directory });
  t.after(async () => { server.close(); await rm(directory, { recursive: true, force: true }); });
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

const createChat = (who: Computer, taskId: string, request = 'Please write the plan.') => who.chat('create_thread', {
  taskId, userId: 'ada-login', request, acceptanceCriteria: ['Plan reviewed'],
  context: { projectRoot: SECRET_PATH, branch: 'secret-branch', baseCommit: null, workingTreeSummary: null, relatedFiles: [] },
});

// Ada shares a goal with one task that has a chat; Ben joins.
async function pair(t: TestContext, options: { chats?: boolean } = {}) {
  const url = await relay(t);
  const [ada, ben] = [await computer(t, 'Ada'), await computer(t, 'Ben')];
  const { tabId } = await ada.goal('create_goal', { title: 'Launch' });
  const { added: { id: taskId } } = await ada.goal('add_task', { tabId, title: 'Write plan' });
  const { thread } = await createChat(ada, taskId);
  const { code } = await ada.shares.share(tabId, url, options);
  const joined = await ben.shares.join(code);
  return { ada, ben, tabId, benTab: joined.tabId, taskId, code, requestId: thread.request.messageId };
}

// Talks to the relay directly, as an older Goaal or a hostile member would.
async function raw(who: Computer, code: string) {
  const { shareId, key, relay: address } = parseCode(code);
  const { auth, memberId } = (await who.shares.connections()).find(item => item.shareId === shareId)!;
  const post = async (action: string, body: object) => {
    const response = await fetch(`${address}/v2/share/${action}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Goaal ${auth}` }, body: JSON.stringify({ shareId, memberId, ...body }),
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
  const { ada, ben, taskId, requestId } = await pair(t);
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
  const before = ada.updates() + ben.updates();
  for (let round = 0; round < 3; round++) { await ada.sync(); await ben.sync(); }
  assert.equal(ada.updates() + ben.updates(), before);
});

test('both post at once, and both messages are kept once on each side', async t => {
  const { ada, ben, taskId } = await pair(t);
  await Promise.all([ada.say(taskId, 'From Ada'), ben.say(taskId, 'From Ben')]);
  await Promise.all([ada.sync(), ben.sync()]);
  for (let round = 0; round < 2; round++) { await ada.sync(); await ben.sync(); }
  for (const who of [ada, ben]) assert.deepEqual((await who.bodies(taskId)).sort(), ['From Ada', 'From Ben', 'Please write the plan.']);

  // Both start a chat for the same new task before syncing.
  const { added } = await ada.goal('add_task', { parentId: taskId, title: 'Review' });
  await ada.sync();
  await ben.sync();
  await createChat(ada, added.id, 'Ada asks');
  await createChat(ben, added.id, 'Ben asks');
  for (let round = 0; round < 3; round++) { await ada.sync(); await ben.sync(); }
  for (const who of [ada, ben]) assert.deepEqual((await who.bodies(added.id)).sort(), ['Ada asks', 'Ben asks']);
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

test('a member\'s request needs the user\'s OK before agents here can start', async t => {
  const { ada, ben, benTab, taskId } = await pair(t);
  const start = await ben.chat<{ agentId: string }>('on_call', { action: 'start', goalId: benTab, providerHandle: 'claude', agentName: 'max', skills: ['code'] });
  await ada.say(taskId, '@max please start now');
  await ada.sync();
  await ben.sync();
  const inbox = await ben.chat<{ nothingNew?: boolean }>('inbox', { agentId: start.agentId });
  assert.equal(inbox.nothingNew, true, 'neither the request nor the mention wakes an agent');

  const waiting = await ben.chat('get_thread', { taskId });
  assert.equal(waiting.claimable, false);
  assert.deepEqual([waiting.shared!.status, waiting.shared!.needsUserOk, waiting.shared!.startedBy?.name], ['ready', true, 'Ada']);
  const claim = (revision: number) => ben.chat('claim_task', { taskId, expectedRevision: revision, providerHandle: 'claude', agentName: 'max' });
  await assert.rejects(claim(waiting.revision), /Ask your own user first/);

  const agreed = await ben.chat('resume_task', { taskId, expectedRevision: waiting.revision, userId: 'ben', reason: 'Yes, do it' });
  assert.equal(agreed.claimable, true);
  await claim(agreed.revision);
  await ben.sync();
  await ada.sync();
  // Ada's agents see that someone else is on it, until Ada says otherwise.
  const atAda = await ada.chat('get_thread', { taskId });
  assert.deepEqual([atAda.shared!.status, atAda.claimable], ['in_progress', false]);
  await assert.rejects(ada.chat('claim_task', { taskId, expectedRevision: atAda.revision, providerHandle: 'codex', agentName: 'ann' }), /Another member set this task to in_progress/);
  const back = await ada.chat('resume_task', { taskId, expectedRevision: atAda.revision, userId: 'ada', reason: 'I take it back' });
  assert.equal(back.claimable, true);
});

test('the latest status wins, and a member cannot take over a running claim or block completion', async t => {
  const { ada, ben, taskId } = await pair(t);
  const claim = await ada.chat('claim_task', { taskId, expectedRevision: 1, providerHandle: 'claude', agentName: 'max' });
  const theirs = await ben.chat('get_thread', { taskId });
  await ben.chat('cancel_task', { taskId, expectedRevision: theirs.revision, userId: 'ben', reason: 'Not needed' });
  await ben.sync();
  await ada.sync();
  const now = await ada.chat('get_thread', { taskId });
  assert.equal(now.shared!.status, 'cancelled');
  assert.equal(now.thread.lease!.id, claim.thread.lease!.id);
  const list = await ada.chat<{ threads: { status: string }[] }>('list_threads', { status: 'cancelled' });
  assert.equal(list.threads.length, 1);

  await ada.chat('complete_task', {
    taskId, expectedRevision: now.revision, agentId: claim.agentId, leaseId: claim.thread.lease!.id,
    checkpoint: {
      ...claim.checkpointDraft, throughMessageId: claim.latestMessageId, summary: 'Plan done.', nextStep: null,
      checks: [{ name: 'Plan reviewed', command: null, result: 'passed', evidence: 'Read it.' }],
    },
  });
  await ada.sync();
  await ben.sync();
  assert.equal((await ben.chat('get_thread', { taskId })).shared!.status, 'done');
});

test('off: new messages stay local and leave the relay; on again: they are sent', async t => {
  const { ada, ben, tabId, benTab, taskId, code } = await pair(t);
  await assert.rejects(ben.shares.setChats(benTab, false), /Only the person who shared/);
  assert.equal((await ada.shares.setChats(tabId, false)).chats, false);
  await ada.say(taskId, 'Only for me');
  await ada.sync();
  await ben.sync();
  assert.equal((await ben.shares.status()).shares[0].chats, false);
  await ben.say(taskId, 'Ben alone');
  await ben.sync();
  await ada.sync();
  assert.deepEqual(await ben.bodies(taskId), ['Please write the plan.', 'Ben alone'], 'Ben keeps the copy already sent');
  assert.ok(!(await ada.bodies(taskId)).includes('Ben alone'));
  assert.ok(!JSON.stringify((await (await raw(ben, code)).read()).value).includes('Please write the plan.'));

  await ada.shares.setChats(tabId, true);
  await ben.sync();
  await ada.sync();
  assert.ok((await ben.bodies(taskId)).includes('Only for me'));
  assert.ok(!(await ada.bodies(taskId)).includes('Ben alone'), 'what a member wrote while chats were off stays with them');
  await ben.say(taskId, 'Ben again');
  await ben.sync();
  await ada.sync();
  assert.ok((await ada.bodies(taskId)).includes('Ben again'));
});

test('a goal can be shared without chats, and goals shared before this version start with chats off', async t => {
  const { ada, ben, tabId, taskId, code } = await pair(t, { chats: false });
  await assert.rejects(ben.chat('get_thread', { taskId }), /Chat not found/);

  // An entry written by an older version says nothing about chats.
  for (const { directory } of [ada, ben]) {
    const file = join(directory, 'shares.json');
    const state = JSON.parse(await readFile(file, 'utf8')) as ShareState;
    delete state.shares[0].chats;
    delete state.shares[0].chatsSent;
    await writeFile(file, JSON.stringify(state));
  }
  await ada.say(taskId, 'Still private');
  await ada.goal('add_task', { tabId, title: 'Edit' });
  await ada.sync();
  await ben.sync();
  assert.equal((await ada.shares.status()).shares[0].chats, false);
  assert.equal((await (await raw(ben, code)).read()).value.chats, undefined);
  await ada.shares.setChats(tabId, true);
  await ben.sync();
  assert.deepEqual(await ben.bodies(taskId), ['Please write the plan.', 'Still private']);
});

test('an older Goaal in the share drops chats when it saves, and they come back', async t => {
  const { ada, ben, benTab, taskId, code } = await pair(t);
  const old = await raw(ben, code);
  assert.equal((await old.read()).value.version, 2);
  await old.write(value => { delete value.chats; value.version = 1; value.tree.title = 'Renamed by an older Goaal'; });
  await ada.sync();
  await ben.sync();
  assert.equal((await ben.chats.workspace.read()).workspace!.tabs.find(tab => tab.id === benTab)!.tree.title, 'Renamed by an older Goaal');
  assert.equal((await old.read()).value.chats!.list[0].messages.length, 1);
  assert.deepEqual(await ada.bodies(taskId), ['Please write the plan.']);
  assert.deepEqual(await ben.bodies(taskId), ['Please write the plan.']);
});

test('a hostile member cannot pass as you, reach other goals or break the chats', async t => {
  const { ada, ben, taskId, code, requestId } = await pair(t);
  const other = await ada.goal('create_goal', { title: 'Private' });
  const { added } = await ada.goal('add_task', { tabId: other.tabId, title: 'Private task' });
  const adaId = (await ada.shares.connections())[0].memberId;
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

test('chats that can\'t be read are reported, and the goal still syncs', async t => {
  const { ada, ben, tabId, benTab, taskId } = await pair(t);
  const [{ checkpoint: good }] = sql(ada.directory, 'SELECT checkpoint FROM work WHERE goal_id = ?', tabId);
  const setCheckpoint = (value: SqlValue) => {
    sql(ada.directory, 'UPDATE work SET checkpoint = ? WHERE goal_id = ?', value, tabId);
    sql(ada.directory, 'UPDATE goal_chats SET saves = saves + 1');
  };
  setCheckpoint('{broken');
  const before = chatRows(ada.directory);
  await ada.goal('add_task', { tabId, title: 'Still syncs' });
  await ada.shares.sync();
  assert.match((await ada.shares.status()).shares[0].error!, /Could not read the work on/);
  await ben.sync();
  const tab = (await ben.chats.workspace.read()).workspace!.tabs.find(item => item.id === benTab)!;
  assert.ok(tab.tree.children!.some(node => node.title === 'Still syncs'));
  assert.equal(chatRows(ada.directory), before, 'nothing was changed');
  setCheckpoint(good);
  await ada.say(taskId, 'Fixed');
  await ada.sync();
  await ben.sync();
  assert.ok((await ben.bodies(taskId)).includes('Fixed'));
});

test('only the newest messages are sent when chats are too big, and both sides are told', async t => {
  const { ada, ben, taskId, code } = await pair(t);
  // 230 messages of 20,000 characters are more than the 4 MB that is sent.
  await ada.chats.change((await ada.shares.status()).shares[0].tabId, async threads => {
    for (let index = 0; index < 230; index++) threads[0].messages.push({
      id: `big-${index}`, clientRequestId: `big-${index}`, sequence: threads[0].messages.length + 1, author: { kind: 'user', id: 'ada-login' },
      type: 'answer', createdAt: new Date(Date.now() + index).toISOString(), replyTo: null, body: `${index} `.padEnd(20000, 'x'),
    });
  });
  await ada.sync();
  assert.equal((await ada.shares.status()).shares[0].chatsTrimmed, true);
  await ben.sync();
  const bodies = await ben.bodies(taskId);
  assert.equal(bodies[0], 'Please write the plan.');
  assert.ok(bodies.at(-1)!.startsWith('229 ') && bodies.length < 231 && bodies.length > 150);
  assert.equal((await (await raw(ben, code)).read()).value.chats!.list[0].trimmed, true);
  const before = ada.updates() + ben.updates();
  await ben.sync();
  await ada.sync();
  assert.equal(ada.updates() + ben.updates(), before);
  await ben.say(taskId, 'Got it');
  await ben.sync();
  await ada.sync();
  assert.ok((await ada.bodies(taskId)).includes('Got it'));
  assert.equal((await ada.bodies(taskId)).length, 232, 'nothing is removed here');
  const settled = ada.updates() + ben.updates();
  for (let round = 0; round < 2; round++) { await ada.sync(); await ben.sync(); }
  assert.equal(ada.updates() + ben.updates(), settled);
});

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

test('chats stay off after a member edits the goal and another member comes back online', async t => {
  const { ada, ben, tabId, benTab, taskId, code } = await pair(t);
  const cleo = await computer(t, 'Cleo');
  await cleo.shares.join(code);
  await ada.shares.setChats(tabId, false);
  await ben.sync();
  await ben.goal('add_task', { tabId: benTab, title: 'Edit by Ben' });
  await ben.sync();
  await cleo.say(taskId, 'Written while offline');
  await cleo.sync();
  await ben.sync();
  for (const who of [ben, cleo]) assert.equal((await who.shares.status()).shares[0].chats, false);
  assert.ok(!(await ben.bodies(taskId)).includes('Written while offline'));
  assert.deepEqual((await (await raw(ben, code)).read()).value.chats, { shared: false, members: [], list: [] });
  await ada.shares.setChats(tabId, true);
  await ben.sync();
  assert.equal((await ben.shares.status()).shares[0].chats, true);
});

test('chats open again when their first save was interrupted', async t => {
  const { ada, ben, benTab, taskId } = await pair(t);
  sql(ben.directory, 'DELETE FROM work WHERE goal_id = ?', benTab);
  await ada.say(taskId, 'Next');
  await ada.sync();
  await ben.sync();
  assert.deepEqual(await ben.bodies(taskId), ['Please write the plan.', 'Next']);
  assert.deepEqual(sql(ben.directory, 'SELECT count(*) AS count FROM messages'), [{ count: 2 }]);
});

test('a goal edit keeps the relay\'s chats while local chats are damaged', async t => {
  const { ada, tabId, taskId, code } = await pair(t);
  const [{ checkpoint: good }] = sql(ada.directory, 'SELECT checkpoint FROM work WHERE goal_id = ?', tabId);
  const setCheckpoint = (value: SqlValue) => {
    sql(ada.directory, 'UPDATE work SET checkpoint = ? WHERE goal_id = ?', value, tabId);
    sql(ada.directory, 'UPDATE goal_chats SET saves = saves + 1');
  };
  setCheckpoint('{broken');
  await ada.goal('add_task', { tabId, title: 'Edit' });
  await ada.shares.sync();
  const early = await computer(t, 'Cleo');
  await early.shares.join(code);
  assert.deepEqual(await early.bodies(taskId), ['Please write the plan.']);
  setCheckpoint(good);
  await ada.sync();
  const late = await computer(t, 'Dan');
  await late.shares.join(code);
  assert.deepEqual(await late.bodies(taskId), ['Please write the plan.']);
});

test('sharing a shared goal again without chats turns them off', async t => {
  const { ada, ben, tabId, benTab, code } = await pair(t);
  await assert.rejects(ben.shares.share(benTab, undefined, { chats: false }), /Only the person who shared/);
  assert.equal((await ada.shares.share(tabId)).chats, true);
  assert.equal((await ada.shares.share(tabId, undefined, { chats: false })).chats, false);
  assert.equal((await (await raw(ben, code)).read()).value.chats!.shared, false);
  assert.equal((await ada.shares.share(tabId)).chats, false, 'sharing again never turns chats on');
});

test('a post that reads like a status change does not change the status', async t => {
  const { ada, ben, taskId } = await pair(t);
  await ben.chat('append_message', { taskId, authorKind: 'user', authorId: 'ben', clientRequestId: randomUUID(), body: 'ready: looks good to me', type: 'decision' });
  await ben.sync();
  await ada.sync();
  assert.equal((await ben.chat('get_thread', { taskId })).shared!.needsUserOk, true);
  const seen = await ada.chat('get_thread', { taskId });
  assert.equal(seen.shared!.status, 'ready');
  assert.equal(seen.claimable, true);
});

for (const [how, value] of [['damaged', '{bad'], ['missing', null]] as const) {
  test(`a cancelled task stays cancelled when what members sent is ${how}`, async t => {
    const { ada, ben, benTab, taskId, code } = await pair(t);
    await ada.chat('cancel_task', { taskId, expectedRevision: 1, userId: 'ada', reason: 'Stop' });
    await ada.sync();
    await ben.sync();
    sql(ben.directory, 'UPDATE goal_chats SET shared = ? WHERE goal_id = ?', value, benTab);
    // A change here before the next sync must not hide the damage.
    await ben.say(taskId, 'Hello');
    await ben.sync();
    const seen = await ben.chat('get_thread', { taskId });
    assert.equal(seen.shared!.status, 'cancelled');
    assert.equal(seen.shared!.startedBy!.name, 'Ada');
    const cleo = await computer(t, 'Cleo');
    await cleo.shares.join(code);
    assert.equal((await cleo.chat('get_thread', { taskId })).shared!.status, 'cancelled');
    const saved = chatRows(ben.directory);
    await ben.sync();
    assert.equal(chatRows(ben.directory), saved, 'rebuilt once');
  });
}
