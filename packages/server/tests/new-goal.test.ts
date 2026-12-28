import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { goaal } from './program.ts';
import { SAMPLE_TAB_PREFIX, TEMPLATES } from '../src/shared/templates.ts';
import type { GoalNode } from '../src/shared/types.ts';

async function store(t: TestContext, tabId: string, change?: (tree: GoalNode) => void) {
  const tree: GoalNode = structuredClone(TEMPLATES.webapp);
  change?.(tree);
  const { update, tool, read } = goaal(t, { name: 'new-goal' });
  await update(workspace => { workspace.tabs = [{ id: tabId, tree }]; });
  const tabs = async () => (await read()).workspace.tabs;
  return { tabs, create: (args: Record<string, unknown>) => tool('create_goal', args), titles: async () => (await tabs()).map(tab => tab.tree.title) };
}
const sampleId = `${SAMPLE_TAB_PREFIX}1`;

test('a new goal starts empty and replaces the untouched sample goal', async t => {
  const { tabs, create, titles } = await store(t, sampleId);
  await create({ title: 'Move house' });
  assert.deepEqual(await titles(), ['Move house']);
  assert.deepEqual((await tabs())[0]!.tree.children, []);
  // A template is still there for whoever asks for it.
  await create({ title: 'Run', template: 'fitness' });
  assert.equal((await tabs())[1]!.tree.children!.length, 2);
});

test('a sample goal someone changed, or a goal made from the same template, is kept', async t => {
  const changes: ((tree: GoalNode) => void)[] = [
    tree => { tree.title = 'My app'; },
    tree => { tree.children![0]!.notes = 'Mine'; },
    tree => { tree.children![1]!.children![0]!.completed = true; },
    tree => { tree.children!.pop(); },
    tree => { tree.deadline = '2027-01-01T00:00:00.000Z'; },
  ];
  for (const change of changes) {
    const { tabs, create } = await store(t, sampleId, change);
    await create({ title: 'Move house' });
    assert.equal((await tabs()).length, 2);
  }
  const made = await store(t, 'tab_abc');
  await made.create({ title: 'Move house' });
  assert.deepEqual(await made.titles(), ['Launch a Web App', 'Move house']);
});
