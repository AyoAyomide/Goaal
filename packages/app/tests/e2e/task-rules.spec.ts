import { test, expect } from '@playwright/test';

test('add, edit and remove rules, and see those of the goal on its tasks', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('#save-status')).toHaveText('Saved to file');
  await page.evaluate(() => window.GoalOrganogramAgent.execCLI('goaal goal create "Rules goal"'));
  await page.evaluate(() => window.GoalOrganogramAgent.execCLI('goaal task add "Follow me"'));
  const open = async (title: string) => {
    const nodeId = (await page.locator('[data-node-card]', { hasText: title }).first().getAttribute('data-node-card'))!;
    await page.locator(`[data-node-title="${nodeId}"]`).click();
    const details = page.locator(`[data-node-details="${nodeId}"]`);
    await details.getByRole('tab', { name: /Rules/ }).click();
    return { nodeId, details, rules: details.locator('[data-rule]'), field: details.locator('[data-rule-input]') };
  };

  const goal = await open('Rules goal');
  await goal.field.fill("Don't push to main");
  await goal.field.press('Enter');
  await expect(goal.field).toHaveValue('');
  await expect(goal.rules).toContainText(["Don't push to main"]);
  await expect(goal.rules).toContainText(['Added by you']);
  await page.locator(`[data-node-title="${goal.nodeId}"]`).click();

  const task = await open('Follow me');
  await expect(task.details.getByRole('tab', { name: /Rules/ })).toContainText('1');
  await expect(task.rules.first()).toContainText('From Rules goal');
  await expect(task.rules.first().getByRole('button')).toHaveCount(0);
  await task.field.fill('Run all tests');
  await task.field.press('Enter');
  await task.rules.nth(1).getByRole('button', { name: 'Run all tests', exact: true }).click();
  const edit = task.details.locator('[data-rule-edit]');
  await expect(edit).toBeFocused();
  await edit.fill('Run the tests first');
  await edit.press('Escape');
  await expect(task.rules.nth(1)).toContainText('Run all tests');
  await expect(task.details).toBeVisible();
  await task.rules.nth(1).getByRole('button', { name: 'Run all tests', exact: true }).click();
  await edit.fill('Run the tests first');
  await edit.press('Enter');
  await expect(task.rules.nth(1)).toContainText('Run the tests first');

  await expect(page.locator('#save-status')).toHaveText('Saved to file');
  await page.reload();
  const again = await open('Follow me');
  await expect(again.rules).toHaveCount(2);
  await page.screenshot({ path: test.info().outputPath('rules.png') });
  await again.rules.nth(1).getByRole('button', { name: /Remove rule/ }).click();
  await expect(again.rules).toHaveCount(1);
});
