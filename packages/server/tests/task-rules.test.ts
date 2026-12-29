// Rules on goals and tasks: who can set them, how agents get and answer them, and shared goals.
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { goaal } from './program.ts';
import type { GoalNode } from '../src/shared/types.ts';

const MAX = { providerHandle: 'claude', agentName: 'max' };
const BY = 'agent:claude:max';
interface View { ruleId: string; text: string; addedBy: string; from?: string }

async function setup(t: TestContext, name = 'one') {
  const one = goaal(t, { name });
  const { tool: goal, tool: work } = one;
  const chat = (tool: string, args: Record<string, unknown>) => one.tool(`goaal_chat_${tool}`, args);
  const { tabId, rootId } = await goal('create_goal', { title: 'Rules', rules: ["Don't push to main"], by: BY });
  const add = async (title: string, more: Record<string, unknown> = {}): Promise<string> => (await goal('add_task', { tabId, title, ...more })).added.id;
  const claim = async (taskId: string) => {
    const claimed = await work('claim_task', { taskId, ...MAX });
    return { claimed, mine: { taskId, agentId: claimed.agentId, claimId: claimed.claim.id } };
  };
  const node = async (id: string): Promise<GoalNode> => {
    const find = (item: GoalNode): GoalNode | undefined => item.id === id ? item : (item.children ?? []).map(find).find(Boolean);
    return (await one.read()).workspace.tabs.map(tab => find(tab.tree)).find(Boolean)!;
  };
  const goalWork = async () => (await one.api<{ work: { taskId: string; status: string; rules?: { text: string; followed: boolean; note: string }[] }[] }>('GET', `work?goalId=${tabId}`)).body.work;
  return { ...one, tabId, rootId, goal, work, chat, add, claim, node, goalWork };
}

test('an agent plans a goal with rules, and another agent cannot finish a task without answering each one', async t => {
  const { goalWork, add, claim, work, goal } = await setup(t);
  const parent = await add('Page', { rules: ['Run the tests first'], by: BY });
  const taskId = await add('Write it', { parentId: parent });
  const { claimed, mine } = await claim(taskId);
  assert.deepEqual(claimed.rules.map(({ text, addedBy, from }: View) => [text, addedBy, from]), [["Don't push to main", 'max (claude)', 'Rules'], ['Run the tests first', 'max (claude)', 'Page']]);
  assert.equal((await work('save_progress', { ...mine, summary: 'Half.', nextStep: 'More.' })).rules.length, 2, 'reminded with every save');
  const [push, tests] = claimed.rules.map((rule: View) => rule.ruleId);

  await assert.rejects(work('finish_task', { ...mine, summary: 'Done.' }), /answer each rule.*Don't push to main.*Run the tests first/s);
  await assert.rejects(work('finish_task', { ...mine, summary: 'Done.', rules: [{ ruleId: push, followed: true, note: 'Used dev.' }] }), /Missing: \[\{"ruleId":"[^"]+","text":"Run the tests first"\}\]/);
  await assert.rejects(work('finish_task', { ...mine, summary: 'Done.', rules: [{ ruleId: 'rule_other', followed: true, note: 'x' }] }), /Not a rule of this task/);
  await assert.rejects(goal('toggle_task', { nodeId: taskId, completed: true, by: BY }), /finish_task with rules/);
  assert.equal((await work('get_task_work', { taskId })).status, 'in_progress');

  const rules = [{ ruleId: push, followed: true, note: 'Used dev.' }, { ruleId: tests, followed: true, note: '40 passed.' }];
  const done = await work('finish_task', { ...mine, summary: 'Done.', rules });
  assert.equal(done.task.state, 'complete');
  assert.deepEqual((await goalWork())[0].rules!.map(({ text, followed, note }) => [text, followed, note]), [["Don't push to main", true, 'Used dev.'], ['Run the tests first', true, '40 passed.']]);
});
