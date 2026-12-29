// Who a task is for, and who worked on it: tools, claims, the inbox, merges and shared goals.
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { goaal } from './program.ts';
import type { ChatCheckpoint, ChatThread } from '../src/models/chat-schema.ts';
import type { GoalNode } from '../src/shared/types.ts';

interface State { revision: number; agentId: string; thread: ChatThread; checkpointDraft: ChatCheckpoint; latestMessageId: string; taskNotSaved?: string }

async function computer(t: TestContext, name = 'one') {
  const one = goaal(t, { name });
  const goal = <T>(tool: string, args: Record<string, unknown> = {}) => one.tool<T>(tool, args);
  const chat = <T = State>(tool: string, args: Record<string, unknown> = {}) => one.tool<T>(`goaal_chat_${tool}`, args);
  const { tabId } = await goal<{ tabId: string }>('create_goal', { title: `Goal of ${name}` });
  return {
    ...one, tabId, goal, chat,
    advance: (minutes: number) => one.wait(minutes * 60),
    add: async (title: string, args: Record<string, unknown> = {}) => (await goal<{ added: GoalNode }>('add_task', { tabId, title, ...args })).added.id,
    task: async (id: string): Promise<GoalNode> => {
      const { workspace } = await one.read();
      const find = (node: GoalNode): GoalNode | undefined => node.id === id ? node : (node.children ?? []).map(find).find(Boolean);
      return workspace!.tabs.map(tab => find(tab.tree)).find(Boolean)!;
    },
    ask: (taskId: string) => chat('create_thread', { taskId, userId: 'user', request: 'Please do it.', acceptanceCriteria: ['Works'] }),
    claim: (taskId: string, agentName: string, extra: Record<string, unknown> = {}) => chat('claim_task', { taskId, expectedRevision: 1, providerHandle: 'claude', agentName, ...extra }),
  };
}

test('Goaal knows a connected agent before it does anything, and gives it its fixed name', async t => {
  const one = goaal(t, { agent: 'claude-code' });
  const { tabId, rootId } = await one.tool<{ tabId: string; rootId: string }>('create_goal', { title: 'Move' });
  const read = async () => (await one.api<{ agents: object[] }>('GET', 'seen-agents')).body.agents;
  const claudeCode = { provider: 'claude-code', name: 'Claude Code', group: 'code', connected: true };
  assert.deepEqual(await read(), [claudeCode]);
  const { agentId } = await one.tool<{ agentId: string }>('claim_task', { taskId: rootId, providerHandle: 'claude', agentName: 'Claude' });
  assert.match(agentId, /^claude-code:Claude Code:/);
  // The goaal command says itself who it is, and that it is a bot.
  const { added } = await one.tool<{ added: GoalNode }>('add_task', { tabId, title: 'Pack' });
  const { agentId: bot } = await one.cli<{ agentId: string }>('task', 'start', added.id, '--provider', 'robo', '--name', 'nova', '--bot');
  assert.match(bot, /^robo:nova:/);
  assert.deepEqual(await read(), [claudeCode, { provider: 'robo', name: 'nova', group: 'bots', connected: false }]);
});

test('a bot stays a bot, and work is saved under the agent that did it', async t => {
  const one = goaal(t, { agent: 'claude-code' });
  const { tabId } = await one.tool<{ tabId: string }>('create_goal', { title: 'Move' });
  const add = async (args: object = {}) => (await one.tool<{ added: GoalNode }>('add_task', { tabId, title: 'Pack', ...args })).added.id;
  const claim = async (providerHandle: string, agentName: string, args: object = {}, task: object = {}) =>
    (await one.tool<{ agentId: string }>('claim_task', { taskId: await add(task), providerHandle, agentName, ...args })).agentId;
  const groupOf = async (name: string) => (await one.api<{ agents: { name: string; group: string }[] }>('GET', 'seen-agents')).body.agents.find(agent => agent.name === name)?.group;

  await claim('robo', 'nova', { bot: true });
  await claim('robo', 'nova');
  assert.equal(await groupOf('nova'), 'bots');
  await claim('robo', 'nova', { bot: false });
  assert.equal(await groupOf('nova'), 'code');
  // The app itself stays where it is.
  assert.match(await claim('claude', 'claude', { bot: true }), /^claude-code:Claude Code bot:/);
  assert.deepEqual([await groupOf('Claude Code'), await groupOf('Claude Code bot')], ['code', 'bots']);
  // One that says it later, with the ID that it has.
  const zed = await claim('claude', 'zed');
  await one.tool('goaal_chat_on_call', { action: 'start', goalId: tabId, providerHandle: 'claude', agentName: 'zed', agentId: zed, bot: true });
  assert.equal(await groupOf('zed'), 'bots');
  const plain = await claim('claude', 'claude');
  const { agentId } = await one.tool<{ agentId: string }>('goaal_chat_on_call', { action: 'start', goalId: tabId, providerHandle: 'claude', agentName: 'claude', agentId: plain, bot: true });
  assert.match(agentId, /^claude-code:Claude Code bot:/);

  const did = async (by: string) => {
    const id = await add();
    await one.tool('toggle_task', { nodeId: id, completed: true, by });
    return (await one.read()).workspace!.tabs[0]!.tree.children!.find(node => node.id === id)!.workers!.at(-1)!.id;
  };
  assert.deepEqual([await did('agent:robo:nova'), await did('agent:claude:max')], ['agent:robo:nova', 'agent:claude-code:max']);
});

