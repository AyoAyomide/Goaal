// The optional review step: Open, Review, Complete, and work that is sent back.
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import type { AddressInfo } from 'node:net';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { createChatRepository } from '../../server/chat-repository.ts';
import { callChatTool, callGoalToolWithChats } from '../../server/chat-tools.ts';
import type { ChatCheckpoint, ChatThread } from '../../server/chat-schema.ts';
import { callGoalTool } from '../../server/goal-tools.ts';
import type { GoalSummary } from '../../server/goal-tools.ts';
import { startRelay } from '../../server/relay.ts';
import { createShares } from '../../server/share-sync.ts';
import { validWorkspace } from '../../server/workspace-repository.ts';
import { createWorkspaceMiddleware } from '../../server/workspace-store.ts';
import { fromRoot } from '../../server/paths.ts';
import { measure, setReviewStep, setTaskState, taskStates } from '../../../app/src/task-state.ts';
import { cloneWithFreshIds, computeProgress } from '../../../app/src/app/model.ts';
import { goalChanges } from '../../../app/src/app/goal-history.ts';
import { mergeWorkspace } from '../../../app/src/workspace-sync.ts';
import type { GoalNode } from '../../../app/src/types.ts';

interface State { task: { node: { state: string } }; revision: number; agentId: string; thread: ChatThread; checkpointDraft: ChatCheckpoint; latestMessageId: string; taskState?: string }
interface Moved { state: string; goalProgress: number; taskProgress: number; chatReopened?: boolean }
interface Inbox { readyTasks?: { taskId: string }[]; assignedTasks?: { taskId: string }[]; leave?: boolean }

async function computer(t: TestContext, name = 'one', review = true) {
  const directory = await mkdtemp(join(tmpdir(), `goaal-review-${name}-`));
  t.after(() => rm(directory, { recursive: true, force: true }));
  let time = Date.parse('2026-12-21T09:00:00.000Z');
  const chats = createChatRepository(directory, { now: () => time });
  const goal = async <T = Moved>(tool: string, args: Record<string, unknown> = {}) => await callGoalToolWithChats(chats, tool, args) as T;
  const chat = async <T = State>(tool: string, args: Record<string, unknown> = {}) => await callChatTool(chats, `goaal_chat_${tool}`, args) as T;
  const { tabId } = await goal<{ tabId: string }>('create_goal', { title: `Goal of ${name}` });
  if (review) await goal('set_review_step', { tabId, on: true });
  const map = async () => await goal<{ note?: string; tree: GoalSummary }>('get_goal_map', { tabId });
  return {
    directory, tabId, goal, chat, chats, map,
    shares: createShares(chats.workspace, { defaultRelay: '', name: async () => name }),
    advance: (minutes: number) => { time += minutes * 60_000; },
    add: async (title: string, args: Record<string, unknown> = {}) => (await goal<{ added: GoalNode }>('add_task', { tabId, title, ...args })).added.id,
    task: async (id: string, goalId = tabId): Promise<GoalSummary> => {
      const { tree } = await goal<{ tree: GoalSummary }>('get_goal_map', { tabId: goalId });
      const find = (node: GoalSummary): GoalSummary | undefined => node.id === id ? node : node.children.map(find).find(Boolean);
      return find(tree)!;
    },
    // Does the whole task through its chat, from a claim to the end.
    finish: async (taskId: string, agentName = 'max') => {
      const { revision } = await chat('get_thread', { taskId });
      const state = await chat('claim_task', { taskId, expectedRevision: revision, providerHandle: 'claude', agentName });
      const checkpoint = { ...state.checkpointDraft, throughMessageId: state.latestMessageId, summary: 'Done.', nextStep: null, checks: [{ name: 'Works', command: null, result: 'passed', evidence: 'Ran it.' }] };
      return chat('complete_task', { taskId, expectedRevision: state.revision, agentId: state.agentId, leaseId: state.thread.lease!.id, checkpoint });
    },
    ask: (taskId: string) => chat('create_thread', { taskId, userId: 'user', request: 'Please do it.', acceptanceCriteria: ['Works'] }),
  };
}

