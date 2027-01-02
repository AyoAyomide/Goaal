// The web app's own copy of the agent tools: a short outline for agents, and everything for the console.
import { test, expect } from '@playwright/test';

test('an agent in the web app gets an outline that says what is missing, and can read one task in full', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('#save-status')).toHaveText('Saved to file');
  const result = await page.evaluate(async () => {
    const agent = window.GoalOrganogramAgent;
    await agent.execCLI('goaal goal create "Outline goal"');
    const call = async (name: string, args: object = {}) => await agent.callTool(name, args) as any;
    const open = (await call('add_task', { title: 'Open task' })).added.id;
    const done = (await call('add_task', { title: 'Done task' })).added.id;
    const part = (await call('add_task', { title: 'Part', parentId: open })).added.id;
    await call('set_notes', { nodeId: part, notes: 'A long note' });
    await call('toggle_task', { nodeId: done, completed: true });
    // As an agent asks: JSON-RPC.
    const ask = async (args: object) => (await agent.handleMCP({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'get_goal_map', arguments: args } }) as any).result.structuredContent;
    return { outline: await ask({}), finished: await ask({ finished: true }), one: await ask({ nodeId: part, detail: 'full' }), direct: await call('get_goal_map'), tree: await agent.execCLI('goaal tree') };
  });
  const titles = (node: any): unknown[] => [node.title, ...(node.children ?? []).map(titles)];
  expect(titles(result.outline.tree)).toEqual(['Outline goal', ['Open task', ['Part']]]);
  expect(result.outline.tree.finishedLeftOut).toBe(1);
  expect(JSON.stringify(result.outline)).not.toContain('A long note');
  expect(result.outline.leftOut).toMatch(/get_goal_map with its ID as nodeId and with detail full.*1 finished task is left out/);
  expect(titles(result.finished.tree)).toEqual(['Outline goal', ['Open task', ['Part']], ['Done task']]);
  expect(result.one.tree.notes).toBe('A long note');
  expect(result.one.path.map((step: any) => step.title)).toEqual(['Outline goal', 'Open task']);
  // The window's own functions give everything, as before.
  expect(titles(result.direct.tree)).toEqual(titles(result.finished.tree));
  expect(result.direct.tree.children[0].children[0].notes).toBe('A long note');
  expect(result.tree).toContain('Done task (100%)');
});
