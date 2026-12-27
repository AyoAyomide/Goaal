import { test, expect } from '@playwright/test';

test('copies a task ID from its card and full details from its dropdown', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.goto('/');
  // Until the saved goals have loaded, loading them can switch back to another goal.
  await expect(page.locator('#save-status')).toHaveText('Saved to file');
  await page.evaluate(() => window.GoalOrganogramAgent.execCLI('goaal goal create "Copy test goal"'));
  await page.evaluate(() => window.GoalOrganogramAgent.execCLI('goaal task add "Copy me please"'));
  const card = page.locator('[data-node-card]', { hasText: 'Copy me please' });
  const nodeId = await card.getAttribute('data-node-card');
  const chip = card.locator('button[data-copy-text^="gl_"]');
  const shortId = await chip.getAttribute('data-copy-text');
  expect(shortId).toMatch(/^gl_[a-z]{3}\d*$/);

  await chip.click();
  await expect(page.locator('#toast')).toHaveText(`${shortId} copied`);
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(shortId);

  // The short ID works in the console just like the internal ID.
  await page.evaluate(id => window.GoalOrganogramAgent.execCLI(`goaal task add "Child via short id" --parent ${id}`), shortId);
  await page.evaluate(id => window.GoalOrganogramAgent.execCLI(`goaal task toggle ${id} --done`), shortId);
  await expect(card).toContainText('100%');

  await card.locator(`[data-node-title="${nodeId}"]`).click();
  const details = page.locator(`[data-node-details="${nodeId}"]`);
  await expect(details).toBeVisible();
  await expect(details.locator('[data-node-title-input]')).toHaveValue('Copy me please');
  await details.getByRole('button', { name: 'Copy', exact: true }).click();
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  expect(copied).toContain('Task: Copy me please');
  expect(copied).toContain(`ID: ${shortId}`);
  expect(copied).toContain('Child via short id');
  expect(copied).toContain('Goal: Copy test goal');
  await expect(details).toBeVisible();

  // It stays open when clicking elsewhere or panning the map; only its card (or Escape) closes it.
  await page.mouse.click(20, 400);
  await page.mouse.move(40, 500);
  await page.mouse.down();
  await page.mouse.move(120, 540);
  await page.mouse.up();
  await expect(details).toBeVisible();
  await expect(details.getByRole('button', { name: 'Close' })).toHaveCount(0);
  await card.locator(`[data-node-title="${nodeId}"]`).click();
  await expect(details).toBeHidden();

  // Several tasks can be open at once; a card shuts only its own task, Escape shuts all.
  const other = page.locator('[data-node-card]', { hasText: 'Child via short id' });
  const otherId = await other.getAttribute('data-node-card');
  await card.locator(`[data-node-title="${nodeId}"]`).click();
  await other.locator(`[data-node-title="${otherId}"]`).dispatchEvent("click");
  const otherDetails = page.locator(`[data-node-details="${otherId}"]`);
  await expect(details).toBeVisible();
  await expect(otherDetails).toBeVisible();
  await other.locator(`[data-node-title="${otherId}"]`).dispatchEvent('click');
  await expect(otherDetails).toBeHidden();
  await expect(details).toBeVisible();
  await other.locator(`[data-node-title="${otherId}"]`).dispatchEvent("click");
  await expect(otherDetails).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(details).toBeHidden();
  await expect(otherDetails).toBeHidden();
});
