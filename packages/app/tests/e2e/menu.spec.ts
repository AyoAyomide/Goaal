import { test, expect } from '@playwright/test';
import type { Page } from '@playwright/test';

const openMenu = (page: Page) => page.getByLabel('More options', { exact: true }).click();

test('the menu has no install or "Opens" item and no pan hint', async ({ page }) => {
  await page.goto('/');
  await openMenu(page);
  const menu = page.locator('#workspace-menu');
  await expect(menu.getByRole('button').first()).toHaveAccessibleName('Goal history');
  await expect(page.locator('#btn-manual')).toBeVisible();
  await expect(page.locator('#btn-pwa-install')).toHaveCount(0);
  await expect(page.locator('#btn-open-preference')).toHaveCount(0);
  await expect(menu).not.toContainText('Install');
  await expect(menu).not.toContainText('Get the app');
  await expect(menu).not.toContainText('Opens');
  await expect(menu).not.toContainText('Drag to pan');
});

test('Settings holds dark mode, wheel zoom, the review step and MCP / CLI', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('#save-status')).toHaveText('Saved to file');
  await openMenu(page);
  const menu = page.locator('#workspace-menu');
  for (const text of ['mode', 'Zoom with wheel', 'Allow Review', 'MCP / CLI']) await expect(menu).not.toContainText(text);
  await menu.getByRole('button', { name: 'Settings' }).click();
  await expect(menu).not.toHaveAttribute('open', '');
  const dialog = page.getByRole('dialog', { name: 'Settings' });
  await expect(dialog.getByRole('checkbox')).toHaveCount(3);
  const dark = dialog.getByRole('checkbox', { name: 'Dark mode' });
  await expect(dark).not.toBeChecked();
  await dark.click();
  await expect(page.locator('html')).toHaveClass(/dark/);
  await page.reload();
  await expect(page.locator('html')).toHaveClass(/dark/);
  await openMenu(page);
  await menu.getByRole('button', { name: 'Settings' }).click();
  await expect(dark).toBeChecked();
  await dialog.getByRole('button', { name: 'MCP / CLI' }).click();
  await expect(page.locator('#cli-input')).toBeVisible();
  await expect(dialog).toBeHidden();
});

test('Manual opens from the menu, shows the notes and closes with Esc', async ({ page }) => {
  await page.goto('/');
  await openMenu(page);
  await page.getByRole('button', { name: 'Manual' }).click();
  const dialog = page.getByRole('dialog', { name: 'Manual' });
  await expect(dialog).toBeVisible();
  for (const title of ['Map', 'Tasks', 'Goals', 'Keys', 'Sharing, export and import', 'Command line']) {
    await expect(dialog.getByRole('heading', { name: title, exact: true })).toBeVisible();
  }
  await expect(dialog).toContainText('swipe with two fingers');
  await expect(dialog).toContainText('Zoom with wheel');
  await expect(dialog).toContainText('Alt+Shift+Left or Right');
  await expect(dialog).toContainText('goaal start opens the web app.');
  // Chromium on Linux and Windows says Ctrl; on a Mac it says Cmd.
  const mod = await page.evaluate(() => /mac|iphone|ipad/i.test(navigator.userAgent) ? 'Cmd' : 'Ctrl');
  await expect(dialog).toContainText(`Pinch or hold ${mod} and scroll to zoom at the pointer.`);
  await expect(dialog).toContainText(`${mod}+Z undoes.`);

  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(page.locator('#workspace-menu')).not.toHaveAttribute('open', '');
});

test('Manual closes with its close button and by clicking outside', async ({ page }) => {
  await page.goto('/');
  await openMenu(page);
  await page.locator('#btn-manual').click();
  const dialog = page.getByRole('dialog', { name: 'Manual' });
  await expect(dialog).toBeVisible();
  await page.getByRole('button', { name: 'Close manual' }).click();
  await expect(dialog).toBeHidden();

  await openMenu(page);
  await page.locator('#btn-manual').click();
  await expect(dialog).toBeVisible();
  await page.mouse.click(5, 5);
  await expect(dialog).toBeHidden();
});

test('Manual fits a small screen and scrolls', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 480 });
  await page.goto('/');
  await openMenu(page);
  await page.locator('#btn-manual').click();
  const dialog = page.getByRole('dialog', { name: 'Manual' });
  await expect(dialog).toBeVisible();
  const box = await dialog.boundingBox();
  expect(box!.x).toBeGreaterThanOrEqual(0);
  expect(box!.x + box!.width).toBeLessThanOrEqual(360);
  expect(box!.y + box!.height).toBeLessThanOrEqual(480);
  const last = dialog.getByRole('heading', { name: 'Command line', exact: true });
  await last.scrollIntoViewIfNeeded();
  await expect(last).toBeInViewport();
});

test('the menu stays usable while the chat panel is open', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('#save-status')).toHaveText('Saved to file');
  await page.locator('#btn-chat').click();
  await expect(page.getByRole('dialog', { name: 'Chat' })).toBeVisible();
  await openMenu(page);
  // The chat panel sits under the menu's lower items on desktop; they must still take clicks.
  await page.locator('#btn-manual').click({ timeout: 5000 });
  await expect(page.getByRole('dialog', { name: 'Manual' })).toBeVisible();
});
