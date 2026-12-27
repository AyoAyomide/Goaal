import { test, expect } from '@playwright/test';

// Tailwind only generates classes it finds in its content files. Cards, badges, and the
// task editor are rendered from src/main.ts, so if those files stop being scanned the
// app loses its styling while still working. These checks fail if that happens.
test('styles used only in the app code are generated, in light and dark mode', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('#save-status')).toHaveText('Saved to file');
  await page.evaluate(() => window.GoalOrganogramAgent.execCLI(`goaal goal create "Styled ${Date.now()}"`));
  await page.evaluate(() => window.GoalOrganogramAgent.execCLI('goaal task add "First milestone"'));
  await expect(page.locator('#save-status')).toHaveText('Saved to file');

  const goalBadge = page.locator('[data-node-card] span', { hasText: 'MAIN GOAL' }).first();
  const milestoneBadge = page.locator('[data-node-card] span', { hasText: 'MILESTONE' }).first();
  const card = page.locator('[data-node-card]').first();

  await page.evaluate(() => document.documentElement.classList.remove('dark'));
  await expect(goalBadge).toHaveCSS('background-color', 'rgb(79, 70, 229)'); // indigo-600
  await expect(milestoneBadge).toHaveCSS('color', 'rgb(67, 56, 202)'); // indigo-700 (light)
  await expect(card).toHaveCSS('border-top-left-radius', '16px'); // rounded-2xl

  await page.evaluate(() => document.documentElement.classList.add('dark'));
  await expect(card).toHaveCSS('background-color', 'rgba(23, 23, 23, 0.95)'); // dark:bg-neutral-900/95
  await expect(milestoneBadge).toHaveCSS('color', 'rgb(165, 180, 252)'); // dark:text-indigo-300
});
