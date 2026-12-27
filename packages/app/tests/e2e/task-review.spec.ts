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

test('turning Review off asks first when tasks are waiting', async ({ page }) => {
  const goal = await openGoal(page);
  await goal.setReview();
  await page.evaluate(id => {
    window.GoalOrganogramAgent.callTool('set_notes', { nodeId: id, notes: '- [ ] step' });
    window.GoalOrganogramAgent.callTool('check_note', { nodeId: id, item: 1, done: true });
  }, goal.nodeId);
  await expect(goal.check).toHaveAttribute('data-node-state', 'review');

  await goal.clickReview();
  await expect(page.getByText('1 task is in Review. It becomes done')).toBeVisible();
  // Escape cancels the question only; Settings stays open and shows what is set.
  await page.keyboard.press('Escape');
  await expect(page.getByText('1 task is in Review')).toBeHidden();
  const box = page.getByRole('checkbox', { name: 'Allow Review' });
  await expect(box).toBeChecked();
  await expect(goal.check).toHaveAttribute('data-node-state', 'review');

  await box.click();
  await page.getByRole('button', { name: 'Turn off' }).click();
  await expect(box).not.toBeChecked();
  await expect(goal.check).toHaveAttribute('data-node-state', 'complete');
});

test('the browser tools reopen the agent chat, and removing the last open step does not skip Review', async ({ page }) => {
  const goal = await openGoal(page);
  await goal.setReview();
  const call = (tool: string, args: Record<string, unknown>) => page.evaluate(([name, input]) => { window.GoalOrganogramAgent.callTool(name, input); }, [tool, args] as const);
  const asked: unknown[] = [];
  await page.route('**/api/chats', async route => {
    if (route.request().method() !== 'POST') return route.continue();
    asked.push(route.request().postDataJSON().sendBack);
    await route.fulfill({ json: { reopened: true } });
  });
  await call('set_task_state', { nodeId: goal.nodeId, state: 'review' });
  await call('toggle_task', { nodeId: goal.nodeId, completed: false });
  await expect(page.getByText('its agent chat is open again')).toBeVisible();
  expect(asked).toEqual([goal.nodeId]);
  await expect(goal.check).toHaveAttribute('data-node-state', 'open');

  await call('set_notes', { nodeId: goal.nodeId, notes: '- [x] a\n- [ ] b' });
  await call('set_notes', { nodeId: goal.nodeId, notes: '- [x] a' });
  await expect(goal.check).toHaveAttribute('data-node-state', 'review');
});
