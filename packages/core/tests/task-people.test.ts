// Who a task is for, and who worked on it: tools, claims, the inbox, merges and shared goals.
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import type { AddressInfo } from 'node:net';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { createChatRepository } from '../src/models/chat-repository.ts';
import { callChatTool } from '../src/tools/chat-tools.ts';
import type { ChatCheckpoint, ChatThread } from '../src/models/chat-schema.ts';
import { callGoalTool } from '../src/tools/goal-tools.ts';
import { callWorkTool } from '../src/tools/work-tools.ts';
import { startRelay } from '../src/local/relay.ts';
import { createShares } from '../src/local/share-sync.ts';
import { cleanWirePeople, MAX_WORKERS, parsePerson, readPerson, recordWorker, samePerson, validPeople } from '../src/shared/task-people.ts';
import { mergeWorkspace } from '../src/shared/merge.ts';
import { cloneWithFreshIds } from '../../app/src/app/model.ts';
import { fromRoot } from '../src/local/paths.ts';
import type { GoalNode } from '../src/shared/types.ts';

interface State { revision: number; agentId: string; thread: ChatThread; checkpointDraft: ChatCheckpoint; latestMessageId: string; taskNotSaved?: string }
interface Inbox { nothingNew?: boolean; readyTasks?: { taskId: string }[]; assignedTasks?: { taskId: string }[]; leave?: boolean }

async function computer(t: TestContext, name = 'one') {
  const directory = await mkdtemp(join(tmpdir(), `goaal-people-${name}-`));
  t.after(() => rm(directory, { recursive: true, force: true }));
  let time = Date.parse('2026-12-21T09:00:00.000Z');
  const chats = createChatRepository(directory, { now: () => time });
  const goal = async <T>(tool: string, args: Record<string, unknown> = {}) => await callGoalTool(chats.workspace, tool, args) as T;
  const chat = async <T = State>(tool: string, args: Record<string, unknown> = {}) => await callChatTool(chats, `goaal_chat_${tool}`, args) as T;
  const { tabId } = await goal<{ tabId: string }>('create_goal', { title: `Goal of ${name}` });
  return {
    directory, tabId, goal, chat, chats,
    shares: createShares(chats.workspace, { defaultRelay: '', name: async () => name }),
    advance: (minutes: number) => { time += minutes * 60_000; },
    add: async (title: string, args: Record<string, unknown> = {}) => (await goal<{ added: GoalNode }>('add_task', { tabId, title, ...args })).added.id,
    task: async (id: string): Promise<GoalNode> => {
      const { workspace } = await chats.workspace.read();
      const find = (node: GoalNode): GoalNode | undefined => node.id === id ? node : (node.children ?? []).map(find).find(Boolean);
      return workspace!.tabs.map(tab => find(tab.tree)).find(Boolean)!;
    },
    ask: (taskId: string) => chat('create_thread', { taskId, userId: 'user', request: 'Please do it.', acceptanceCriteria: ['Works'] }),
    claim: (taskId: string, agentName: string, extra: Record<string, unknown> = {}) => chat('claim_task', { taskId, expectedRevision: 1, providerHandle: 'claude', agentName, ...extra }),
  };
}

test('a person or agent is one text value that is checked', () => {
  assert.deepEqual(parsePerson('agent:claude:max'), { kind: 'agent', provider: 'claude', name: 'max' });
  assert.deepEqual(parsePerson('member/abc_1/person:Sam: the second'), { kind: 'person', name: 'Sam: the second', memberId: 'abc_1' });
  for (const bad of ['', 'max', 'claude:max', 'agent:claude', 'agent:Claude:max', 'agent:claude:max:1f9c', 'person:', 'person: Sam', 'member/x', 'member//person:Sam', 'member/a b/person:Sam', 'person:a\u202eb', 5, null]) {
    assert.equal(parsePerson(bad), null, String(bad));
  }
  assert.equal(readPerson('  person:  Sam   Rivera '), 'person:Sam Rivera');
  assert.throws(() => readPerson('max'), /agent:claude:max/);
  assert.ok(samePerson('agent:claude:max', 'agent:claude:Max'));
  assert.ok(!samePerson('agent:claude:max', 'agent:codex:max'));
  assert.ok(!samePerson('agent:claude:max', 'member/a/agent:claude:max'));
});

