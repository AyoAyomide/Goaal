import { test } from 'node:test';
import assert from 'node:assert/strict';
import { callGoalTool } from '../../server/goal-tools.ts';
import { SAMPLE_TAB_PREFIX, TEMPLATES } from '../../../app/src/templates.ts';
import type { GoalNode, Workspace } from '../../../app/src/types.ts';

function store(tabId: string, change?: (tree: GoalNode) => void) {
  const tree: GoalNode = structuredClone(TEMPLATES.webapp);
  change?.(tree);
  const workspace: Workspace = { tabs: [{ id: tabId, tree }] };
  const repository = {
    read: async () => ({ revision: 1, workspace }),
    update: async <T>(mutator: (value: Workspace) => T | Promise<T>) => mutator(workspace),
  };
  const create = (args: object) => callGoalTool(repository as unknown as Parameters<typeof callGoalTool>[0], 'create_goal', args);
  return { workspace, create, titles: () => workspace.tabs.map(tab => tab.tree.title) };
}
const sampleId = `${SAMPLE_TAB_PREFIX}1`;

test('a new goal starts empty and replaces the untouched sample goal', async () => {
  const { workspace, create, titles } = store(sampleId);
  await create({ title: 'Move house' });
  assert.deepEqual(titles(), ['Move house']);
  assert.deepEqual(workspace.tabs[0]!.tree.children, []);
  // A template is still there for whoever asks for it.
  await create({ title: 'Run', template: 'fitness' });
  assert.equal(workspace.tabs[1]!.tree.children!.length, 2);
});

test('a sample goal someone changed, or a goal made from the same template, is kept', async () => {
  const changes: ((tree: GoalNode) => void)[] = [
    tree => { tree.title = 'My app'; },
    tree => { tree.children![0]!.notes = 'Mine'; },
    tree => { tree.children![1]!.children![0]!.completed = true; },
    tree => { tree.children!.pop(); },
    tree => { tree.deadline = '2027-01-01T00:00:00.000Z'; },
  ];
  for (const change of changes) {
    const { workspace, create } = store(sampleId, change);
    await create({ title: 'Move house' });
    assert.equal(workspace.tabs.length, 2);
  }
  const made = store('tab_abc');
  await made.create({ title: 'Move house' });
  assert.deepEqual(made.titles(), ['Launch a Web App', 'Move house']);
});
