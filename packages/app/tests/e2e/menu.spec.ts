import { test, expect } from '@playwright/test';
import type { Page } from '@playwright/test';

const openMenu = (page: Page) => page.getByLabel('More options', { exact: true }).click();

test('Settings holds dark mode, wheel zoom, the review step, MCP / CLI and the whole workspace', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('#save-status')).toHaveText('Saved to file');
  await openMenu(page);
  const menu = page.locator('#workspace-menu');
  for (const text of ['mode', 'Zoom with wheel', 'Allow Review', 'MCP / CLI', 'workspace']) await expect(menu).not.toContainText(text);
  await menu.getByRole('button', { name: 'Settings' }).click();
  await expect(menu).not.toHaveAttribute('open', '');
  const dialog = page.getByRole('dialog', { name: 'Settings' });
  await expect(dialog.getByRole('checkbox')).toHaveCount(4);
  const dark = dialog.getByRole('checkbox', { name: 'Dark mode' });
  const hideDots = dialog.getByRole('checkbox', { name: 'Hide dot grid' });
  await expect(dark).not.toBeChecked();
  await expect(hideDots).not.toBeChecked();
  await dark.click();
  await hideDots.click();
  await expect(page.locator('html')).toHaveClass(/dark/);
  await expect(page.locator('#viewport')).toHaveClass(/no-grid-dots/);
  await expect(page.locator('#viewport')).toHaveCSS('background-image', 'none');
  await page.reload();
  await expect(page.locator('html')).toHaveClass(/dark/);
  await expect(page.locator('#viewport')).toHaveClass(/no-grid-dots/);
  await openMenu(page);
  await menu.getByRole('button', { name: 'Settings' }).click();
  await expect(dark).toBeChecked();
  await expect(hideDots).toBeChecked();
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
