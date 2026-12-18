import { test, expect } from '@playwright/test';
import type { GoalNode, Workspace } from '../../src/types.ts';

test('the open dropdown edits the title and a list of bullets and checkboxes that drive progress', async ({ page }) => {
  await page.goto('/');
  await page.evaluate(() => window.GoalOrganogramAgent.execCLI('goaal goal create "Editor goal"'));
  await page.evaluate(() => window.GoalOrganogramAgent.execCLI('goaal task add "Plain task"'));
  const nodeId = await page.locator('[data-node-card]', { hasText: 'Plain task' }).getAttribute('data-node-card');
  const card = page.locator(`[data-node-card="${nodeId}"]`);
  const details = page.locator(`[data-node-details="${nodeId}"]`);

  // The old inline rename box and the info rows are gone; the dropdown is the editor.
  await card.locator(`[data-node-title="${nodeId}"]`).click();
  await expect(details).toBeVisible();
  await expect(details).not.toContainText('Status');
  await expect(details).not.toContainText('Parent');

  const title = details.locator('[data-node-title-input]');
  await title.fill('Renamed in the dropdown');
  await expect(card.locator(`[data-node-title="${nodeId}"]`)).toHaveText('Renamed in the dropdown');

  // Enter in the title starts the list with a bullet sentence; Enter again adds the next item.
  await title.press('End');
  await title.press('Enter');
  await page.keyboard.type('Why this task matters');
  await expect(details.locator('[data-item-text]')).toHaveCount(1);
  await details.getByRole('button', { name: 'Checkbox', exact: true }).click();
  await page.keyboard.type('First step');
  await page.keyboard.press('Enter');
  await page.keyboard.type('Second step');
  await expect(details.locator('[data-item-text]')).toHaveCount(3);
  await expect(details.locator('[data-item-check]')).toHaveCount(2);
  await expect(details.locator('[data-item-text="2"]')).toBeFocused();
  await expect(card).toContainText('0/2');
  await expect(card).toContainText('0%');

  // Each ticked checkbox raises the task's progress.
  await details.locator('[data-item-check="1"]').check();
  await expect(card).toContainText('1/2');
  await expect(card).toContainText('50%');
  await details.locator('[data-item-check="2"]').check();
  await expect(card).toContainText('100%');

  // A bullet can become a checkbox, which adds a new unticked step.
  await details.locator('[data-item-row]').first().hover();
  await details.getByRole('button', { name: 'Make item a checkbox' }).click();
  await expect(card).toContainText('2/3');
  await expect(card).toContainText('67%');

  // Backspace in an empty item removes it.
  await details.getByRole('button', { name: 'Bullet', exact: true }).click();
  await expect(details.locator('[data-item-text]')).toHaveCount(4);
  await page.keyboard.press('Backspace');
  await expect(details.locator('[data-item-text]')).toHaveCount(3);

  // Notes are saved with the task.
  const saved = await page.evaluate(id => {
    const ws: Workspace = JSON.parse(localStorage.getItem('goal_organogram_file_sync_v1')!).local;
    const find = (node: GoalNode): GoalNode | undefined => node.id === id ? node : (node.children || []).map(find).find(Boolean);
    return ws.tabs.map(tab => find(tab.tree)).find(Boolean);
  }, nodeId);
  expect(saved?.title).toBe('Renamed in the dropdown');
  expect(saved?.notes).toBe('- [ ] Why this task matters\n- [x] First step\n- [x] Second step');

  // Completing the task from its card ticks every box.
  await card.locator(`[data-node-toggle="${nodeId}"]`).click();
  await expect(card).toContainText('3/3');
  await expect(details.locator('[data-item-check]:checked')).toHaveCount(3);
});
