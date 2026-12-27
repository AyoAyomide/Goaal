import { test, expect } from '@playwright/test';

test('a card says who is working on it, until the task is done', async ({ page }) => {
  let work: object[] = [];
  await page.route('**/api/work?*', route => route.fulfill({ json: { work } }));
  await page.goto('/');
  await expect(page.locator('#save-status')).toHaveText('Saved to file');
  await page.evaluate(() => window.GoalOrganogramAgent.execCLI('goaal goal create "Work goal"'));
  await page.evaluate(() => window.GoalOrganogramAgent.execCLI('goaal task add "Busy task"'));
  const taskId = (await page.locator('[data-node-card]', { hasText: 'Busy task' }).getAttribute('data-node-card'))!;
  const label = page.locator(`[data-node-work="${taskId}"]`);
  await expect(label).toHaveCount(0);
  work = [{ taskId, status: 'in_progress', agent: 'max', active: true }];
  await expect(label).toHaveText('max is working', { timeout: 10_000 });
  work = [{ taskId, status: 'in_progress', agent: 'max', active: false }];
  await expect(label).toHaveText('max stopped', { timeout: 10_000 });
  await page.locator(`[data-node-toggle="${taskId}"]`).click();
  await expect(label).toHaveCount(0);
});

test('the server says who is working', async ({ page, request }) => {
  await page.goto('/');
  const answer = await request.get('/api/work?goalId=none');
  expect(await answer.json()).toEqual({ work: [] });
  expect((await request.get('/api/work')).status()).toBe(400);
});
