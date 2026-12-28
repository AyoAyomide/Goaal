// Chats in the database: several agents chatting at once, deleted goals, and the one-time move of
// data saved by Goaal 1.0. See move-old-data.test.ts for later versions.
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { folder, goaal } from './program.ts';
import type { Goaal } from './program.ts';
import { cp, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { sql } from './old-goals.ts';
import type { ChatMessage, ChatThread } from '../src/models/chat-schema.ts';
import type { GoalNode, Tab } from '../src/shared/types.ts';

interface ChatState { revision: number; agentId: string; thread: ChatThread; message: ChatMessage; replayed?: boolean; unreadMessages: ChatMessage[]; checkpointDraft: ChatThread['checkpoint'] }

async function fixture(t: TestContext) {
  const one = goaal(t, { name: 'folders' });
  const call = (name: string, args: Record<string, unknown> = {}) => one.tool<ChatState>(`goaal_chat_${name}`, args);
  const cli = (...args: (string | number)[]) => one.cli(...args.map(String));
  const goal = (title: string) => one.tool<{ tabId: string; rootId: string }>('create_goal', { title });
  const chat = (taskId: string) => call('create_thread', { taskId, userId: 'sam', request: 'Work together.', acceptanceCriteria: ['Done'] });
  const join_ = (taskId: string, agentName: string, providerHandle = 'claude') => call('join', { taskId, providerHandle, agentName });
  return { ...one, call, cli, goal, chat, join: join_ };
}

// What the server does by itself, soon after its start.
async function until(check: () => boolean): Promise<void> {
  for (let tries = 0; !check(); tries++) {
    assert.ok(tries < 100, 'it happens within 5 seconds');
    await new Promise(done => setTimeout(done, 50));
  }
}

// Every chat with all its messages, by goal.
async function allChats({ tool }: Pick<Goaal, 'tool'>) {
  const { threads } = await tool<{ threads: { taskId: string; goalId: string; deleted?: boolean }[] }>('goaal_chat_list_threads');
  const chats = await Promise.all(threads.map(async ({ taskId, goalId, deleted }) => ({
    goalId, deleted: Boolean(deleted), thread: (await tool<ChatState>('goaal_chat_get_thread', { taskId, limit: 100 })).thread,
  })));
  return chats.sort((a, b) => a.goalId.localeCompare(b.goalId));
}

test('agents in separate processes post to one chat at once without losing or repeating a message', async t => {
  const f = await fixture(t);
  const { rootId } = await f.goal('Busy');
  await f.chat(rootId);
  const agents = await Promise.all(['max', 'leo', 'ada', 'kim', 'zoe', 'sol'].map(name => f.join(rootId, name)));
  assert.equal(new Set(agents.map(agent => agent.agentId)).size, 6);
  const work = () => sql(f.directory, 'SELECT * FROM work');
  const before = work();

  // Each agent is its own process per message, as with real agents.
  await Promise.all(agents.map(async ({ agentId }) => {
    for (let index = 0; index < 5; index++) await f.cli('chat', 'send', rootId, '--agent', agentId, '--text', `${agentId} says ${index}`);
  }));
  // And many within one process.
  await Promise.all(agents.flatMap(({ agentId }) => Array.from({ length: 10 }, (_, index) =>
    f.call('append_message', { taskId: rootId, authorKind: 'agent', authorId: agentId, clientRequestId: `fast-${index}`, body: `${agentId} fast ${index}` }))));

  const { thread } = await f.call('get_thread', { taskId: rootId, limit: 100 });
  assert.equal(thread.messages.length, 1 + 6 * 15);
  assert.deepEqual(thread.messages.map(message => message.sequence), thread.messages.map((_, index) => index + 1));
  assert.equal(new Set(thread.messages.map(message => message.body)).size, thread.messages.length);
  for (const { agentId } of agents) {
    // Each agent's own messages keep their order.
    assert.deepEqual(thread.messages.filter(message => message.body.startsWith(`${agentId} says`)).map(message => message.body.at(-1)), ['0', '1', '2', '3', '4']);
  }
  assert.deepEqual(work(), before, 'posting never rewrites the work on the task');
});

test('talking does not get in the way of the agent that owns the task, and a goal never waits for another', async t => {
  const f = await fixture(t);
  const { rootId, tabId } = await f.goal('Shared work');
  const other = await f.goal('Other goal');
  await f.chat(rootId);
  await f.chat(other.rootId);
  const owner = await f.call('claim_task', { taskId: rootId, expectedRevision: 1, providerHandle: 'claude', agentName: 'max' });
  const helper = await f.join(rootId, 'leo', 'codex');
  const said = await f.call('append_message', { taskId: rootId, authorKind: 'agent', authorId: helper.agentId, clientRequestId: 'a', body: 'I found the bug.' });

  // Only the owner may change the task's state.
  const mine = { taskId: rootId, expectedRevision: owner.revision, leaseId: owner.thread.lease!.id };
  await assert.rejects(f.call('save_checkpoint', { ...mine, agentId: helper.agentId, checkpoint: owner.checkpointDraft }), /You need a current lease/);
  await assert.rejects(f.call('append_message', { taskId: rootId, authorKind: 'agent', authorId: 'claude:max:00000000', clientRequestId: 'b', body: 'Not joined' }), /Join this chat first/);

  // The owner's checkpoint still saves, and the message it has not read stays unread.
  const saved = await f.call('save_checkpoint', { ...mine, agentId: owner.agentId, checkpoint: { ...owner.checkpointDraft, summary: 'Half way.', nextStep: 'Finish.' } });
  assert.equal(saved.unreadMessages[0].id, said.message.id);
  await assert.rejects(f.call('save_checkpoint', { ...mine, expectedRevision: saved.revision, agentId: owner.agentId, checkpoint: { ...saved.checkpointDraft, throughMessageId: owner.thread.request.messageId } }), /older than the saved checkpoint/);

  // While one goal is locked, another goal's chat is free.
  // The lock is a folder that every version of Goaal knows.
  const lock = join(f.directory, 'locks', `chats-${tabId}.lock`);
  await mkdir(lock, { recursive: true });
  try {
    await Promise.race([
      f.call('append_message', { taskId: other.rootId, authorKind: 'user', authorId: 'sam', clientRequestId: 'c', body: 'Hello' }),
      new Promise((_, reject) => setTimeout(() => reject(new Error('Blocked by another goal')), 2000).unref()),
    ]);
  } finally { await rm(lock, { recursive: true }); }
});

test('an agent that joined first keeps its ID when it claims, and cannot claim as someone else', async t => {
  const f = await fixture(t);
  const { rootId } = await f.goal('Claim');
  await f.chat(rootId);
  const max = await f.join(rootId, 'max');
  const claim = { taskId: rootId, expectedRevision: 1, providerHandle: 'claude', agentName: 'leo', agentId: max.agentId };
  await assert.rejects(f.call('claim_task', claim), /belongs to another agent/);
  const claimed = await f.call('claim_task', { ...claim, agentName: 'max' });
  assert.equal(claimed.thread.lease!.agentId, max.agentId);
  assert.equal(claimed.thread.agents.length, 1);
});

test('a deleted goal keeps its chat, gets it back if the goal returns, and loses it after 30 days', async t => {
  const f = await fixture(t);
  const { rootId, tabId } = await f.goal('Going away');
  const staying = await f.goal('Staying');
  await f.chat(rootId);
  await f.tool('rename_goal', { tabId, title: 'Going away soon' });
  const before = (await f.saved()).workspace;
  await f.tool('close_goal', { tabId });
  const { threads } = await f.tool<{ threads: { deleted?: boolean; messageCount: number }[] }>('goaal_chat_list_threads');
  assert.deepEqual(threads.map(thread => [thread.deleted, thread.messageCount]), [[true, 1]]);
  assert.equal((await f.call('get_thread', { taskId: rootId })).thread.messages.length, 1);
  await assert.rejects(f.join(rootId, 'max'), /goal was deleted/);

  await f.update(workspace => { workspace.tabs = before.tabs; });
  assert.equal((await f.call('get_thread', { taskId: rootId })).thread.messages.length, 1);
  assert.equal((await f.api<{ versions: unknown[] }>('GET', `goal-history?goalId=${tabId}`)).body.versions.length, 1);

  await f.tool('close_goal', { tabId });
  const later = async (days: number) => {
    await f.stop();
    f.wait(days * 24 * 60 * 60);
    await f.tool('list_goals');
  };
  const goals = () => sql(f.directory, 'SELECT id FROM goals').length;
  await later(29);
  assert.equal(goals(), 2);
  await later(2);
  await until(() => goals() === 1);
  for (const table of ['work', 'messages', 'goal_chats', 'versions']) assert.deepEqual(sql(f.directory, `SELECT * FROM ${table}`), [], table);
  assert.equal((await f.read()).workspace.tabs[0].id, staying.tabId);
});

// Data as Goaal 1.0 saved it: two goals, and chats for one of them and for a goal since deleted.
async function oldData(t: TestContext) {
  const directory = folder(t, 'old');
  const time = (minute: number) => `2026-12-04T09:${String(minute).padStart(2, '0')}:00.000Z`;
  const goals = ['one', 'two'].map(name => ({ id: `tab_${name}`, tree: { id: `node_${name}`, title: `Goal ${name}`, shortId: name === 'one' ? 'id_1' : 'id_2', completed: false, collapsed: false, deadline: null, children: [] } as GoalNode }));
  const thread = (goalId: string, taskId: string, start: number) => ({
    id: `chat_${taskId}`, goalId, taskId, title: 'Old chat', status: 'ready', createdAt: time(start), updatedAt: time(start + 2),
    request: { messageId: `msg_${taskId}_1`, objective: 'Old request', acceptanceCriteria: ['Done'], constraints: [] },
    context: { projectRoot: null, dataDirectory: directory, branch: null, baseCommit: null, workingTreeSummary: null, relatedFiles: [] },
    lease: null,
    checkpoint: { throughMessageId: `msg_${taskId}_2`, summary: 'Old summary', completedSteps: [], nextStep: 'Go on', blockers: [], decisions: [], checks: [], artifacts: [], pendingOperations: [], updatedAt: time(start + 2) },
    messages: [1, 2].map(sequence => ({
      id: `msg_${taskId}_${sequence}`, clientRequestId: `request_${sequence}`, sequence,
      author: sequence === 1 ? { kind: 'user', id: 'sam' } : { kind: 'agent', id: 'claude-788062739045' },
      type: sequence === 1 ? 'request' : 'handoff', createdAt: time(start + sequence), replyTo: null, body: `Message ${sequence} é✓\nsecond line`,
    })),
  });
  const chats = { schemaVersion: 1, revision: 9, threads: [thread('tab_one', 'node_one', 1), thread('tab_gone', 'node_gone', 2)] };
  await mkdir(join(directory, 'goals'));
  for (const goal of goals) await writeFile(join(directory, 'goals', `${goal.id}.json`), JSON.stringify({ format: 'goaal-goal', ...goal }));
  await writeFile(join(directory, 'workspace.json'), JSON.stringify({ format: 'goaal-workspace-index', version: 1, revision: 5, orderChanged: 1, goals: goals.map(({ id }) => ({ id, changed: 3, created: 1 })), deleted: { tab_gone: 4 } }));
  await writeFile(join(directory, 'chats.json'), JSON.stringify(chats));
  return { directory, goals, chats };
}

const snapshot = async (one: Goaal) => ({ workspace: await one.read(), chats: await allChats(one) });

function checkGoals(tabs: Tab[], goals: Tab[], name?: string) {
  assert.deepEqual(tabs.map(({ tree: { shortId, code, formerIds, ...tree }, ...tab }) => ({ ...tab, tree: { ...tree, shortId: formerIds?.[0].id } })), goals, name);
  for (const { tree } of tabs) assert.equal(tree.shortId, `gl_${tree.code}`);
}

async function checkMoved(one: Goaal, { goals, chats }: Awaited<ReturnType<typeof oldData>>) {
  const { directory } = one;
  const after = await snapshot(one);
  // One more revision than before: the goals got their new IDs.
  assert.equal(after.workspace.revision, 6);
  checkGoals(after.workspace.workspace.tabs, goals);
  const [one_, gone] = chats.threads;
  assert.deepEqual(after.chats.map(chat => chat.thread.messages), [gone.messages, one_.messages]);
  assert.deepEqual(after.chats.map(chat => [chat.goalId, chat.deleted, chat.thread.updatedAt]), [['tab_gone', true, gone.updatedAt], ['tab_one', false, one_.updatedAt]]);
  assert.ok(!existsSync(join(directory, 'goals')));
  assert.ok(!existsSync(join(directory, 'chats.json')));
}

test('data from Goaal 1.0 moves into the databases once, after a full backup that restores it', async t => {
  const old = await oldData(t);
  const { directory } = old;
  const one = goaal(t, { directory });
  await one.tool('list_goals');
  await checkMoved(one, old);
  // Without the daily copies of the databases, which come after the move.
  const list = async () => (await readdir(join(directory, 'backups'))).filter(name => !name.endsWith('.db'));
  const backups = await list();
  assert.equal(backups.length, 1);

  // The backup is the old data folder, complete.
  const backup = join(directory, 'backups', backups[0]);
  assert.deepEqual(JSON.parse(await readFile(join(backup, 'chats.json'), 'utf8')), old.chats);
  assert.deepEqual((await readdir(join(backup, 'goals'))).sort(), ['tab_one.json', 'tab_two.json']);
  assert.equal(JSON.parse(await readFile(join(backup, 'workspace.json'), 'utf8')).version, 1);

  // Nothing is left to do the next time.
  await one.stop();
  await checkMoved(one, old);
  assert.equal((await list()).length, 1);

  // Chats from 1.0 carry on: its agents' old IDs stay, and new agents join.
  const joined = await one.tool<ChatState>('goaal_chat_join', { taskId: 'id_1', providerHandle: 'claude', agentName: 'max' });
  await one.tool('goaal_chat_append_message', { taskId: 'id_1', authorKind: 'agent', authorId: joined.agentId, clientRequestId: 'x', body: 'Carrying on' });
  assert.equal((await one.tool<ChatState>('goaal_chat_get_thread', { taskId: 'id_1' })).thread.messages.length, 3);
});

test('data from Goaal 1.0 also moves when several commands start at once, or after an earlier move stopped', async t => {
  const old = await oldData(t);
  const pristine = folder(t, 'pristine');
  await cp(old.directory, pristine, { recursive: true });
  const first = goaal(t, { directory: old.directory });
  await Promise.all(Array.from({ length: 5 }, () => first.cli('chat', 'list')));
  await checkMoved(first, old);
  await first.stop();

  // Each case is a state that the move of Goaal 1.5 to 2.0, into goaal.db, can have left.
  const cases: Record<string, (directory: string) => Promise<unknown>> = {
    'temporary database left': directory => writeFile(join(directory, 'goaal.db.1234.tmp'), 'half a database'),
    'an empty file': directory => writeFile(join(directory, 'goaal.db'), ''),
  };
  for (const [name, prepare] of Object.entries(cases)) {
    const directory = folder(t, 'case');
    await cp(pristine, directory, { recursive: true });
    await prepare(directory);
    const after = await snapshot(goaal(t, { directory }));
    checkGoals(after.workspace.workspace.tabs, old.goals, name);
    assert.deepEqual(after.chats.map(chat => chat.thread.messages), old.chats.threads.map(chat => chat.messages).reverse(), name);
    assert.ok(!existsSync(join(directory, 'goals')), name);
  }
});

test('broken old chats never block goals or get lost, and a newer layout is refused', async t => {
  const old = await oldData(t);
  await writeFile(join(old.directory, 'chats.json'), '{broken');
  const one = goaal(t, { directory: old.directory });
  const { err } = await one.run(['list']);
  assert.match(err, /Could not read chats\.json/);
  assert.equal((await one.read()).workspace.tabs.length, 2);
  assert.deepEqual((await one.tool<{ threads: unknown[] }>('goaal_chat_list_threads')).threads, []);
  const [backup] = (await readdir(join(old.directory, 'backups'))).filter(name => name.startsWith('before-shards-'));
  assert.equal(await readFile(join(old.directory, 'backups', backup, 'chats.json'), 'utf8'), '{broken');

  const marker = join(old.directory, 'workspace.json');
  await writeFile(marker, JSON.stringify({ ...JSON.parse(await readFile(marker, 'utf8')), version: 5 }));
  await assert.rejects(one.tool('list_goals'), /Update Goaal/);
  await one.stop();
  await assert.rejects(one.tool('list_goals'), /Update Goaal/);
});

test('images used only by a deleted goal stay for as long as the goal does', async t => {
  const f = await fixture(t);
  const { tabId } = await f.goal('Pictures');
  await f.goal('Other');
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a9XcAAAAASUVORK5CYII=';
  await f.tool('add_attachment', { targetId: tabId, name: 'a.png', encoding: 'base64', content: png });
  const [{ workspace_id: workspaceId, sha256 }] = f.sql('SELECT workspace_id, sha256 FROM files');
  const image = join(f.directory, 'files', workspaceId as string, sha256 as string);
  await f.tool('close_goal', { tabId });
  const later = async (days: number) => {
    await f.stop();
    f.wait(days * 24 * 60 * 60);
    await f.tool('list_goals');
  };
  await later(29);
  assert.ok(existsSync(image));
  await later(2);
  await until(() => f.sql('SELECT id FROM goals').length === 1);
  assert.ok(existsSync(image), 'kept for one more day');
  await later(2);
  await until(() => !existsSync(image));
});