test('when two people assign one task at once, one whole value wins', () => {
  const task = (assignee?: string) => ({ id: 'a', title: 'A', ...(assignee ? { assignee } : {}) });
  assert.equal(mergeWorkspace(task('agent:claude:max'), task('agent:claude:nova'), task('agent:codex:max')).assignee, 'agent:claude:nova');
  assert.equal(mergeWorkspace(task(), task(), task('person:Sam')).assignee, 'person:Sam');
  // Clearing it here reaches the other side.
  assert.equal(JSON.parse(JSON.stringify(mergeWorkspace(task('person:Sam'), task(), task('person:Sam')))).assignee, undefined);
  // Workers added on both sides are all kept.
  const worked = (...ids: string[]) => ({ ...task(), workers: ids.map(id => ({ id, firstAt: '2026-01-01T00:00:00Z', lastAt: '2026-01-01T00:00:00Z' })) });
  assert.deepEqual(mergeWorkspace(task(), worked('person:Sam'), worked('agent:claude:max')).workers.map(worker => worker.id).sort(), ['agent:claude:max', 'person:Sam']);
});

test('one worker per agent, the list stays small, and bad values are refused', () => {
  const node: GoalNode = { id: 'a', title: 'A' };
  recordWorker(node, 'agent:claude:max', '2026-01-01T00:00:00.000Z');
  recordWorker(node, 'agent:claude:Max', '2026-01-02T00:00:00.000Z', true);
  assert.deepEqual(node.workers, [{ id: 'agent:claude:max', firstAt: '2026-01-01T00:00:00.000Z', lastAt: '2026-01-02T00:00:00.000Z', doneAt: '2026-01-02T00:00:00.000Z' }]);
  for (let index = 0; index < MAX_WORKERS; index++) recordWorker(node, `agent:claude:a${index}`, '2026-01-03T00:00:00.000Z');
  assert.equal(node.workers!.length, MAX_WORKERS);
  assert.ok(!node.workers!.some(worker => worker.id === 'agent:claude:max'), 'the oldest is dropped');
  assert.ok(validPeople(node));
  for (const bad of [{ assignee: 5 }, { assignee: '' }, { assignee: 'x'.repeat(301) }, { workers: {} }, { workers: [null] }, { workers: [{ id: 'person:Sam', firstAt: 'x', lastAt: 'y' }] }]) assert.ok(!validPeople(bad));
  const [first] = node.workers!;
  const imported = cloneWithFreshIds({ ...node, assignee: 'person:Sam', workers: [first, first, { ...first, id: 'nobody' }, { ...first, id: 'person:Sam', lastAt: 'x' }] });
  assert.equal(imported.assignee, 'person:Sam');
  assert.deepEqual(imported.workers, [first], 'an import keeps the workers that are valid');
});

test('assign, find, clear and finish a task with the goal tools', async t => {
  const one = await computer(t);
  const first = await one.add('First', { assignee: 'agent:claude:max' });
  const second = await one.add('Second @max');
  assert.equal((await one.goal<{ assignee: string }>('assign_task', { nodeId: second, assignee: 'person:Sam Rivera' })).assignee, 'person:Sam Rivera');
  const search = async (args: Record<string, unknown>) => (await one.goal<{ results: { nodeId: string }[] }>('search_tasks', args)).results.map(result => result.nodeId);
  assert.deepEqual(await search({ assignee: 'agent:claude:max' }), [first]);
  assert.deepEqual(await search({ query: '@max' }), [second, first], 'text in a title still matches');
  assert.deepEqual(await search({ query: '@riv second' }), [second]);
  assert.deepEqual(await search({ query: 'second', assignee: 'agent:claude:max' }), []);
  await assert.rejects(one.goal('search_tasks'), /query, assignee or state/);
  await assert.rejects(one.goal('assign_task', { nodeId: first, assignee: 'max' }), /agent:claude:max/);
  await assert.rejects(one.goal('assign_task', { nodeId: first }), /assignee/);

  await one.goal('assign_task', { nodeId: second, assignee: null });
  assert.equal((await one.task(second)).assignee, undefined);
  await one.goal('toggle_task', { nodeId: first, completed: true, by: 'agent:codex:nova' });
  const [worker] = (await one.task(first)).workers!;
  assert.equal(worker.id, 'agent:codex:nova');
  assert.ok(worker.doneAt);
  await one.goal('toggle_task', { nodeId: second, completed: false, by: 'agent:codex:nova' });
  assert.equal((await one.task(second)).workers, undefined, 'reopening is not working on it');
});

