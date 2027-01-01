import { test, expect, type Page } from '@playwright/test';

// These answers are made up, so the server has no news about them: without a socket, the page asks on a timer.
// guests.spec.ts has a real agent, and a socket.
async function answerWork(page: Page, work: () => object[]): Promise<void> {
  await page.routeWebSocket(/\/api\/news$/, socket => { void socket.close(); });
  await page.route('**/api/work?*', route => route.fulfill({ json: { work: work(), lookAgainMs: null } }));
}

test('a card says who is working on it, until the task is done', async ({ page }) => {
  let work: object[] = [];
  await answerWork(page, () => work);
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

test('the icon on a card is of the agent that works on it, not of the one it is for', async ({ page }) => {
  let work: object[] = [];
  await answerWork(page, () => work);
  await page.goto('/');
  await expect(page.locator('#save-status')).toHaveText('Saved to file');
  await page.evaluate(() => window.GoalOrganogramAgent.execCLI('goaal goal create "Icon goal"'));
  await page.evaluate(() => window.GoalOrganogramAgent.execCLI('goaal task add "Icon task"'));
  const taskId = (await page.locator('[data-node-card]', { hasText: 'Icon task' }).getAttribute('data-node-card'))!;
  await page.evaluate(id => window.GoalOrganogramAgent.execCLI(`goaal task assign ${id} --agent codex:Codex`), taskId);
  await expect(page.locator(`[data-node-person="${taskId}"]`)).toHaveAttribute('title', /Codex/);
  const icon = page.locator(`[data-node-work="${taskId}"] [data-agent-brand]`);
  work = [{ taskId, status: 'in_progress', agent: 'Claude', active: true }];
  await expect(icon).toHaveAttribute('data-agent-brand', 'claude', { timeout: 10_000 });
  work = [{ taskId, status: 'in_progress', agent: 'max', active: true }];
  await expect(icon).toHaveAttribute('data-agent-brand', 'generic', { timeout: 10_000 });
  // An agent with a name of its own has the icon of the app it runs on.
  await page.evaluate(id => window.GoalOrganogramAgent.execCLI(`goaal task assign ${id} --agent claude-code:max`), taskId);
  await expect(icon).toHaveAttribute('data-agent-brand', 'claude');
  // With a mouse, the name is in the tooltip.
  await expect(page.locator(`[data-node-work="${taskId}"]`)).toHaveAttribute('title', 'max is working on this task now');
  await expect(page.locator(`[data-node-worker="${taskId}"]`)).toBeHidden();
});

test('a touch screen shows the name of the agent that is working', async ({ browser, baseURL }) => {
  const context = await browser.newContext({ baseURL, viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  const page = await context.newPage();
  let work: object[] = [];
  await answerWork(page, () => work);
  await page.goto('/');
  await expect(page.locator('#save-status')).toHaveText('Saved to file');
  await page.evaluate(() => window.GoalOrganogramAgent.execCLI('goaal goal create "Touch goal"'));
  await page.evaluate(() => window.GoalOrganogramAgent.execCLI('goaal task add "Touch task"'));
  const taskId = (await page.locator('[data-node-card]', { hasText: 'Touch task' }).getAttribute('data-node-card'))!;
  work = [{ taskId, status: 'in_progress', agent: 'max', active: true }];
  const name = page.locator(`[data-node-worker="${taskId}"]`);
  await expect(name).toBeVisible({ timeout: 10_000 });
  await expect(name).toHaveText('max is working');
  await context.close();
});

test('the server says who is working', async ({ page, request }) => {
  await page.goto('/');
  const answer = await request.get('/api/work?goalId=none');
  expect(await answer.json()).toEqual({ work: [], lookAgainMs: null });
  expect((await request.get('/api/work')).status()).toBe(400);
});
