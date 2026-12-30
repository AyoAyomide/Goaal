import { test, expect } from '@playwright/test';

test('a goal made by an assistant starts empty and replaces the sample goal', async ({ page }) => {
  // Answer as a server with no saved goals, so the app shows its sample goal.
  await page.route('**/api/workspace', route => route.request().method() === 'GET'
    ? route.fulfill({ json: { revision: 0, workspace: null } }) : route.abort());
  await page.goto('/');
  const tabs = page.locator('#tabs-container [role="tab"]');
  await expect(tabs).toHaveCount(1);
  await expect(tabs).toContainText('Launch a Web App');
  await page.evaluate(() => window.GoalOrganogramAgent.callTool('create_goal', { title: 'Move house' }));
  await expect(tabs).toHaveCount(1);
  await expect(tabs).toContainText('Move house');
  await expect(page.locator('[data-node-card]')).toHaveCount(1);
});

test('a task low on the screen opens in view, and typing past the edge does not lose the next click', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('#save-status')).toHaveText('Saved to file');
  await page.evaluate(() => {
    window.GoalOrganogramAgent.execCLI('goaal goal create "Low goal"');
    window.GoalOrganogramAgent.execCLI('goaal task add "Low task"');
  });
  const card = page.locator('[data-node-card]', { hasText: 'Low task' });
  const details = card.locator('[data-node-details]');
  const height = page.viewportSize()!.height;
  await card.locator('[data-node-title]').click();
  await expect.poll(async () => { const box = (await details.boundingBox())!; return box.y + box.height; }).toBeLessThanOrEqual(height);

  // Push it down again, then type below the edge.
  const box = (await details.boundingBox())!;
  await page.mouse.move(20, 200);
  await page.mouse.down();
  await page.mouse.move(20, 200 + height - box.y - 20, { steps: 4 });
  await page.mouse.up();
  await card.locator('[data-notes-input]').focus();
  for (let line = 1; line <= 12; line++) await page.keyboard.type(`Line ${line}\n`);
  await expect.poll(() => page.locator('#viewport').evaluate(el => el.scrollTop)).toBe(0);
  await card.locator('[data-node-delete]').click();
  await expect(card).toHaveCount(0);
});

test('the new goal window offers every template', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 700 });
  await page.goto('/');
  await expect(page.locator('#save-status')).toHaveText('Saved to file');
  await page.locator('#btn-templates').click();
  const cards = page.locator('[data-template]');
  await expect(cards).toHaveCount(8);
  expect(await cards.evaluateAll(all => all.map(card => (card as HTMLElement).dataset.template)))
    .toEqual(['blank', 'webapp', 'skill', 'fitness', 'school', 'family', 'agents', 'sprint']);
  // The last one can be reached on a small phone too.
  await page.locator('[data-template="sprint"]').click();
  await expect(cards).toHaveCount(0);
  await expect(page.locator('#tabs-container [role="tab"][aria-selected="true"]')).toContainText('Sprint');
});

test('cards, the header and the zoom controls hide what is behind them', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('#save-status')).toHaveText('Saved to file');
  for (const dark of [false, true]) {
    await page.evaluate(on => document.documentElement.classList.toggle('dark', on), dark);
    for (const name of ['.node-card', '.workspace-header', '[data-map-controls]']) {
      await expect.poll(() => page.locator(name).first().evaluate(el => getComputedStyle(el).backgroundColor), { message: name })
        .toMatch(/ \/ 0\.95\)$|, 0\.95\)$/);
    }
  }
});
