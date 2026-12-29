import { test, expect } from '@playwright/test';
import type { Page } from '@playwright/test';

async function openGoal(page: Page) {
  await page.goto('/');
  await expect(page.locator('#save-status')).toHaveText('Saved to file');
  // The ID comes from the tool: a card found by its title may still be the previous goal's.
  const nodeId = await page.evaluate(async () => {
    // Both answer later while the agent code is still loading.
    await window.GoalOrganogramAgent.execCLI('goaal goal create "Review goal"');
    return (await window.GoalOrganogramAgent.callTool('add_task', { title: 'Check me' }) as unknown as { added: { id: string } }).added.id;
  });
  const card = page.locator(`[data-node-card="${nodeId}"]`);
  return {
    nodeId, card, check: card.locator(`[data-node-toggle="${nodeId}"]`), action: card.locator('[data-node-review]'),
    open: () => card.locator(`[data-node-title="${nodeId}"]`).click(),
    // Leaves Settings open.
    async clickReview() {
      await page.locator('#workspace-menu > summary').click();
      await page.locator('#btn-settings').click();
      await page.getByRole('checkbox', { name: 'Allow Review' }).click();
    },
    async setReview() {
      await this.clickReview();
      await page.keyboard.press('Escape');
      await expect(page.locator('#settings-modal')).toBeHidden();
    },
  };
}

test('Review is hidden until it is turned on, then a task is sent, sent back and approved', async ({ page }) => {
  const goal = await openGoal(page);
  await goal.open();
  await expect(goal.card.locator('[data-assign]')).toBeVisible();
  await expect(goal.action).toHaveCount(0);

  await goal.setReview();
  await expect(goal.action).toHaveAccessibleName('Send to review');
  await goal.action.click();
  await expect(goal.check).toHaveAttribute('data-node-state', 'review');
  await expect(goal.check).toHaveAccessibleName(/is in review\. Mark complete/);
  await expect(goal.card).toContainText('0%');

  await goal.action.click();
  await expect(page.getByText('Sent back', { exact: true })).toBeVisible();
  await expect(goal.check).toHaveAttribute('data-node-state', 'open');
  await page.locator('#btn-undo').click();
  await expect(goal.check).toHaveAttribute('data-node-state', 'review');

  await expect(page.locator('#save-status')).toHaveText('Saved to file');
  await page.reload();
  await page.locator('#btn-search').click();
  await expect(page.locator('#search-status')).toContainText('is:review');
  await page.locator('#search-input').fill('is:review check');
  await expect(page.locator(`[data-search-result="${goal.nodeId}"]`).getByLabel('In review')).toBeVisible();
  await page.keyboard.press('Escape');

  await goal.check.click();
  await expect(goal.check).toHaveAttribute('data-node-state', 'complete');
  await expect(goal.card).toContainText('100%');
  await goal.open();
  await expect(goal.action).toHaveCount(0);
});