test('a backup keeps who worked on each task', async t => {
  const one = await computer(t);
  const taskId = await one.add('Done');
  await one.goal('toggle_task', { nodeId: taskId, completed: true, by: 'agent:claude:max' });
  const { workers } = await one.task(taskId);
  const data = await one.goal<Record<string, unknown>>('export_workspace');
  for (const mode of ['append_tab', 'replace']) {
    const { importedTabIds: [tabId] } = await one.goal<{ importedTabIds: string[] }>('import_workspace', { data, mode });
    const { tree } = await one.goal<{ tree: GoalNode }>('get_goal_map', { tabId });
    assert.deepEqual(tree.children![0].workers, workers, mode);
  }
});

test('only the assignee can claim, and claiming and finishing record the agent', async t => {
  const one = await computer(t);
  const taskId = await one.add('Build it', { assignee: 'agent:claude:max' });
  await one.ask(taskId);
  await assert.rejects(one.claim(taskId, 'nova'), /assigned to max \(claude\).*reassign/s);
  await assert.rejects(one.claim(taskId, 'max', { providerHandle: 'codex' }), /assigned to max \(claude\)/);
  assert.equal((await one.task(taskId)).workers, undefined, 'a refused claim leaves no trace');

  let state = await one.claim(taskId, 'Max');
  assert.equal(state.taskNotSaved, undefined);
  assert.deepEqual((await one.task(taskId)).workers, [{ id: 'agent:claude:Max', firstAt: '2026-12-21T09:00:00.000Z', lastAt: '2026-12-21T09:00:00.000Z' }]);

  one.advance(1);
  const owner = () => ({ taskId, expectedRevision: state.revision, agentId: state.agentId, leaseId: state.thread.lease!.id });
  const checkpoint = { ...state.checkpointDraft, throughMessageId: state.latestMessageId, summary: 'Half done.', nextStep: 'Finish it.' };
  await assert.rejects(one.chat('release_task', { ...owner(), checkpoint, nextAgent: 'nova' }), /assigned to max.*nova/s);
  const finished = await one.chat('complete_task', { ...owner(), checkpoint: { ...checkpoint, nextStep: null, checks: [{ name: 'Works', command: null, result: 'passed', evidence: 'Ran it.' }] } });
  assert.equal(finished.thread.status, 'done');
  assert.equal((await one.task(taskId)).workers![0].doneAt, '2026-12-21T09:01:00.000Z');

  const forPerson = await one.add('Sign it', { assignee: 'person:max' });
  await one.ask(forPerson);
  await assert.rejects(one.claim(forPerson, 'max'), /assigned to max\. Leave it/);
  await one.goal('assign_task', { nodeId: forPerson, assignee: null });
  state = await one.claim(forPerson, 'nova');
  assert.equal(state.thread.status, 'in_progress');
});

