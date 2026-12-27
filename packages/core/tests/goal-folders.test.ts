// One folder per goal: several agents chatting at once, deleted goals, interrupted writes, and
// the one-time move of data saved by Goaal 1.0.
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { appendFile, cp, mkdir, mkdtemp, readdir, readFile, rm, utimes, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createChatRepository } from '../src/models/chat-repository.ts';
import { callChatTool } from '../src/tools/chat-tools.ts';
import { callGoalTool } from '../src/tools/goal-tools.ts';
import { openGoalTables } from '../src/models/sqlite/goal-tables.ts';
import { createWorkspaceRepository } from '../src/models/workspace-repository.ts';
import { attachmentFormat, storedImage } from '../src/shared/attachments.ts';
import type { ChatMessage, ChatThread } from '../src/models/chat-schema.ts';
import type { GoalNode, Tab } from '../src/shared/types.ts';

const exec = promisify(execFile);
const cliPath = fileURLToPath(new URL('../../cli/bin/goaal.ts', import.meta.url));

interface ChatState { revision: number; agentId: string; thread: ChatThread; message: ChatMessage; replayed?: boolean; unreadMessages: ChatMessage[]; checkpointDraft: ChatThread['checkpoint'] }

async function folder(t: TestContext) {
  const directory = await mkdtemp(join(tmpdir(), 'goaal-folders-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

async function fixture(t: TestContext) {
  const directory = await folder(t);
  const repository = createChatRepository(directory);
  const call = async (name: string, args: Record<string, unknown> = {}) => await callChatTool(repository, `goaal_chat_${name}`, args) as unknown as ChatState;
  const cli = async (...args: (string | number)[]) => JSON.parse((await exec(process.execPath, [cliPath, '--data-dir', directory, ...args.map(String)], { cwd: tmpdir() })).stdout);
  const goal = async (title: string) => await callGoalTool(repository.workspace, 'create_goal', { title }) as { tabId: string; rootId: string };
  const chat = (taskId: string) => call('create_thread', { taskId, userId: 'sam', request: 'Work together.', acceptanceCriteria: ['Done'] });
  const join_ = (taskId: string, agentName: string, providerHandle = 'claude') => call('join', { taskId, providerHandle, agentName });
  const goalFolder = (id: string) => join(repository.workspace.goalsDirectory, id);
  return { directory, repository, call, cli, goal, chat, join: join_, goalFolder };
}

test('agents in separate processes post to one chat at once without losing or repeating a message', async t => {
  const f = await fixture(t);
  const { tabId, rootId } = await f.goal('Busy');
  await f.chat(rootId);
  const agents = await Promise.all(['max', 'leo', 'ada', 'kim', 'zoe', 'sol'].map(name => f.join(rootId, name)));
  assert.equal(new Set(agents.map(agent => agent.agentId)).size, 6);
  const status = await readFile(join(f.goalFolder(tabId), 'task-status.json'), 'utf8');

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
  assert.equal(await readFile(join(f.goalFolder(tabId), 'task-status.json'), 'utf8'), status, 'posting never rewrites the task status');
  assert.deepEqual((await readdir(f.goalFolder(tabId))).sort(), ['messages.jsonl', 'task-status.json']);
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
  const { lockGoalChats } = await import('../src/models/files.ts');
  const release = await lockGoalChats(f.directory, tabId);
  try {
    await Promise.race([
      f.call('append_message', { taskId: other.rootId, authorKind: 'user', authorId: 'sam', clientRequestId: 'c', body: 'Hello' }),
      new Promise((_, reject) => setTimeout(() => reject(new Error('Blocked by another goal')), 2000).unref()),
    ]);
  } finally { await release(); }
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

test('a message cut off by a crash is dropped, and earlier ones are kept', async t => {
  const f = await fixture(t);
  const { rootId, tabId } = await f.goal('Crash');
  await f.chat(rootId);
  const path = join(f.goalFolder(tabId), 'messages.jsonl');
  const complete = await readFile(path, 'utf8');
  await appendFile(path, '{"taskId":"' + rootId + '","id":"msg_cut');
  assert.equal((await f.call('get_thread', { taskId: rootId })).thread.messages.length, 1);
  await f.call('append_message', { taskId: rootId, authorKind: 'user', authorId: 'sam', clientRequestId: 'after', body: 'Still works' });
  const text = await readFile(path, 'utf8');
  assert.ok(text.startsWith(complete) && !text.includes('msg_cut'));
  assert.equal(text.trim().split('\n').length, 2);
});

test('a deleted goal keeps its chat in deleted/, and gets it back if the goal returns', async t => {
  const f = await fixture(t);
  const { rootId, tabId } = await f.goal('Going away');
  await f.goal('Staying');
  await f.chat(rootId);
  const before = (await f.repository.workspace.read()).workspace!;
  await callGoalTool(f.repository.workspace, 'close_goal', { tabId });
  assert.ok(!existsSync(f.goalFolder(tabId)));
  assert.deepEqual((await readdir(join(f.directory, 'deleted', tabId))).sort(), ['goal.json', 'messages.jsonl', 'task-status.json']);
  const { threads } = await callChatTool(f.repository, 'goaal_chat_list_threads') as { threads: { deleted?: boolean; messageCount: number }[] };
  assert.deepEqual(threads.map(thread => [thread.deleted, thread.messageCount]), [[true, 1]]);
  assert.equal((await f.call('get_thread', { taskId: rootId })).thread.messages.length, 1);
  await assert.rejects(f.join(rootId, 'max'), /goal was deleted/);

  await f.repository.workspace.update(workspace => { workspace.tabs = before.tabs; });
  assert.equal((await f.repository.readGoal(tabId))[0].messages.length, 1);
  assert.ok(!existsSync(join(f.directory, 'deleted', tabId)));
  assert.ok(!existsSync(join(f.goalFolder(tabId), 'goal.json')), 'the database has it again');
});

// Data as Goaal 1.0 saved it: two goals, and chats for one of them and for a goal since deleted.
async function oldData(t: TestContext) {
  const directory = await folder(t);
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

const snapshot = async (directory: string) => {
  const repository = createChatRepository(directory);
  return { workspace: await repository.workspace.read(), chats: await repository.readAll() };
};

function checkGoals(tabs: Tab[], goals: Tab[], name?: string) {
  assert.deepEqual(tabs.map(({ tree: { shortId, code, formerIds, ...tree }, ...tab }) => ({ ...tab, tree: { ...tree, shortId: formerIds?.[0].id } })), goals, name);
  for (const { tree } of tabs) assert.equal(tree.shortId, `gl_${tree.code}`);
}

async function checkMoved(directory: string, { goals, chats }: Awaited<ReturnType<typeof oldData>>) {
  const after = await snapshot(directory);
  // One more revision than before: the goals got their new IDs.
  assert.equal(after.workspace.revision, 6);
  checkGoals(after.workspace.workspace!.tabs, goals);
  assert.deepEqual(after.chats.map(chat => chat.messages), chats.threads.map(chat => chat.messages));
  assert.deepEqual(after.chats.map(chat => [chat.goalId, chat.deleted, chat.updatedAt]), [['tab_one', false, chats.threads[0].updatedAt], ['tab_gone', true, chats.threads[1].updatedAt]]);
  assert.deepEqual((await readdir(join(directory, 'goals'))).sort(), ['tab_one', 'tab_two']);
  assert.ok(!existsSync(join(directory, 'chats.json')));
}

test('data from Goaal 1.0 moves into the database and goal folders once, after a full backup that restores it', async t => {
  const old = await oldData(t);
  const { directory } = old;
  await createWorkspaceRepository(directory).read();
  await checkMoved(directory, old);
  const all = await readdir(join(directory, 'backups'));
  assert.equal(all.length, 2, 'one from before the move, one from before the new IDs');
  const backups = all.filter(name => !name.startsWith('workspace-'));

  // The backup is the old data folder, complete.
  const backup = join(directory, 'backups', backups[0]);
  assert.deepEqual(JSON.parse(await readFile(join(backup, 'chats.json'), 'utf8')), old.chats);
  assert.deepEqual((await readdir(join(backup, 'goals'))).sort(), ['tab_one.json', 'tab_two.json']);
  assert.equal(JSON.parse(await readFile(join(backup, 'workspace.json'), 'utf8')).version, 1);

  // Nothing is left to do the next time.
  await checkMoved(directory, old);
  assert.equal((await readdir(join(directory, 'backups'))).length, 2);

  // Chats from 1.0 carry on: its agents' old IDs stay, and new agents join.
  const repository = createChatRepository(directory);
  const joined = await callChatTool(repository, 'goaal_chat_join', { taskId: 'id_1', providerHandle: 'claude', agentName: 'max' }) as unknown as ChatState;
  await callChatTool(repository, 'goaal_chat_append_message', { taskId: 'id_1', authorKind: 'agent', authorId: joined.agentId, clientRequestId: 'x', body: 'Carrying on' });
  assert.equal((await repository.readGoal('tab_one'))[0].messages.length, 3);
});

test('the move finishes when several processes start at once, or after stopping at any point', async t => {
  const old = await oldData(t);
  const pristine = await folder(t);
  await cp(old.directory, pristine, { recursive: true });
  await Promise.all(Array.from({ length: 5 }, () => exec(process.execPath, [cliPath, '--data-dir', old.directory, 'chat', 'list'])));
  await checkMoved(old.directory, old);

  const moved = old.directory;
  const copyDatabase = async (directory: string) => {
    for (const end of ['', '-wal']) if (existsSync(join(moved, `goaal.db${end}`))) await cp(join(moved, `goaal.db${end}`), join(directory, `goaal.db${end}`));
  };
  // Each case is a state the folder can be in if the computer stops part-way.
  const cases: Record<string, (directory: string) => Promise<unknown>> = {
    'temporary database left': directory => writeFile(join(directory, 'goaal.db.1234.tmp'), 'half a database'),
    'an empty database written, not switched to': directory => { openGoalTables(join(directory, 'goaal.db')).close(); return Promise.resolve(); },
    'database written, not switched to': directory => copyDatabase(directory),
    'switched to the database, old files left': async directory => {
      for (const id of ['tab_one', 'tab_two']) await mkdir(join(directory, 'goals', id));
      await copyDatabase(directory);
      await cp(join(moved, 'workspace.json'), join(directory, 'workspace.json'));
    },
    'messages written without a status': async directory => {
      await mkdir(join(directory, 'goals', 'tab_one'));
      await cp(join(moved, 'goals', 'tab_one', 'messages.jsonl'), join(directory, 'goals', 'tab_one', 'messages.jsonl'));
    },
    'one chat moved, chats.json left': async directory => {
      await copyDatabase(directory);
      await cp(join(moved, 'goals'), join(directory, 'goals'), { recursive: true });
      await cp(join(moved, 'workspace.json'), join(directory, 'workspace.json'));
    },
  };
  for (const [name, prepare] of Object.entries(cases)) {
    const directory = await folder(t);
    await cp(pristine, directory, { recursive: true });
    await prepare(directory);
    await snapshot(directory);
    // Old goal files left behind by an interrupted move go with the next save.
    await createWorkspaceRepository(directory).update(() => {});
    const after = await snapshot(directory);
    checkGoals(after.workspace.workspace!.tabs, old.goals, name);
    assert.deepEqual(after.chats.map(chat => chat.messages), old.chats.threads.map(chat => chat.messages), name);
    assert.deepEqual((await readdir(join(directory, 'goals'))).sort(), ['tab_one', 'tab_two'], name);
  }
});

test('broken old chats never block goals or get lost, and a newer layout is refused', async t => {
  const old = await oldData(t);
  const chats = join(old.directory, 'chats.json');
  await writeFile(chats, '{broken');
  const repository = createChatRepository(old.directory);
  assert.equal((await repository.workspace.read()).workspace!.tabs.length, 2);
  await assert.rejects(repository.readAll(), /file was not changed/);
  assert.equal(await readFile(chats, 'utf8'), '{broken');

  const index = JSON.parse(await readFile(repository.workspace.file, 'utf8'));
  await writeFile(repository.workspace.file, JSON.stringify({ ...index, version: 4 }));
  await assert.rejects(repository.workspace.read(), /Update Goaal/);
});

test('images used only by a deleted goal stay for as long as the goal does', async t => {
  const f = await fixture(t);
  const { tabId } = await f.goal('Pictures');
  await f.goal('Other');
  const { workspace } = f.repository;
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a9XcAAAAASUVORK5CYII=', 'base64');
  const sha256 = await workspace.attachments.save(png);
  await workspace.update(saved => {
saved.tabs[0].tree.attachments = [storedImage({ ...attachmentFormat('a.png'), id: 'attachment_1', name: 'a.png', size: png.length, createdAt: new Date().toISOString() }, sha256)];
  });
  await callGoalTool(workspace, 'close_goal', { tabId });
  const old = Date.now() - 48 * 60 * 60 * 1000;
  const image = join(f.directory, 'attachments', sha256);
  const clean = async () => {
    await writeFile(join(f.directory, 'attachments', 'unused.json'), JSON.stringify({ [sha256]: old }));
    await utimes(image, new Date(old), new Date(old));
    await workspace.update(() => {});
  };
  await clean();
  assert.ok(existsSync(image));
  await rm(join(f.directory, 'deleted', tabId), { recursive: true });
  await clean();
  assert.ok(!existsSync(image));
});
