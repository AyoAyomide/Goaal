import { test, expect } from '@playwright/test';
import { createWorkspaceRepository } from '../../../core/src/models/workspace-repository.ts';
import { TEST_DATA } from './test-data.ts';

test('shared task cards, clipboard, search, notes and console agree after sharing and reload', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.goto('/');
  const saved = () => expect(page.locator('#save-status')).toHaveText('Saved to file');
  const cli = (command: string) => page.evaluate(input => window.GoalOrganogramAgent.execCLI(input), command);
  await saved();
  await cli('goaal goal create "Shared ID check"');
  await cli('goaal task add "Shared target"');
  await saved();
  const tab = await page.getByRole('tab', { selected: true }).getAttribute('data-select-tab');
  const target = page.locator('[data-node-card]', { hasText: 'Shared target' });
  const node = await target.getAttribute('data-node-card');
  const old = await target.locator('button[data-copy-text^="gl_"]').getAttribute('data-copy-text');
  const repository = createWorkspaceRepository(TEST_DATA);
  await repository.enableSharedIds(tab!);
  const button = target.locator('button[data-copy-text^="gl_"]');
  await expect.poll(async () => (await repository.read()).workspace!.tabs.find(item => item.id === tab)!.tree.sharedIds).toBe(true);
  const id = (await button.getAttribute('data-copy-text'))!;
  expect(id, 'sharing keeps the number').toBe(old);
  await button.click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(id);
  await cli(`goaal task add "Linked child" --parent ${id.toLowerCase()}`);
  const child = page.locator('[data-node-card]', { hasText: 'Linked child' });
  const childId = (await child.locator('button[data-copy-text^="gl_"]').getAttribute('data-copy-text'))!;
  expect(childId).toMatch(/^gl_[a-z]{3}\d*$/);
  expect(childId).not.toBe(id);
  const notes = `[Shared](#${id}) and [full](#${node})`;
  await page.evaluate(args => window.GoalOrganogramAgent.callTool('set_notes', args), { nodeId: childId, notes });
  await saved();
  await page.reload();
  await saved();
  await expect(button).toHaveText(id);
  expect(await cli(`goaal search ${id}`)).toContain(`[${id}] Shared ID check › Shared target`);
  for (const query of [id, id.toUpperCase()]) {
    await page.keyboard.press('ControlOrMeta+k');
    await page.locator('#search-input').fill(query);
    const hit = page.locator('#search-results [role="option"]').first();
    await expect(hit).toContainText(id);
    await expect(hit).toContainText('Shared target');
    await page.keyboard.press('Enter');
    await expect(target).toHaveAttribute('data-highlighted', 'true');
  }
  await child.locator('[data-node-title]').click();
  const links = page.locator(`[data-notes-preview] button[data-task-node="${node}"]`);
  await expect(links).toHaveCount(2);
  await links.first().click();
  await expect(target).toHaveAttribute('data-highlighted', 'true');
});

test('when a shared goal has the letters of yours, a message offers new ones and the old ID still works', async ({ page }) => {
  await page.goto('/');
  const saved = () => expect(page.locator('#save-status')).toHaveText('Saved to file');
  await saved();
  const made = await page.evaluate(() => {
    const call = window.GoalOrganogramAgent.callTool;
    return Promise.resolve(call('create_goal', { title: 'Clash mine' }));
  }) as { tabId: string };
  await page.evaluate(args => window.GoalOrganogramAgent.callTool('add_task', args), { tabId: made.tabId, title: 'Clash task' });
  await saved();
  const repository = createWorkspaceRepository(TEST_DATA);
  const goal = async (title: string) => (await repository.read()).workspace!.tabs.find(tab => tab.tree.title === title)?.tree;
  await expect.poll(async () => (await goal('Clash mine'))?.children?.length).toBe(1);
  const { code } = (await goal('Clash mine'))!;
  await repository.update(ws => {
    ws.tabs.push({ id: 'tab_clash', tree: { id: 'node_clash', title: 'Clash team', code, sharedIds: true, children: [{ id: 'node_clash_task', title: 'Team task', number: 1 }] } });
  });
  const message = page.locator('#goal-clash');
  await expect(message).toContainText(`Clash mine and Clash team both use gl_${code}.`);
  // "Keep both" hides it, also after a reload.
  await message.getByRole('button', { name: 'Keep both' }).click();
  await expect(message).toHaveCount(0);
  await page.reload();
  await saved();
  await expect(page.getByRole('tab', { name: /Clash team/ })).toBeVisible();
  await expect(message).toHaveCount(0);
  await page.evaluate(() => localStorage.removeItem('goal_organogram_kept_clashes'));
  await page.reload();
  await message.getByRole('button', { name: 'Change mine' }).click();
  await expect(message).toHaveCount(0);
  await saved();
  await expect.poll(async () => (await goal('Clash mine'))!.code).not.toBe(code);
  expect((await goal('Clash team'))!.code).toBe(code);
  // The old ID finds both tasks, with the ID each has now.
  await page.keyboard.press('ControlOrMeta+k');
  await page.locator('#search-input').fill(`gl_${code}1`);
  const hits = page.locator('#search-results [role="option"]');
  await expect(hits).toHaveCount(2);
  await expect(hits.filter({ hasText: 'Clash task' })).toContainText(`gl_${(await goal('Clash mine'))!.code}1`);
  await expect(hits.filter({ hasText: 'Team task' })).toContainText(`gl_${code}1`);
});