test('the inbox offers an assigned task to its assignee only', async t => {
  const one = await computer(t);
  const taskId = await one.add('Build it', { assignee: 'agent:claude:max' });
  const waiting = await one.add('No chat yet', { assignee: 'agent:claude:max' });
  await one.ask(taskId);
  const start = (agentName: string) => one.chat<{ agentId: string }>('on_call', { action: 'start', goalId: one.tabId, providerHandle: 'claude', agentName });
  const [max, nova] = [await start('max'), await start('nova')];
  const box = await one.chat<Inbox>('inbox', { agentId: max.agentId });
  assert.deepEqual(box.readyTasks!.map(task => task.taskId), [taskId]);
  assert.deepEqual(box.assignedTasks!.map(task => task.taskId), [waiting]);
  const other = await one.chat<Inbox>('inbox', { agentId: nova.agentId });
  assert.equal(other.readyTasks, undefined);
  assert.equal(other.assignedTasks, undefined);

  // The assignment asks for the work, so it is offered until someone starts it. On call still ends in time.
  await one.chat('cancel_task', { taskId, expectedRevision: 1, userId: 'user', reason: 'Not needed.' });
  let last: Inbox = {};
  for (let check = 0; check < 6; check++) { one.advance(10); last = await one.chat<Inbox>('inbox', { agentId: max.agentId }); }
  assert.equal(last.nothingNew, undefined);
  assert.deepEqual(last.assignedTasks!.map(task => task.taskId), [waiting]);
  assert.equal(last.leave, undefined);
});

test('in a shared goal, two agents called max are two workers, and a member cannot start your agent', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'goaal-people-relay-'));
  const server = await startRelay({ port: 0, directory });
  t.after(async () => { server.close(); await rm(directory, { recursive: true, force: true }); });
  const [ada, ben] = [await computer(t, 'ada'), await computer(t, 'ben')];
  const taskId = await ada.add('Shared work', { assignee: 'agent:claude:max' });
  const { code } = await ada.shares.share(ada.tabId, `http://127.0.0.1:${(server.address() as AddressInfo).port}`);
  const joined = await ben.shares.join(code);
  const benId = joined.memberId!;
  const sync = async () => {
    for (const who of [ben, ada, ben]) {
      await who.shares.sync();
      for (const share of (await who.shares.status()).shares) assert.equal(share.error, null);
    }
  };

  // Ada's max is somebody else's agent for Ben.
  const seen = (await ben.task(taskId)).assignee!;
  const adaId = parsePerson(seen)!.memberId!;
  assert.equal(seen, `member/${adaId}/agent:claude:max`);
  await ben.ask(taskId);
  await assert.rejects(ben.claim(taskId, 'max'), /another member/);

  // Both have a max; each sees its own without a member ID.
  await ada.goal('toggle_task', { nodeId: taskId, completed: true, by: 'agent:claude:max' });
  await ben.goal('toggle_task', { nodeId: taskId, completed: true, by: 'agent:claude:max' });
  await sync();
  const ids = async (who: typeof ada) => (await who.task(taskId)).workers!.map(worker => worker.id).sort();
  assert.deepEqual(await ids(ada), ['agent:claude:max', `member/${benId}/agent:claude:max`]);
  assert.deepEqual(await ids(ben), ['agent:claude:max', `member/${adaId}/agent:claude:max`]);

  // Ada assigns Ben's max. It arrives as Ben's own agent, but the inbox does not mention it.
  const next = await ada.add('For Ben', { assignee: `member/${benId}/agent:claude:max` });
  await sync();
  assert.equal((await ben.task(next)).assignee, 'agent:claude:max');
  const { agentId } = await ben.chat<{ agentId: string }>('on_call', { action: 'start', goalId: joined.tabId, providerHandle: 'claude', agentName: 'max' });
  const box = await ben.chat<Inbox>('inbox', { agentId });
  assert.equal(box.assignedTasks, undefined);
  assert.ok(!box.readyTasks?.some(task => task.taskId === next));

  // Nothing is sent back and forth once both agree.
  const version = async () => (await ada.shares.status()).shares[0].lastSyncAt && JSON.stringify((await ada.task(taskId)).workers);
  const before = await version();
  await sync();
  assert.equal(await version(), before);
});