test('names, tasks and agent IDs from before the fixed handles still work', async t => {
  const one = goaal(t, { agent: 'claude-code' });
  const { tabId } = await one.tool<{ tabId: string }>('create_goal', { title: 'Move' });
  const add = async (title: string, assignee?: string) => (await one.tool<{ added: GoalNode }>('add_task', { tabId, title, ...(assignee ? { assignee } : {}) })).added.id;
  interface Claimed { agentId: string; claim: { id: string } }
  const claim = (taskId: string, providerHandle: string, agentName: string, args: object = {}) => one.tool<Claimed>('claim_task', { taskId, providerHandle, agentName, ...args });

  assert.match((await claim(await add('a', 'agent:claude:Claude'), 'claude', 'Claude')).agentId, /^claude-code:Claude Code:/);
  assert.match((await claim(await add('b', 'agent:claude:claude-1'), 'claude', 'claude-1')).agentId, /^claude-code:claude-1:/);

  // The goaal command takes an agent at its word, so this ID is as they were before.
  const { agentId: old } = await one.cli<Claimed>('task', 'start', await add('c'), '--provider', 'claude', '--name', 'max');
  assert.match(old, /^claude:max:/);
  await one.tool('goaal_chat_on_call', { action: 'start', goalId: tabId, providerHandle: 'claude-code', agentName: 'max', agentId: old });
  const task = await add('d', 'agent:claude-code:max');
  const { assignedTasks } = await one.tool<{ assignedTasks: { taskId: string }[] }>('goaal_chat_inbox', { agentId: old });
  assert.deepEqual(assignedTasks.map(({ taskId }) => taskId), [task]);
  assert.equal((await claim(task, 'claude-code', 'max', { agentId: old })).agentId, old);

  // Search finds what an agent may claim.
  const mine = await add('Fly', 'agent:claude:max');
  const { results } = await one.tool<{ results: { nodeId: string }[] }>('search_tasks', { query: 'fly', assignee: 'agent:claude-code:max' });
  assert.deepEqual(results.map(({ nodeId }) => nodeId), [mine]);

  // A hand-off by handle, and a post to the name from before.
  const own = await add('e', 'agent:claude-code:Claude Code');
  await one.tool('goaal_chat_create_thread', { taskId: own, userId: 'me', request: 'Help', acceptanceCriteria: ['Done'] });
  const { agentId, claim: { id: claimId } } = await claim(own, 'claude', 'claude');
  await assert.rejects(one.tool('hand_off_task', { taskId: own, agentId, claimId, summary: 's', nextStep: 'n', nextAgent: '@neon' }), /cannot go to neon/);
  await one.tool('hand_off_task', { taskId: own, agentId, claimId, summary: 's', nextStep: 'n', nextAgent: '@claude-code' });
  await one.tool('goaal_chat_append_message', { taskId: own, authorKind: 'user', authorId: 'me', type: 'question', body: '@claude please review', clientRequestId: 'q1' });
  const { mentions } = await one.tool<{ mentions: { body: string }[] }>('goaal_chat_inbox', { agentId, goalId: tabId });
  assert.deepEqual(mentions.map(({ body }) => body), ['@claude please review']);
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
  const [started] = (await one.task(taskId)).workers!;
  assert.deepEqual(started, { id: 'agent:claude:Max', firstAt: started.firstAt, lastAt: started.firstAt });
  assert.ok(Math.abs(Date.now() - Date.parse(started.firstAt)) < 10_000);

  one.advance(1);
  const owner = () => ({ taskId, expectedRevision: state.revision, agentId: state.agentId, leaseId: state.thread.lease!.id });
  const checkpoint = { ...state.checkpointDraft, throughMessageId: state.latestMessageId, summary: 'Half done.', nextStep: 'Finish it.' };
  await assert.rejects(one.chat('release_task', { ...owner(), checkpoint, nextAgent: 'nova' }), /assigned to max.*nova/s);
  const finished = await one.chat('complete_task', { ...owner(), checkpoint: { ...checkpoint, nextStep: null, checks: [{ name: 'Works', command: null, result: 'passed', evidence: 'Ran it.' }] } });
  assert.equal(finished.thread.status, 'done');
  const [ended] = (await one.task(taskId)).workers!;
  assert.ok(Date.parse(ended.doneAt!) - Date.parse(ended.firstAt) >= 60_000);

  const forPerson = await one.add('Sign it', { assignee: 'person:max' });
  await one.ask(forPerson);
  await assert.rejects(one.claim(forPerson, 'max'), /assigned to max\. Leave it/);
  await one.goal('assign_task', { nodeId: forPerson, assignee: null });
  state = await one.claim(forPerson, 'nova');
  assert.equal(state.thread.status, 'in_progress');
});