const tree = (children: GoalNode[], reviewStep = true): GoalNode => ({ id: 'root', title: 'Goal', ...(reviewStep ? { reviewStep } : {}), children });
const leaf = (id: string, more: Partial<GoalNode> = {}): GoalNode => ({ id, title: id, completed: false, children: [], ...more });

test('without the review step nothing changes', async t => {
  const one = await computer(t, 'one', false);
  const id = await one.add('Pack', { notes: '- [ ] a\n- [ ] b' });
  const { note, tree: goalTree } = await one.map();
  assert.equal(note, undefined);
  assert.equal('reviewStep' in goalTree, false);
  await assert.rejects(one.goal('set_task_state', { nodeId: id, state: 'review' }), /Review is off/);
  await one.goal('check_note', { nodeId: id, item: 1, done: true });
  assert.equal((await one.goal('check_note', { nodeId: id, item: 2, done: true })).state, 'complete');
  assert.equal((await one.map()).tree.progress, 100);
  for (const extra of [{}, { reason: 'Again' }]) await assert.rejects(one.goal('set_task_state', { nodeId: id, state: 'open', ...extra }), /cannot be sent back.*toggle_task/s);
  assert.equal((await one.task(id)).notes, '- [x] a\n- [x] b', 'a refused send back changes nothing');
  await one.goal('toggle_task', { nodeId: id, completed: false });
  assert.equal((await one.task(id)).progress, 0, 'reopening clears the boxes, as before');

  const chatTask = await one.add('Chat');
  await one.ask(chatTask);
  const done = await one.finish(chatTask);
  assert.equal(done.taskState, undefined);
  assert.equal((await one.task(chatTask)).state, 'open');
  await assert.rejects(one.chat('resume_task', { taskId: chatTask, expectedRevision: done.revision, userId: 'user', reason: 'Again' }), /Cannot change a done task/);
});

test('a task in Review is not finished, and comes back with its checkboxes', async t => {
  const one = await computer(t);
  assert.match((await one.map()).note!, /set_task_state/);
  const id = await one.add('Pack', { notes: '- [x] a\n- [ ] b', assignee: 'agent:claude:max' });
  const ticked = await one.goal('check_note', { nodeId: id, item: 2, done: true });
  assert.equal(ticked.state, 'review', 'an agent cannot skip Review with the last checkbox');
  assert.equal(ticked.goalProgress, 99);

  const back = await one.goal('set_task_state', { nodeId: id, state: 'open' });
  assert.equal(back.state, 'open');
  const task = await one.task(id);
  assert.equal(task.notes, '- [x] a\n- [x] b');
  assert.equal(task.assignee, 'agent:claude:max');
  assert.equal(task.completed, false);

  // New work, once ticked, goes to Review again.
  await one.goal('add_note', { nodeId: id, text: 'c', checkbox: true });
  assert.equal((await one.task(id)).state, 'open');
  assert.equal((await one.goal('check_note', { nodeId: id, item: 3, done: true })).state, 'review');

  const approved = await one.goal('set_task_state', { nodeId: id, state: 'complete', by: 'agent:claude:max' });
  assert.equal(approved.state, 'complete');
  assert.equal(approved.goalProgress, 100);
  assert.equal((await one.task(id)).workers![0].id, 'agent:claude:max');
  const { workspace } = await one.chats.workspace.read();
  assert.ok(!JSON.stringify(workspace).includes('"review"'), 'no mark is left behind');
});

test('removing the last open step does not skip Review', async t => {
  const one = await computer(t);
  const notes = await one.add('Notes', { notes: '- [x] a\n- [ ] b' });
  assert.equal((await one.goal('set_notes', { nodeId: notes, notes: '- [x] a' })).state, 'review');
  // Sent back with everything ticked: only a new tick finishes it again.
  await one.goal('set_task_state', { nodeId: notes, state: 'open' });
  assert.equal((await one.goal('set_notes', { nodeId: notes, notes: '- [x] a\n\nMore detail.' })).state, 'open');
  assert.equal((await one.goal('add_note', { nodeId: notes, text: 'b', checkbox: true, done: true })).state, 'review');

  const parent = await one.add('Parent');
  await one.add('Done part', { parentId: parent, completed: true });
  const open = await one.add('Open part', { parentId: parent });
  await one.goal('delete_node', { nodeId: open });
  assert.equal((await one.task(parent)).state, 'review');
});

