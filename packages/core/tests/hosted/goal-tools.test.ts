import { expect, it } from 'vitest';
import recorded from '../goal-tools-scenario.json';
import { runScenario } from '../goal-tools-scenario.ts';
import { person } from './helpers.ts';

it('every goal, task and note tool answers as on a computer', async () => {
  const sam = await person();
  const steps = await runScenario(sam.tool);
  expect(steps).toHaveLength(recorded.length);
  for (const [index, step] of JSON.parse(JSON.stringify(steps)).entries()) expect(step, `step ${index}: ${step.tool}`).toEqual(recorded[index]);
});

it('refuses what needs a chat or a file', async () => {
  const sam = await person();
  await sam.tool('create_goal', { title: 'One' });
  const { added } = await sam.tool('add_task', { title: 'Task' });
  await expect(sam.tool('set_task_state', { nodeId: added.id, state: 'open', reason: 'Again' })).rejects.toThrow(/Task chats are not available/);
  const file = { id: 'attachment_1', name: 'a.md', kind: 'markdown', mime: 'text/markdown', language: 'markdown', encoding: 'utf8', content: 'Hi', size: 2, createdAt: '2026-01-01T00:00:00.000Z' };
  await expect(sam.tool('import_workspace', { data: { title: 'With a file', attachments: [file] } })).rejects.toThrow(/Files on tasks/);
  expect((await sam.tool('list_goals')).goals).toHaveLength(1);
});
