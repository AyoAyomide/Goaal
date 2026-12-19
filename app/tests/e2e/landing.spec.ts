// The landing page at goaal.app. A made-up address is answered with this build, so the app runs
// in hosted mode; calls to Goaal on this computer are refused, as for someone without it.
import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';

const SITE = 'https://goaal.test';

async function visit(page: Page, baseURL: string): Promise<void> {
  await page.route('http://127.0.0.1:4317/**', route => route.abort());
  await page.route(`${SITE}/**`, async route => {
    const response = await fetch(route.request().url().replace(SITE, baseURL));
    await route.fulfill({ status: response.status, headers: { 'content-type': response.headers.get('content-type') ?? '' }, body: Buffer.from(await response.arrayBuffer()) });
  });
  await page.goto(SITE);
  await expect(page.locator('#landing-title')).toHaveText('Turn a big goal into small steps you can see');
  // The app behind the page cannot take keyboard focus.
  expect(await page.locator('#btn-chat').evaluate(button => { button.focus(); return document.activeElement === button; })).toBe(false);
}

test.use({ serviceWorkers: 'block' });

for (const width of [320, 1280]) {
  test(`the landing page fits a ${width}px screen and scrolls`, async ({ page, baseURL }) => {
    await page.setViewportSize({ width, height: 700 });
    await visit(page, baseURL!);
    const landing = page.locator('#landing');
    expect(await landing.evaluate(element => element.scrollWidth - element.clientWidth)).toBe(0);
    await page.getByRole('link', { name: 'Get Goaal' }).click();
    await expect(page.locator('#get-goaal')).toBeInViewport();
  });
}

for (const [name, userAgent, platform, app, command] of [
  ['Mac', 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/140.0 Safari/537.36', 'MacIntel', 'Terminal', `curl -fsSL ${SITE}/install.sh | sh && ~/.local/bin/goaal start --hosted`],
  ['Safari', 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/26.0 Safari/605.1.15', 'MacIntel', 'Terminal', `curl -fsSL ${SITE}/install.sh | sh && ~/.local/bin/goaal start --local`],
  ['Windows', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/140.0 Safari/537.36', 'Win32', 'PowerShell', `irm ${SITE}/install.ps1 | iex; goaal start --hosted`],
  ['phone', 'Mozilla/5.0 (Linux; Android 15) AppleWebKit/537.36 Chrome/140.0 Mobile Safari/537.36', 'Linux armv8l', null, null],
] as const) {
  test(`the landing page explains how to get Goaal on a ${name}`, async ({ page, baseURL }) => {
    await page.addInitScript(([agent, system]) => {
      Object.defineProperty(navigator, 'userAgent', { get: () => agent });
      Object.defineProperty(navigator, 'platform', { get: () => system });
      Object.defineProperty(navigator, 'userAgentData', { get: () => undefined });
    }, [userAgent, platform]);
    await visit(page, baseURL!);
    if (command) {
      await expect(page.getByRole('heading', { name: `Open ${app}` })).toBeVisible();
      await expect(page.locator('#landing-install')).toHaveText(command);
      // The prompt works on its own: assistants cannot read this page by fetching it.
      const prompt = page.locator('#landing-agent-prompt');
      await expect(prompt).toContainText(command);
      for (const agent of ['claude', 'cursor', 'codex']) await expect(prompt).toContainText(`goaal connect ${agent}`);
    } else {
      await expect(page.getByRole('heading', { name: 'Open this page on your computer' })).toBeVisible();
      await expect(page.locator('#landing-install, #landing-agent-prompt')).toHaveCount(0);
    }
  });
}
