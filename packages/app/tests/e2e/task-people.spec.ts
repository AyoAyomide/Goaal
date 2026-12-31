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
  await expect(menu.getByRole('alert')).toContainText('claude-code:max');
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
  await expect(field).toBeFocused();
  // At its left edge: the open menu covers the rest.
  await details.locator('[data-node-title-input]').click({ position: { x: 10, y: 10 } });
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