test('sending back again reopens a chat that could not be reopened the first time', async t => {
  const one = await computer(t);
  const id = await one.add('Build it');
  await one.ask(id);
  await one.finish(id);
  // Only the task went back, as when the chat could not be saved.
  await callGoalTool(one.chats.workspace, 'set_task_state', { nodeId: id, state: 'open' });
  assert.equal((await one.chat('get_thread', { taskId: id })).thread.status, 'done');
  assert.equal((await one.goal('set_task_state', { nodeId: id, state: 'open', reason: 'Add a test.' })).chatReopened, true);
  const { thread } = await one.chat('get_thread', { taskId: id });
  assert.equal(thread.status, 'ready');
  assert.match(thread.checkpoint.nextStep!, /Add a test\./);
  assert.equal((await one.goal('set_task_state', { nodeId: id, state: 'open' })).chatReopened, false, 'an open chat stays as it is');
});

test('a task the user completed is not offered to agents', async t => {
  const one = await computer(t);
  const id = await one.add('Build it');
  await one.ask(id);
  await one.finish(id);
  await one.goal('set_task_state', { nodeId: id, state: 'open' });
  const { agentId } = await one.chat<{ agentId: string }>('on_call', { action: 'start', goalId: one.tabId, providerHandle: 'claude', agentName: 'max' });
  const box = async () => { one.advance(10); return one.chat<Inbox>('inbox', { agentId }); };
  assert.equal((await box()).readyTasks!.length, 1);
  await one.goal('toggle_task', { nodeId: id, completed: true });
  const quiet = await box();
  assert.equal(quiet.readyTasks, undefined);
  assert.equal(quiet.leave, true, 'it keeps nobody on call');
});

test('toggling completes a task in Review, and reopening one sends it back', async t => {
  const one = await computer(t);
  const id = await one.add('Pack', { notes: '- [x] a' });
  await one.goal('set_task_state', { nodeId: id, state: 'review' });
  await one.goal('toggle_task', { nodeId: id, completed: false });
  assert.equal((await one.task(id)).notes, '- [x] a');
  assert.equal((await one.task(id)).state, 'open');
  await one.goal('set_task_state', { nodeId: id, state: 'review' });
  await one.goal('toggle_task', { nodeId: id });
  assert.equal((await one.task(id)).state, 'complete');
});

test('Review is for one task: parents wait, and subtasks stay as they are', () => {
  const root = tree([leaf('parent', { children: [leaf('a', { completed: true }), leaf('b')] })]);
  const [parent] = root.children!;
  setTaskState(root, parent.children![1], 'review');
  assert.deepEqual(Object.fromEntries(taskStates(root)), { root: 'open', parent: 'open', a: 'complete', b: 'review' });
  setTaskState(root, parent.children![1], 'complete');
  assert.equal(taskStates(root).get('root'), 'complete');
  setTaskState(root, parent, 'review');
  assert.deepEqual(Object.fromEntries(taskStates(root)), { root: 'open', parent: 'review', a: 'complete', b: 'complete' });
  setTaskState(root, parent, 'open');
  assert.equal(taskStates(root).get('parent'), 'open');
  setTaskState(root, parent.children![0], 'open');
  assert.equal(parent.review, undefined, 'once there is work left, the mark is not needed');
});

test('switching off uses the plain rule, and switching on again starts clean', () => {
  const root = tree([leaf('ticked', { notes: '- [x] a' }), leaf('plain'), leaf('open')]);
  for (const node of root.children!.slice(0, 2)) setTaskState(root, node, 'review');
  assert.equal(setReviewStep(root, false), 2);
  assert.deepEqual([...taskStates(root).values()], ['complete', 'open', 'open', 'open']);
  assert.equal('reviewStep' in root, false);
  setReviewStep(root, true);
  assert.ok(![...taskStates(root).values()].includes('review'));
});

test('one open part of 200 keeps a task open', () => {
  const children = Array.from({ length: 200 }, (_, index) => leaf(`n${index}`, { completed: index > 0 }));
  for (const on of [true, false]) {
    const root = tree(children, on);
    assert.deepEqual([measure(root, on).progress, measure(root, on).state], [99, 'open']);
    computeProgress(root);
    assert.ok(!root.completed);
  }
});

