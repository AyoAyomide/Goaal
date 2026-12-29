import { test, expect } from '@playwright/test';
import { useGoals } from './program.ts';

const goals = useGoals();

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
  await goals().update(ws => { ws.tabs.find(item => item.id === tab)!.tree.sharedIds = true; });
  const button = target.locator('button[data-copy-text^="gl_"]');
  await expect.poll(async () => (await goals().saved()).workspace.tabs.find(item => item.id === tab)!.tree.sharedIds).toBe(true);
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
