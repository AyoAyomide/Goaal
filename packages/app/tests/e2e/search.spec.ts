import { test, expect } from '@playwright/test';
import type { Page } from '@playwright/test';

const saved = (page: Page) => expect(page.locator('#save-status')).toHaveText('Saved to file');
const cli = (page: Page, command: string) => page.evaluate(command => window.GoalOrganogramAgent.execCLI(command), command);
const card = (page: Page, title: string) => page.locator('[data-node-card]', { hasText: title });
const shortIdOf = (page: Page, title: string) => card(page, title).locator('button[data-copy-text^="gl_"]').getAttribute('data-copy-text');

test('Cmd/Ctrl+K finds tasks in every goal by words or ID, and shows the one picked', async ({ page }) => {
  await page.goto('/');
  await saved(page);
  const stamp = Date.now();
  const [home, other] = [`Search home ${stamp}`, `Search other ${stamp}`];
  const [parent, child] = [`Pack boxes ${stamp}`, `Find zebra${stamp} passport`];

  // A task inside a collapsed parent, in a goal that is not open.
  await cli(page, `goaal goal create "${home}"`);
  await cli(page, `goaal task add "${parent}"`);
  const parentId = await shortIdOf(page, parent);
  await cli(page, `goaal task add "${child}" --parent ${parentId}`);
  const childId = await shortIdOf(page, child);
  expect(childId).toMatch(/^gl_[a-z]{3}\d*$/);
  await cli(page, `goaal task collapse ${parentId}`);
  await expect(card(page, child)).toHaveCount(0);
  await cli(page, `goaal goal create "${other}"`);
  await saved(page);

  const dialog = page.locator('#search-dialog');
  const input = page.locator('#search-input');
  const options = page.locator('#search-results [role="option"]');

  // The keyboard shortcut opens it and Escape closes it.
  await page.keyboard.press('ControlOrMeta+k');
  await expect(dialog).toBeVisible();
  await expect(input).toBeFocused();
  await expect(input).toHaveAttribute('role', 'combobox');
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();

  // It finds a word from a task in another goal, and shows the goal and the path.
  await page.locator('#btn-search').click();
  await expect(dialog).toBeVisible();
  await input.fill(`ZEBRA${stamp}`);
  await expect(options).toHaveCount(1);
  await expect(options.first()).toContainText(child);
  await expect(options.first()).toContainText(`${home} › ${parent}`);
  await expect(options.first()).toContainText(childId!);
  await expect(options.first()).toHaveAttribute('aria-selected', 'true');
  await expect(input).toHaveAttribute('aria-activedescendant', 'search-option-0');

  // Enter picks it: the goal opens, the parent expands, and the task is highlighted.
  await page.keyboard.press('Enter');
  await expect(dialog).toBeHidden();
  await expect(page.locator('#tabs-container [data-select-tab]', { hasText: home })).toHaveAttribute('aria-selected', 'true');
  await expect(card(page, child)).toBeVisible();
  await expect(card(page, child)).toHaveAttribute('data-highlighted', 'true');
  await expect(card(page, child)).toBeInViewport();
  await expect(card(page, child)).not.toHaveAttribute('data-highlighted');
  await saved(page);

  // A short ID finds its task first; arrow keys move and a click picks.
  await page.locator('[data-select-tab]', { hasText: other }).click();
  await page.keyboard.press('ControlOrMeta+k');
  await input.fill(String(stamp));
  await expect(options).toHaveCount(4);
  await page.keyboard.press('ArrowDown');
  await expect(options.nth(1)).toHaveAttribute('aria-selected', 'true');
  await expect(options.first()).toHaveAttribute('aria-selected', 'false');
  await page.keyboard.press('ArrowUp');
  await expect(options.first()).toHaveAttribute('aria-selected', 'true');
  await input.fill(parentId!.toUpperCase());
  await expect(options).toHaveCount(1);
  await expect(options.first()).toContainText(parent);
  await expect(options.first()).toContainText(home);
  await options.first().click();
  await expect(dialog).toBeHidden();
  await expect(page.locator('#tabs-container [data-select-tab]', { hasText: home })).toHaveAttribute('aria-selected', 'true');
  await expect(card(page, parent)).toHaveAttribute('data-highlighted', 'true');

  // Another open dialog keeps the shortcut.
  await page.locator('#btn-templates').click();
  await expect(page.locator('.p-dialog')).toBeVisible();
  await page.keyboard.press('ControlOrMeta+k');
  await expect(dialog).toHaveCount(0);
});