test('the app and the server agree, and older versions cannot approve by accident', () => {
  // Version 1.4.0 sets completed when every box is ticked.
  const old = tree([leaf('ticked', { notes: '- [x] a', review: 'waiting', completed: true }), leaf('clicked', { review: 'waiting', completed: true })]);
  assert.deepEqual([...taskStates(old)], [['ticked', 'review'], ['clicked', 'complete'], ['root', 'open']]);
  computeProgress(old);
  assert.equal(old.children![0].completed, false);
  assert.equal(old.children![1].review, undefined);
  assert.equal(validWorkspace({ tabs: [{ id: 'tab_a', tree: old }] }), true);
  for (const bad of [{ review: 'yes' }, { review: true }, { reviewStep: 'on' }]) assert.equal(validWorkspace({ tabs: [{ id: 'tab_a', tree: { ...old, ...bad } }] }), false);
  const copy = cloneWithFreshIds(old);
  assert.deepEqual([copy.reviewStep, copy.children![0].review], [true, 'waiting'], 'a backup keeps what waits for approval');
  const [change] = goalChanges(old, tree([leaf('ticked', { notes: '- [x] a' }), leaf('clicked', { completed: true })], false)).filter(item => item.id === 'ticked');
  assert.deepEqual(change.details, [{ label: 'Status', before: 'In review', after: 'Done' }]);
});

test('completing a task wins when another member sends it to Review at the same time', () => {
  const [base, done, waiting] = [tree([leaf('a')]), tree([leaf('a')]), tree([leaf('a')])];
  setTaskState(done, done.children![0], 'complete');
  setTaskState(waiting, waiting.children![0], 'review');
  const plain = (value: GoalNode) => JSON.parse(JSON.stringify(value)) as GoalNode;
  for (const [ours, theirs] of [[done, waiting], [waiting, done]]) {
    assert.equal(taskStates(plain(mergeWorkspace(plain(base), plain(ours), plain(theirs)))).get('a'), 'complete');
  }
});

test('finish, send back, claim again and finish, through the chat', async t => {
  const one = await computer(t);
  const id = await one.add('Build it', { assignee: 'agent:claude:max' });
  await one.ask(id);
  const first = await one.finish(id);
  assert.equal(first.taskState, 'review');
  assert.equal(first.task.node.state, first.taskState);
  assert.equal((await one.task(id)).workers!.length, 1);

  const { agentId } = await one.chat<{ agentId: string }>('on_call', { action: 'start', goalId: one.tabId, providerHandle: 'claude', agentName: 'max' });
  const box = async () => { one.advance(10); return one.chat<Inbox>('inbox', { agentId }); };
  const quiet = await box();
  assert.equal(quiet.readyTasks, undefined);
  assert.equal(quiet.leave, true, 'work in Review keeps nobody on call');

  one.advance(1);
  const back = await one.goal('set_task_state', { nodeId: id, state: 'open', reason: 'Add a test.' });
  assert.equal(back.chatReopened, true);
  const thread = await one.chat('get_thread', { taskId: id });
  assert.equal(thread.thread.status, 'ready');
  assert.match(thread.thread.checkpoint.nextStep!, /sent this back: Add a test\./);
  assert.equal(thread.thread.messages.at(-1)!.body, 'ready: Add a test.');
  assert.deepEqual((await box()).readyTasks!.map(task => task.taskId), [id]);
  const second = await one.finish(id);
  assert.equal(second.taskState, 'review');

  // The same through the chat tool.
  const resumed = await one.chat('resume_task', { taskId: id, expectedRevision: second.revision, userId: 'user', reason: 'One more thing.' });
  assert.equal(resumed.thread.status, 'ready');
  assert.equal(resumed.taskState, 'open');
  assert.equal(resumed.task.node.state, resumed.taskState);
  assert.equal((await one.task(id)).state, 'open');

  // Approved while the agent was still at it: finishing the chat does not undo that.
  await one.goal('toggle_task', { nodeId: id, completed: true });
  assert.equal((await one.finish(id)).taskState, 'complete');
});

