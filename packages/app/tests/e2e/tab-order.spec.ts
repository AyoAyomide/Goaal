import { test, expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import type { Workspace } from '../../../server/src/shared/types.ts';

const saved = (page: Page) => expect(page.locator('#save-status')).toHaveText('Saved to file');
const cli = (page: Page, command: string) => page.evaluate(command => window.GoalOrganogramAgent.execCLI(command), command);
const titles = (page: Page) => page.locator('#tabs-container [data-select-tab]').allTextContents();

test('goal tabs can be reordered by dragging and with Alt+Shift+Arrow, and the order is saved', async ({ page, request }) => {
  await page.goto('/');
  await saved(page);
  const stamp = Date.now();
  const [a, b] = [`Order A ${stamp}`, `Order B ${stamp}`];
  await cli(page, `goaal goal create "${a}"`);
  await cli(page, `goaal goal create "${b}"`);
  await saved(page);

  const tabA = page.locator('#tabs-container [data-tab-id]', { hasText: a });
  const tabB = page.locator('#tabs-container [data-tab-id]', { hasText: b });
  let order = await titles(page);
  expect(order.indexOf(a)).toBe(order.indexOf(b) - 1);

  // Drag B onto the left half of A: B moves before A.
  const box = await tabA.boundingBox();
  await tabB.dragTo(tabA, { targetPosition: { x: 4, y: box!.height / 2 } });
  order = await titles(page);
  expect(order.indexOf(b)).toBe(order.indexOf(a) - 1);
  await saved(page);
  let state: { workspace: Workspace } = await (await request.get('/api/workspace')).json();
  let serverOrder = state.workspace.tabs.map(tab => tab.tree.title);
  expect(serverOrder.indexOf(b)).toBe(serverOrder.indexOf(a) - 1);

  // Keyboard: move B back to the right of A.
  await page.locator('#tabs-container [data-select-tab]', { hasText: b }).focus();
  await page.keyboard.press('Alt+Shift+ArrowRight');
  order = await titles(page);
  expect(order.indexOf(a)).toBe(order.indexOf(b) - 1);
  await expect(page.locator('#tabs-container [data-select-tab]', { hasText: b })).toBeFocused();
  await saved(page);
  state = await (await request.get('/api/workspace')).json();
  serverOrder = state.workspace.tabs.map(tab => tab.tree.title);
  expect(serverOrder.indexOf(a)).toBe(serverOrder.indexOf(b) - 1);
});
