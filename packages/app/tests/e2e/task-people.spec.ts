import { test, expect } from '@playwright/test';
import type { Page } from '@playwright/test';

async function openTask(page: Page, title: string) {
  await page.goto('/');
  await expect(page.locator('#save-status')).toHaveText('Saved to file');
  await page.evaluate(() => window.GoalOrganogramAgent.execCLI('goaal goal create "People goal"'));
  await page.evaluate(name => window.GoalOrganogramAgent.execCLI(`goaal task add "${name}"`), title);
  const nodeId = (await page.locator('[data-node-card]', { hasText: title }).getAttribute('data-node-card'))!;
  const card = page.locator(`[data-node-card="${nodeId}"]`);
  await card.locator(`[data-node-title="${nodeId}"]`).click();
  return { nodeId, card, details: page.locator(`[data-node-details="${nodeId}"]`), badge: page.locator(`[data-node-person="${nodeId}"]`) };
}

test('assign an agent and a person from the small menu, find the task, and unassign it', async ({ page }) => {
  const { nodeId, details, badge } = await openTask(page, 'Assign me');
  const button = details.locator('[data-assign]');
  const menu = details.locator('[data-assign-menu]');
  const field = menu.getByLabel('Name or agent');
  await expect(button).toHaveAccessibleName('Assign task');
  await expect(menu).toBeHidden();
  await expect(badge).toHaveCount(0);

  await button.click();
  await expect(field).toBeFocused();
  await field.fill('claude:');
  await field.press('Enter');
  await expect(menu.getByRole('alert')).toContainText('claude:max');
  await field.fill('claude:max');
  await field.press('Enter');
  await expect(menu).toBeHidden();
  await expect(button).toBeFocused();
  await expect(button).toHaveAccessibleName('Assigned to max (claude)');
  await expect(badge).toHaveAccessibleName('Assigned to max (claude)');

  // Escape closes the menu, not the card. So does a click elsewhere.
  await button.click();
  await field.press('Escape');
  await expect(menu).toBeHidden();
  await expect(details).toBeVisible();
  await button.click();
  await details.locator('[data-node-title-input]').click();
  await expect(menu).toBeHidden();

  await expect(page.locator('#save-status')).toHaveText('Saved to file');
  await page.reload();
  await expect(badge).toHaveAccessibleName('Assigned to max (claude)');
  await page.locator('#btn-search').click();
  await page.locator('#search-input').fill('@max assign');
  await expect(page.locator(`[data-search-result="${nodeId}"]`)).toContainText('max (claude)');
  await page.keyboard.press('Escape');

  await page.locator(`[data-node-title="${nodeId}"]`).click();
  await button.click();
  await field.fill('Sam Rivera');
  await menu.getByRole('button', { name: /Sam Rivera/ }).click();
  await expect(badge).toHaveAccessibleName('Assigned to Sam Rivera');
  // A shorter name is someone else, and a listed name is picked in full.
  await button.click();
  await field.fill('Sam');
  await field.press('Enter');
  await expect(badge).toHaveAccessibleName('Assigned to Sam');
  await button.click();
  await field.fill('sam');
  await field.press('Enter');
  await expect(badge).toHaveAccessibleName('Assigned to Sam');
  await button.click();
  await menu.getByRole('button', { name: 'Unassign' }).click();
  await expect(badge).toHaveCount(0);
});

test('the task shows who worked on it, and ticking an agent\'s work does not add you', async ({ page }) => {
  await page.route('**/api/shares', route => route.fulfill({ json: { shares: [], notices: [], defaultName: 'Sam' } }));
  const { nodeId, card, details, badge } = await openTask(page, 'Do me');
  await card.locator(`[data-node-toggle="${nodeId}"]`).click();
  await expect(badge).toHaveAccessibleName('Worked on by Sam');
  await details.locator('[data-assign]').click();
  await expect(details.locator('[data-task-workers]')).toHaveText('Worked on by Sam (me)');
  await page.keyboard.press('Escape');

  const other = await page.evaluate(() => {
    const agent = window.GoalOrganogramAgent;
    const { added } = agent.callTool('add_task', { title: 'Agent did me' }) as unknown as { added: { id: string } };
    agent.callTool('toggle_task', { nodeId: added.id, completed: true, by: 'agent:claude:max' });
    agent.callTool('toggle_task', { nodeId: added.id, completed: false });
    return added.id;
  });
  await page.evaluate(id => document.querySelector<HTMLElement>(`[data-node-toggle="${id}"]`)!.click(), other);
  await expect(page.locator(`[data-node-card="${other}"]`)).toContainText('100%');
  await expect(page.locator(`[data-node-person="${other}"]`)).toHaveAccessibleName('Worked on by max (claude)');
});

test('a name that two agents share is picked from the list', async ({ page }) => {
  const { details, badge } = await openTask(page, 'Pick one');
  await page.evaluate(() => {
    for (const assignee of ['agent:claude:max', 'agent:codex:max']) window.GoalOrganogramAgent.callTool('add_task', { title: assignee, assignee });
  });
  const menu = details.locator('[data-assign-menu]');
  const field = menu.getByLabel('Name or agent');
  await details.locator('[data-assign]').click();
  await field.fill('max');
  await field.press('Enter');
  await expect(menu.getByRole('alert')).toHaveText('More than one match. Pick one below.');
  await expect(badge).toHaveCount(0);
  await expect(menu.getByRole('button', { name: 'Assign to “max”' })).toBeVisible();
  await menu.locator('[data-assign-to="agent:codex:max"]').click();
  await expect(badge).toHaveAccessibleName('Assigned to max (codex)');
  // One match is enough for Enter.
  await details.locator('[data-assign]').click();
  await field.fill('claude:max');
  await field.press('Enter');
  await expect(badge).toHaveAccessibleName('Assigned to max (claude)');
});
