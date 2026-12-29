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