test('the app reopens a chat, only in a goal with the review step', async t => {
  const one = await computer(t);
  const id = await one.add('Build it');
  await one.ask(id);
  await one.finish(id);
  const { middleware } = createWorkspaceMiddleware({ directory: one.directory });
  const server = createServer((req, res) => { middleware(req, res, () => { res.writeHead(404).end(); }); });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const post = (body: unknown, headers: Record<string, string> = {}) => fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/chats`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: typeof body === 'string' ? body : JSON.stringify(body),
  });
  const ask = { goalId: one.tabId, sendBack: id };
  assert.equal((await post(ask, { Origin: 'https://evil.example' })).status, 403);
  assert.equal((await post(ask, { 'Content-Type': 'text/plain' })).status, 415);
  assert.equal((await post('{')).status, 400);
  assert.equal((await post('null')).status, 400);
  assert.equal((await post({ goalId: '../x', sendBack: id })).status, 400);
  assert.equal((await post('x'.repeat(5000))).status, 413);
  assert.deepEqual(await (await post(ask)).json(), { reopened: true });
  assert.deepEqual(await (await post(ask)).json(), { reopened: false }, 'a chat that is open stays as it is');
  await one.goal('set_review_step', { tabId: one.tabId, on: false });
  assert.equal((await post(ask)).status, 409);
});

test('the switch and the states reach other members, but nobody else starts your agent', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'goaal-review-relay-'));
  const server = await startRelay({ port: 0, directory });
  t.after(async () => { server.close(); await rm(directory, { recursive: true, force: true }); });
  const [ada, ben] = [await computer(t, 'ada'), await computer(t, 'ben')];
  const id = await ada.add('Shared work');
  const { code } = await ada.shares.share(ada.tabId, `http://127.0.0.1:${(server.address() as AddressInfo).port}`);
  const { tabId } = await ben.shares.join(code);
  const sync = async () => { for (const who of [ben, ada, ben]) { await who.shares.sync(); for (const share of (await who.shares.status()).shares) assert.equal(share.error, null); } };
  assert.equal((await ben.goal<{ tree: GoalSummary }>('get_goal_map', { tabId })).tree.reviewStep, true);

  await ben.ask(id);
  assert.equal((await ben.finish(id)).taskState, 'review');
  await sync();
  assert.equal((await ada.task(id)).state, 'review');
  ada.advance(5);
  assert.notEqual((await ada.goal('set_task_state', { nodeId: id, state: 'open' })).chatReopened, true);
  await sync();
  assert.equal((await ben.task(id, tabId)).state, 'open');
  assert.equal((await ben.chat('get_thread', { taskId: id })).thread.status, 'done', 'Ben decides when his agent starts again');

  await ada.goal('set_review_step', { tabId: ada.tabId, on: false });
  await sync();
  assert.equal('reviewStep' in (await ben.goal<{ tree: GoalSummary }>('get_goal_map', { tabId })).tree, false);
});

test('the CLI turns Review on, moves tasks and lists them', async t => {
  const one = await computer(t, 'one', false);
  const id = await one.add('Pack');
  const cli = async (...args: string[]) => (await promisify(execFile)(process.execPath, [fromRoot('cli', 'bin', 'goaal.ts'), '--data-dir', one.directory, ...args])).stdout;
  const fails = (...args: string[]) => cli(...args).then(() => '', (error: Error) => error.message);
  assert.match(await fails('task', 'review', id), /Review is off/);
  assert.match(await fails('task', 'review', id, '--back'), /cannot be sent back/);
  assert.equal(JSON.parse(await cli('goal', 'review', one.tabId, '--on')).reviewStep, true);
  await cli('task', 'review', id, '--agent', 'claude:max');
  const [shown, found, words, usage] = await Promise.all([
    cli('tree', one.tabId), cli('search', '--state', 'review'), cli('search', 'is:review', 'pack'), fails('goal', 'review', one.tabId),
  ]);
  assert.match(shown, /\[r\] Pack \(0%\)/);
  for (const output of [found, words]) assert.deepEqual(JSON.parse(output).results.map((result: { nodeId: string; state: string }) => [result.nodeId, result.state]), [[id, 'review']]);
  assert.match(usage, /--on or --off/);
  assert.equal(JSON.parse(await cli('task', 'review', id, '--back', '--reason', 'Again')).state, 'open');
  await cli('task', 'review', id);
  assert.equal(JSON.parse(await cli('goal', 'review', one.tabId, '--off')).movedOutOfReview, 1);
});
