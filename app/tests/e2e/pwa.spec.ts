import { test, expect } from '@playwright/test';

test('loads bundled styles and icons, and keeps goals after reloading offline', async ({ page, context }) => {
  const errors: string[] = [];
  const externalRequests: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('request', request => {
    if (new URL(request.url()).origin !== new URL(test.info().project.use.baseURL!).origin) externalRequests.push(request.url());
  });
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Goaal', exact: true })).toBeVisible();
  await page.getByLabel('More options', { exact: true }).click();
  await expect(page.locator('#btn-agent-bridge svg')).toBeVisible();
  await expect(page.locator('#viewport')).toHaveCSS('background-color', 'rgb(248, 250, 252)');
  await expect(page.locator('#btn-agent-bridge')).toHaveCSS('display', 'flex');

  await page.getByRole('button', { name: 'MCP / CLI' }).click();
  await page.locator('#cli-input').fill('goaal goal create "Offline test goal"');
  await page.locator('#cli-input').press('Enter');
  await expect(page.locator('#bridge-output')).toContainText('Created goal tab "Offline test goal"');
  await page.evaluate(() => window.GoalOrganogramAgent.execCLI('goaal task add "Offline test task"'));

  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
    if (!navigator.serviceWorker.controller) {
      await new Promise(resolve => navigator.serviceWorker.addEventListener('controllerchange', resolve, { once: true }));
    }
    await document.fonts.ready;
  });
  await context.setOffline(true);
  await page.reload();
  await expect(page.locator('#tabs-container')).toContainText('Offline test goal');
  await expect(page.locator('#nodes-layer')).toContainText('Offline test task');
  await expect(page.locator('#pwa-status-badge')).toContainText('Offline');
  await page.getByLabel('More options', { exact: true }).click();
  await expect(page.locator('#btn-agent-bridge svg')).toBeVisible();
  expect(await page.evaluate(() => document.fonts.check('400 16px Inter'))).toBe(true);
  await page.evaluate(() => window.GoalOrganogramAgent.execCLI('goaal task add "Created offline"'));
  await page.reload();
  await expect(page.locator('#nodes-layer')).toContainText('Created offline');
  expect(errors).toEqual([]);
  expect(externalRequests).toEqual([]);
});

test('serves an installable manifest and all icon sizes', async ({ page, request }) => {
  await page.goto('/');
  const manifestURL = await page.locator('link[rel="manifest"]').getAttribute('href');
  const response = await request.get(manifestURL!);
  expect(response.ok()).toBe(true);
  const manifest: { display: string; start_url: string; icons: { src: string; sizes: string }[] } = await response.json();
  expect(manifest.display).toBe('standalone');
  expect(manifest.start_url).toBe('/');
  expect(manifest.icons.map(icon => icon.sizes)).toEqual(['192x192', '512x512', '512x512']);
  for (const icon of manifest.icons) {
    const image = await request.get(`/${icon.src}`);
    expect(image.ok()).toBe(true);
    expect(image.headers()['content-type']).toContain('image/png');
  }
});

test('always offers the app and explains how to install when the browser has no prompt', async ({ page }) => {
  await page.goto('/');
  await page.getByLabel('More options', { exact: true }).click();
  const button = page.locator('#btn-pwa-install');
  await expect(button).toBeVisible();
  await button.click();
  const modal = page.locator('#install-modal-backdrop');
  await expect(modal).toBeVisible();
  await expect(modal).toContainText('Add to Home Screen');
  await expect(page.locator('#install-modal-status')).toHaveText(/Ready to work offline|Offline setup pending/);
  await page.keyboard.press('Escape');
  await expect(modal).toBeHidden();
});