test('after joining again, your agent is still yours, and a task from another member still needs a yes after sharing ends', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'goaal-people-relay-'));
  const server = await startRelay({ port: 0, directory });
  t.after(async () => { server.close(); await rm(directory, { recursive: true, force: true }); });
  const [ada, ben] = [await computer(t, 'ada'), await computer(t, 'ben')];
  const { code } = await ada.shares.share(ada.tabId, `http://127.0.0.1:${(server.address() as AddressInfo).port}`);
  const sync = async () => {
    for (const who of [ben, ada, ben, ada]) {
      await who.shares.sync();
      for (const share of (await who.shares.status()).shares) assert.equal(share.error, null);
    }
  };
  const taskId = await ada.add('For Ben');
  let joined = await ben.shares.join(code);
  await ada.goal('assign_task', { nodeId: taskId, assignee: `member/${joined.memberId}/agent:claude:max` });
  await sync();
  const ids = [joined.memberId!];
  // Leaving first, and then just deleting the goal here.
  for (const leave of [true, false]) {
    if (leave) await ben.shares.leave(joined.tabId);
    await ben.goal('close_goal', { tabId: joined.tabId });
    if (!leave) await ben.shares.sync();
    joined = await ben.shares.join(code);
    assert.ok(!ids.includes(joined.memberId!));
    ids.push(joined.memberId!);
    assert.equal((await ben.task(taskId)).assignee, 'agent:claude:max');
    await sync();
    assert.equal((await ada.task(taskId)).assignee, `member/${joined.memberId}/agent:claude:max`, 'others see the new ID');
  }
  // Ada still picks an ID from before.
  await ada.goal('assign_task', { nodeId: taskId, assignee: `member/${ids[0]}/agent:claude:max` });
  await sync();
  await sync(); // Ben's computer answers with the new ID on its next sync.
  assert.equal((await ben.task(taskId)).assignee, 'agent:claude:max');
  assert.equal((await ada.task(taskId)).assignee, `member/${ids[2]}/agent:claude:max`);

  const { agentId } = await ben.chat<{ agentId: string }>('on_call', { action: 'start', goalId: joined.tabId, providerHandle: 'claude', agentName: 'max' });
  const box = async () => { ben.advance(10); return (await ben.chat<Inbox>('inbox', { agentId })).assignedTasks?.map(task => task.taskId); };
  assert.equal(await box(), undefined, 'another member may have assigned it');
  await ben.shares.leave(joined.tabId);
  assert.equal(await box(), undefined, 'the task is still from another member');
  await assert.rejects(callWorkTool(ben.chats, 'claim_task', { taskId, providerHandle: 'claude', agentName: 'max' }), /is or was shared/);
  await ben.ask(taskId);
  assert.equal((await ben.claim(taskId, 'max')).thread.status, 'in_progress');
});

test('people another member may not send are taken out', () => {
  const at = '2026-01-01T00:00:00Z';
  const good = { id: 'member/a/person:Ann', firstAt: at, lastAt: at };
  const tree = {
    assignee: 'agent:claude:max', // Would pass as an agent of this computer.
    workers: [good, good, { id: 'person:You', firstAt: at, lastAt: at }, null, { id: 'member/a/person:Bo', firstAt: 5 }],
    children: [{ assignee: 'member/a/agent:claude:max', workers: 'x' }, { assignee: { x: 1 } }, null],
  };
  cleanWirePeople(tree);
  assert.deepEqual(tree, { workers: [good], children: [{ assignee: 'member/a/agent:claude:max' }, {}, null] });
});

test('the CLI assigns, lists and clears', async t => {
  const one = await computer(t);
  const taskId = await one.add('Pack');
  const cli = async (...args: string[]) => (await promisify(execFile)(process.execPath, [fromRoot('packages', 'cli', 'bin', 'goaal.ts'), '--data-dir', one.directory, ...args])).stdout;
  await cli('task', 'assign', taskId, '--agent', 'claude:max');
  const [tree, found, usage] = await Promise.all([
    cli('tree', one.tabId), cli('search', '--agent', 'claude:max'),
    cli('task', 'assign', taskId).then(() => '', (error: Error) => error.message),
  ]);
  assert.match(tree, /Pack.*→ max \(claude\)/);
  assert.equal(JSON.parse(found).results[0].nodeId, taskId);
  assert.match(usage, /--agent, --person or --clear/);
  await cli('task', 'assign', taskId, '--clear');
  assert.equal((await one.task(taskId)).assignee, undefined);
});
