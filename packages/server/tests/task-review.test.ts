// The optional review step: Open, Review, Complete, and work that is sent back.
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { goaal } from './program.ts';
import type { ChatCheckpoint, ChatThread } from '../src/models/chat-schema.ts';
import type { GoalSummary } from '../src/tools/goal-tools.ts';
import type { GoalNode } from '../src/shared/types.ts';

interface State { task: { node: { state: string } }; revision: number; agentId: string; thread: ChatThread; checkpointDraft: ChatCheckpoint; latestMessageId: string; taskState?: string }
interface Moved { state: string; goalProgress: number; taskProgress: number; chatReopened?: boolean }
interface Inbox { readyTasks?: { taskId: string }[]; assignedTasks?: { taskId: string }[]; leave?: boolean }

async function computer(t: TestContext, name = 'one', review = true) {
  const one = goaal(t, { name });
  const goal = <T = Moved>(tool: string, args: Record<string, unknown> = {}) => one.tool<T>(tool, args);
  const chat = <T = State>(tool: string, args: Record<string, unknown> = {}) => one.tool<T>(`goaal_chat_${tool}`, args);
  const { tabId } = await goal<{ tabId: string }>('create_goal', { title: `Goal of ${name}` });
  if (review) await goal('set_review_step', { tabId, on: true });
  const map = async () => await goal<{ note?: string; tree: GoalSummary }>('get_goal_map', { tabId, detail: 'full' });
  return {
    ...one, tabId, goal, chat, map,
    advance: (minutes: number) => one.wait(minutes * 60),
    add: async (title: string, args: Record<string, unknown> = {}) => (await goal<{ added: GoalNode }>('add_task', { tabId, title, ...args })).added.id,
    task: async (id: string, goalId = tabId): Promise<GoalSummary> => {
      const { tree } = await goal<{ tree: GoalSummary }>('get_goal_map', { tabId: goalId, detail: 'full' });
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
