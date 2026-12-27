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

test('rules from a file wait for a yes, and the card shows a rule an agent did not follow', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('#save-status')).toHaveText('Saved to file');
  const nodeId = await page.evaluate(async () => {
    const agent = window.GoalOrganogramAgent;
    // Both are promises until the bridge has loaded.
    await agent.callTool('import_workspace', { data: { title: 'Imported', reviewStep: true, children: [{ title: 'Check me', review: 'waiting', rules: [{ id: 'rule_file', text: 'Keep it short', by: 'person:user' }] }] } } as never);
    const { tree } = await agent.callTool('get_goal_map') as unknown as { tree: { children: { id: string }[] } };
    return tree.children[0].id;
  });
  await page.route('**/api/work?*', route => route.fulfill({ json: { work: [{ taskId: nodeId, status: 'done', agent: null, active: false, rules: [{ ruleId: 'rule_file', text: 'Keep it short', followed: false, note: 'The table is long' }] }] } }));
  await page.locator(`[data-node-title="${nodeId}"]`).click();
  const details = page.locator(`[data-node-details="${nodeId}"]`);
  await details.getByRole('tab', { name: /Rules/ }).click();
  const rule = details.locator('[data-rule]');
  await expect(rule).toContainText('Agents do not follow this yet.');
  await rule.getByRole('button', { name: 'Use this rule' }).click();
  await expect(rule).not.toContainText('Agents do not follow this yet.');
  await expect(rule.locator('[data-rule-answer]')).toContainText('Not followed: The table is long', { timeout: 10_000 });
  await expect(page.locator(`[data-node-card="${nodeId}"]`)).toContainText('Rule not followed');
  await page.screenshot({ path: test.info().outputPath('answer.png') });
});
