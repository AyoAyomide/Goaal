import { test, expect } from '@playwright/test';

test('create a playbook on the map, attach via modal, open its graph to tick steps, and update keeping ticks', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('#save-status')).toHaveText('Saved to file');
  await page.evaluate(() => window.GoalOrganogramAgent.execCLI('goaal goal create "3D Assets"'));
  await page.evaluate(() => window.GoalOrganogramAgent.execCLI('goaal task add "Model chair"'));

  // Open the Playbooks library modal and click "New playbook" -> edits directly on Goaal's native map!
  await page.locator('#workspace-menu > summary').click();
  await page.locator('#btn-playbooks').click();
  await expect(page.locator('#playbooks-modal-title')).toBeVisible();
  await page.locator('#btn-new-playbook').click();

  // Root card shows PLAYBOOK badge and header switches to "Playbook" with Back button.
  await expect(page.getByRole('heading', { name: 'Playbook', exact: true })).toBeVisible();
  await expect(page.locator('#btn-playbook-done')).toBeVisible();
  const rootCard = page.locator('[data-node-card]').first();
  const rootId = (await rootCard.getAttribute('data-node-card'))!;
  await expect(rootCard).toContainText('PLAYBOOK');

  // Rename playbook and add a rule using the exact same TaskEditor UI as a normal task.
  await page.locator(`[data-node-title-input="${rootId}"]`).fill('Export format');
  const pbDetails = page.locator(`[data-node-details="${rootId}"]`);
  await pbDetails.getByRole('tab', { name: /Rules/ }).click();
  await pbDetails.locator('[data-rule-input]').fill('Use meters');
  await pbDetails.locator('[data-rule-input]').press('Enter');
  await page.locator(`[data-node-title="${rootId}"]`).click();

  // Add two steps using the card's native "+" button (exact same UI as adding subtasks).
  await rootCard.locator('button[title="Add sub-task"]').click();
  await expect(page.locator('[data-node-card]')).toHaveCount(2);
  const step1Input = page.locator('[data-node-title-input]').last();
  await step1Input.fill('Check the scale');
  await step1Input.press('Enter');
  await page.locator('[data-node-title]', { hasText: 'Check the scale' }).first().click();
  await expect(page.locator('[data-node-title-input]')).toHaveCount(0);
  await page.getByRole('button', { name: 'Fit goal map' }).click();

  await rootCard.locator('button[title="Add sub-task"]').click();
  await expect(page.locator('[data-node-card]')).toHaveCount(3);
  const step2Input = page.locator('[data-node-title-input]').last();
  await step2Input.fill('Check the proportions');
  await step2Input.press('Enter');

  // Click Back in header -> returns to "3D Assets"; header returns to "Goaal" and playbook stays hidden from goal tabs.
  await page.locator('#btn-playbook-done').click();
  await expect(page.getByRole('heading', { name: 'Goaal', exact: true })).toBeVisible();
  await expect(page.locator('#tabs-container')).not.toContainText('Export format');
  // Nor is it a goal for the agent console, which could close it otherwise.
  const inConsole = await page.evaluate(() => {
    const executeMCPTool = window.GoalOrganogramAgent.callTool as (name: string, input?: object) => any;
    const playbook = executeMCPTool('export_workspace').workspace.tabs.find((tab: any) => tab.tree.playbook).id;
    const refused = (tool: string): boolean => { try { executeMCPTool(tool, { tabId: playbook }); return false; } catch { return true; } };
    return { goals: executeMCPTool('list_goals').goals.map((goal: any) => goal.title), refused: [refused('switch_goal'), refused('close_goal')] };
  });
  expect(inConsole.goals).toContain('3D Assets');
  expect(inConsole.goals).not.toContain('Export format');
  expect(inConsole.refused).toEqual([true, true]);

  // Open the task card -> Playbooks tab -> click "Add playbook" box -> modal opens -> select "Export format".
  const nodeId = (await page.locator('[data-node-card]', { hasText: 'Model chair' }).first().getAttribute('data-node-card'))!;
  await page.locator(`[data-node-title="${nodeId}"]`).click();
  const details = page.locator(`[data-node-details="${nodeId}"]`);
  await details.getByRole('tab', { name: /Playbooks/ }).click();
  await details.locator('[data-playbook-add-box]').click();
  await expect(page.locator('#playbooks-modal-title')).toHaveText('Add playbook');
  await page.locator('[data-pick-playbook]', { hasText: 'Export format' }).click();

  // Modal closes, attached playbook tile shows 0 of 2, steps stay off the main goal map.
  await expect(page.locator('#playbooks-modal-title')).toHaveCount(0);
  await expect(details.locator('[data-playbook-count]')).toHaveText('0 of 2');
  await expect(page.locator('[data-node-title]', { hasText: 'Check the scale' })).toHaveCount(0);
  await expect(page.locator('[data-node-card]')).toHaveCount(2);

  // Clicking the attached playbook tile opens its own Playbook graph (header shows "Playbook" + Back).
  await details.locator('[data-playbook-tile]').first().click();
  await expect(page.getByRole('heading', { name: 'Playbook', exact: true })).toBeVisible();
  await expect(page.locator('#btn-playbook-back')).toBeVisible();
  await expect(page.locator('#header-stats')).toContainText('0%');
  await expect(page.locator('[data-node-card]', { hasText: 'Export format' })).toContainText('PLAYBOOK');

  // Tick "Check the scale" right on the playbook graph using its native card check button!
  const scaleCard = page.locator('[data-node-card]', { hasText: 'Check the scale' }).first();
  await expect(scaleCard).toContainText('STEP');
  await scaleCard.locator('[data-node-toggle]').click();
  await expect(page.locator('#header-stats')).toContainText('50%');

  // Click Back -> returns to "Model chair" on the main goal map; playbook tile shows 1 of 2, rule appears in Rules tab.
  await page.locator('#btn-playbook-back').click();
  await expect(page.getByRole('heading', { name: 'Goaal', exact: true })).toBeVisible();
  await expect(page.locator('#btn-playbook-back')).toHaveCount(0);
  const backDetails = page.locator(`[data-node-details="${nodeId}"]`);
  await backDetails.getByRole('tab', { name: /Playbooks/ }).click();
  await expect(backDetails.locator('[data-playbook-count]')).toHaveText('1 of 2');
  await backDetails.getByRole('tab', { name: /Rules/ }).click();
  await expect(backDetails.locator('[data-rule]')).toContainText(['Use meters']);

  // Edit "Export format" in library to add a 3rd step -> return -> click Update -> 1 of 3 keeping tick!
  await backDetails.getByRole('tab', { name: /Playbooks/ }).click();
  await backDetails.locator('[data-playbook-add-box]').click();
  await page.locator('[data-library-playbook]').first().hover();
  await page.locator('[data-library-playbook] [data-edit-playbook]').first().click();
  await expect(page.getByRole('heading', { name: 'Playbook', exact: true })).toBeVisible();
  const editedRoot = page.locator('[data-node-card]', { hasText: 'Export format' }).first();
  await editedRoot.locator('button[title="Add sub-task"]').click();
  await expect(page.locator('[data-node-card]')).toHaveCount(4);
  await page.locator('[data-node-title-input]').last().fill('Export GLB');
  await page.locator('#btn-playbook-done').click();

  const updatedDetails = page.locator(`[data-node-details="${nodeId}"]`);
  await updatedDetails.getByRole('tab', { name: /Playbooks/ }).click();
  await expect(updatedDetails.locator('[data-playbook-count]')).toHaveText('1 of 2');
  await updatedDetails.locator('[data-attached-playbook]').first().hover();
  await expect(updatedDetails.locator('[data-playbook-update]')).toBeVisible();
  await updatedDetails.locator('[data-playbook-update]').click();
  await expect(updatedDetails.locator('[data-playbook-count]')).toHaveText('1 of 3');

  // Open the updated playbook graph and verify 3 steps with "Check the scale" still complete (100%).
  await updatedDetails.locator('[data-playbook-tile]').first().click();
  await expect(page.locator('#header-stats')).toContainText('33%');
  await expect(page.locator('[data-node-card]', { hasText: 'Check the scale' })).toContainText('100%');
  await expect(page.locator('[data-node-card]', { hasText: 'Export GLB' })).toContainText('0%');
  await page.locator('#btn-playbook-back').click();

  // Persists across reload.
  await expect(page.locator('#save-status')).toHaveText('Saved to file');
  await page.reload();
  const reloadedId = (await page.locator('[data-node-card]', { hasText: 'Model chair' }).first().getAttribute('data-node-card'))!;
  await page.locator(`[data-node-title="${reloadedId}"]`).click();
  const reloaded = page.locator(`[data-node-details="${reloadedId}"]`);
  await reloaded.getByRole('tab', { name: /Playbooks/ }).click();
  await expect(reloaded.locator('[data-playbook-count]')).toHaveText('1 of 3');

  // Default local build (GOAAL_POPULAR_PLAYBOOKS_URL unset): no Popular tab is shown.
  await reloaded.locator('[data-playbook-add-box]').click();
  await expect(page.locator('#playbooks-modal-title')).toHaveText('Add playbook');
  await expect(page.locator('#tab-playbooks-popular')).toHaveCount(0);
  await page.locator('#playbooks-modal-close').click();
  await expect(page.locator('#playbooks-modal-title')).toHaveCount(0);

  // When GOAAL_POPULAR_PLAYBOOKS_URL is configured (meta tag set), My playbooks & Popular tabs appear.
  await page.route('**/popular-playbooks-test.json', route => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({
      source: 'hosted',
      playbooks: [{
        id: 'bug-fix',
        title: 'Bug Fix',
        category: 'Engineering',
        summary: 'Reproduce, test, fix, and verify.',
        rules: ['Reproduce the bug before editing'],
        steps: [
          { title: 'Reproduce and capture logs' },
          { title: 'Write failing regression test' },
          { title: 'Fix root cause' },
          { title: 'Run full test suite' },
        ],
      }],
    }),
  }));
  await page.evaluate(() => {
    document.querySelector('meta[name="goaal-popular-playbooks"]')?.setAttribute('content', `${location.origin}/popular-playbooks-test.json`);
  });

  await reloaded.locator('[data-playbook-add-box]').click();
  await expect(page.locator('#tab-playbooks-mine')).toHaveAttribute('aria-selected', 'true');
  await page.locator('#tab-playbooks-popular').click();
  await expect(page.locator('#tab-playbooks-popular')).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('[data-popular-playbook="bug-fix"]')).toBeVisible();
  await page.locator('[data-pick-popular="bug-fix"]').click();

  await expect(page.locator('#playbooks-modal-title')).toHaveCount(0);
  await expect(reloaded.locator('[data-attached-playbook]', { hasText: 'Bug Fix' })).toBeVisible();
  await expect(reloaded.locator('[data-attached-playbook]', { hasText: 'Bug Fix' }).locator('[data-playbook-count]')).toHaveText('0 of 4');
  await reloaded.locator('[data-attached-playbook]', { hasText: 'Bug Fix' }).locator('[data-playbook-tile]').click();
  await expect(page.getByRole('heading', { name: 'Playbook', exact: true })).toBeVisible();
  await expect(page.locator('[data-node-card]', { hasText: 'Bug Fix' })).toContainText('PLAYBOOK');
  await expect(page.locator('[data-node-card]', { hasText: 'Reproduce and capture logs' })).toContainText('STEP');
});
