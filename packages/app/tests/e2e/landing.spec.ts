// The card at goaal.app when Goaal isn't running. A made-up address is answered with this build,
// so the app runs in hosted mode; calls to Goaal on this computer are refused, as for someone
// without it, until a test says Goaal is running. The page only makes them after a click.
import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';

const SITE = 'https://goaal.test';
const LOCAL = 'http://127.0.0.1:4317';

const SYSTEMS = {
  Mac: ['Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/140.0 Safari/537.36', 'MacIntel'],
  Windows: ['Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/140.0 Safari/537.36', 'Win32'],
  Linux: ['Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/140.0 Safari/537.36', 'Linux x86_64'],
  Safari: ['Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/26.0 Safari/605.1.15', 'MacIntel'],
  phone: ['Mozilla/5.0 (Linux; Android 15) AppleWebKit/537.36 Chrome/140.0 Mobile Safari/537.36', 'Linux armv8l'],
} as const;

async function pretend(page: Page, system: keyof typeof SYSTEMS): Promise<void> {
  await page.addInitScript(([agent, platform]) => {
    Object.defineProperty(navigator, 'userAgent', { get: () => agent });
    Object.defineProperty(navigator, 'platform', { get: () => platform });
    Object.defineProperty(navigator, 'userAgentData', { get: () => undefined });
  }, SYSTEMS[system]);
}

// Serves the site. `goaal.running` decides whether Goaal on this computer answers: then it is
// this test's own server, already paired.
async function visit(page: Page, baseURL: string, goaal: { running: boolean; apiVersion?: number } = { running: false }, path = ''): Promise<string[]> {
  const asked: string[] = [];
  await page.route(`${LOCAL}/**`, async route => {
    asked.push(route.request().url());
    if (!goaal.running) return route.abort();
    const url = route.request().url();
    if (new URL(url).pathname === '/api/info') return route.fulfill({ json: { app: 'goaal', version: '9.9.9', apiVersion: goaal.apiVersion ?? 3, paired: true } });
    if (new URL(url).pathname === '/api/pair') return route.fulfill({ json: { token: 'made-up-token' } });
    const response = await fetch(url.replace(LOCAL, baseURL), { method: route.request().method(), headers: { 'content-type': 'application/json' }, body: route.request().postData() ?? undefined });
    await route.fulfill({ status: response.status, headers: { 'content-type': response.headers.get('content-type') ?? '' }, body: Buffer.from(await response.arrayBuffer()) });
  });
  await page.route(`${SITE}/**`, async route => {
    const response = await fetch(route.request().url().replace(SITE, baseURL));
    await route.fulfill({ status: response.status, headers: { 'content-type': response.headers.get('content-type') ?? '' }, body: Buffer.from(await response.arrayBuffer()) });
  });
  await page.goto(SITE + path);
  return asked;
}
const useComputer = (page: Page): Promise<void> => page.getByRole('button', { name: 'Use Goaal on this computer' }).click();

async function appIsBlocked(page: Page): Promise<boolean> {
  return !await page.locator('#btn-chat').evaluate(button => { button.focus(); return document.activeElement === button; });
}

test.use({ serviceWorkers: 'block' });

for (const [system, shell, install] of [
  ['Mac', 'Terminal', `curl -fsSL ${SITE}/install.sh | sh && ~/.local/bin/goaal start --hosted`],
  ['Linux', 'Terminal', `curl -fsSL ${SITE}/install.sh | sh && ~/.local/bin/goaal start --hosted`],
  ['Windows', 'PowerShell', `irm ${SITE}/install.ps1 | iex; goaal start --hosted`],
] as const) {
  test(`the card shows both tabs on ${system}`, async ({ page, baseURL }) => {
    await pretend(page, system);
    await visit(page, baseURL!);
    await useComputer(page);
    const card = page.getByRole('dialog', { name: 'Goaal isn’t running on this computer' });
    await expect(card).toBeVisible();
    expect(await appIsBlocked(page)).toBe(true);

    // A first visit opens on "New to Goaal": the install-and-open command for this system.
    const fresh = card.getByRole('tab', { name: 'New to Goaal' });
    await expect(fresh).toHaveAttribute('aria-selected', 'true');
    const panel = card.getByRole('tabpanel', { name: 'New to Goaal' });
    await expect(panel).toContainText(`Paste this into ${shell}`);
    await expect(panel.locator('#local-connect-install')).toHaveText(install);
    await expect(panel.locator('#local-connect-prompt')).toHaveText(`Install Goaal for me by following ${SITE}/install.md`);
    await expect(card.getByText('Checking again every few seconds.')).toBeVisible();
    await expect(card.getByRole('button', { name: 'Try again' })).toBeVisible();

    await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
    await panel.getByRole('button', { name: 'Copy install command' }).click();
    await expect(panel.getByRole('button', { name: 'Copied' })).toBeVisible();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(install);

    await card.getByRole('tab', { name: 'Already installed' }).click();
    const installed = card.getByRole('tabpanel', { name: 'Already installed' });
    await expect(installed.locator('#local-connect-start')).toHaveText('goaal start --hosted');
    await expect(installed).toContainText('choose Allow');
    await expect(installed).toContainText('goaal start --local');
    await expect(panel).toBeHidden();
    await expect(card.getByText('Checking again every few seconds.')).toBeVisible();
    await expect(card.getByRole('button', { name: 'Try again' })).toBeVisible();
  });
}

test('the tabs switch with the arrow keys, Home and End', async ({ page, baseURL }) => {
  await pretend(page, 'Mac');
  await visit(page, baseURL!);
  await useComputer(page);
  const card = page.locator('#local-connect');
  const fresh = card.getByRole('tab', { name: 'New to Goaal' });
  const installed = card.getByRole('tab', { name: 'Already installed' });
  await expect(card.getByRole('tablist')).toBeVisible();
  await expect(fresh).toHaveAttribute('tabindex', '0');
  await expect(installed).toHaveAttribute('tabindex', '-1');
  await fresh.focus();
  for (const [key, tab] of [['ArrowRight', installed], ['ArrowRight', fresh], ['ArrowLeft', installed], ['Home', fresh], ['End', installed]] as const) {
    await page.keyboard.press(key);
    await expect(tab).toBeFocused();
    await expect(tab).toHaveAttribute('aria-selected', 'true');
    await expect(card.getByRole('tabpanel')).toHaveAttribute('aria-labelledby', (await tab.getAttribute('id'))!);
  }
  // Tab moves from the selected tab into its panel.
  await page.keyboard.press('Tab');
  await expect(page.locator('#local-connect-panel-installed')).toBeFocused();
});

for (const width of [320, 1280]) {
  test(`the card fits a ${width}px screen`, async ({ page, baseURL }) => {
    await page.setViewportSize({ width, height: 640 });
    await pretend(page, 'Windows');
    await visit(page, baseURL!);
    await useComputer(page);
    const card = page.locator('#local-connect');
    await expect(card.getByRole('tablist')).toBeVisible();
    for (const tab of ['New to Goaal', 'Already installed']) {
      await card.getByRole('tab', { name: tab }).click();
      expect(await card.evaluate(element => element.scrollWidth - element.clientWidth)).toBe(0);
      await expect(card.getByRole('button', { name: 'Try again' })).toBeInViewport();
    }
  });
}

test('a phone is asked to open the page on a computer', async ({ page, baseURL }) => {
  await pretend(page, 'phone');
  const asked = await visit(page, baseURL!);
  await expect(page.getByRole('dialog', { name: 'Open this page on your computer' })).toBeVisible();
  await expect(page.locator('#local-connect').locator('#local-connect-install, #local-connect-prompt, [role="tablist"]')).toHaveCount(0);
  expect(await appIsBlocked(page)).toBe(true);
  expect(asked).toEqual([]);
});

test('the page asks nothing of this computer until someone chooses it', async ({ page, baseURL }) => {
  await pretend(page, 'Mac');
  const asked = await visit(page, baseURL!, { running: true });
  await expect(page.getByRole('dialog', { name: 'Open Goaal on this computer' })).toContainText('choose Allow');
  await page.waitForTimeout(4000);
  expect(asked).toEqual([]);
  await useComputer(page);
  await expect(page.locator('#local-connect')).toHaveCount(0);
  expect(asked.length).toBeGreaterThan(0);
  // Goaal has opened in this browser, so the next visit opens it again.
  await page.reload();
  await expect(page.locator('#local-connect')).toHaveCount(0);
});

test('a pairing link opened in the waiting tab connects it', async ({ page, baseURL }) => {
  await pretend(page, 'Mac');
  const asked = await visit(page, baseURL!, { running: true });
  await expect(page.getByRole('dialog', { name: 'Open Goaal on this computer' })).toBeVisible();
  expect(asked).toEqual([]);
  await page.evaluate(() => { location.hash = '#pair=ABCDEFGH&port=4317'; });
  await expect(page.locator('#local-connect')).toHaveCount(0);
  expect(await page.evaluate(() => localStorage.getItem('goaal.pairing.token'))).toBe('made-up-token');
});

test('Safari is told it cannot reach Goaal from this site', async ({ page, baseURL }) => {
  await pretend(page, 'Safari');
  await visit(page, baseURL!);
  const card = page.getByRole('dialog', { name: 'Safari can’t open Goaal from this site' });
  await expect(card).toBeVisible();
  await expect(card.locator('#local-connect-local')).toHaveText('goaal start --local');
  await expect(card).toContainText('Chrome, Edge, or Firefox');
  await expect(card.locator('#local-connect-install')).toHaveText(`curl -fsSL ${SITE}/install.sh | sh && ~/.local/bin/goaal start --local`);
  await expect(card.getByRole('tablist')).toHaveCount(0);
});

test('a browser paired before opens on "Already installed"', async ({ page, baseURL }) => {
  await page.addInitScript(() => localStorage.setItem('goaal.pairing.token', 'earlier-token'));
  await pretend(page, 'Mac');
  await visit(page, baseURL!);
  await expect(page.getByRole('tab', { name: 'Already installed' })).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('#local-connect-start')).toBeVisible();
});

test('the app opens by itself once Goaal is running and paired, and remembers it', async ({ page, baseURL }) => {
  await pretend(page, 'Mac');
  const goaal = { running: false };
  await visit(page, baseURL!, goaal);
  await useComputer(page);
  await expect(page.getByRole('tab', { name: 'New to Goaal' })).toHaveAttribute('aria-selected', 'true');

  goaal.running = true;
  await expect(page.locator('#local-connect')).toHaveCount(0, { timeout: 10_000 });
  expect(await appIsBlocked(page)).toBe(false);

  // Next time Goaal isn't running, the card starts on "Already installed".
  goaal.running = false;
  await page.reload();
  await expect(page.getByRole('tab', { name: 'Already installed' })).toHaveAttribute('aria-selected', 'true');
});

test('Goaal 1.4 and older get the update card before the page touches any goals', async ({ page, baseURL }) => {
  await pretend(page, 'Mac');
  await visit(page, baseURL!, { running: true, apiVersion: 2 });
  await useComputer(page);
  await expect(page.getByRole('heading', { name: 'Update Goaal to continue' })).toBeVisible();
  expect(await appIsBlocked(page)).toBe(true);
});

test('an invite waits until Goaal runs, and opens in the tab on screen', async ({ page, baseURL }) => {
  const goaal = { running: false };
  const asked = await visit(page, baseURL!, goaal, '/#join=GOAAL-test');
  await expect(page.locator('#local-connect-invite')).toContainText('You were invited to a goal');
  expect(asked).toEqual([]);
  // Goaal opens a new tab with a pairing link, and the first one goes to the background.
  await page.evaluate(() => Object.defineProperty(document, 'hidden', { configurable: true, get: () => true }));
  const opened = await page.context().newPage();
  goaal.running = true;
  await visit(opened, baseURL!, goaal, '/#pair=ABCDEFGH&port=4317');
  await expect(opened.getByRole('dialog').getByLabel('Invite link or code')).toHaveValue('GOAAL-test');
  // Back in the first tab, the same invite does not open again.
  await expect(page.locator('#local-connect')).toHaveCount(0);
  await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await expect(page).toHaveURL(`${SITE}/`);
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('an invite in Safari can be opened in Goaal itself', async ({ page, baseURL }) => {
  await pretend(page, 'Safari');
  await visit(page, baseURL!, { running: false }, '/#join=GOAAL-test');
  const invite = page.locator('#local-connect-invite');
  await expect(invite.getByRole('link', { name: 'open the invite in Goaal' })).toHaveAttribute('href', `${LOCAL}/#join=GOAAL-test`);
  await expect(invite.getByRole('button', { name: 'Copy invite link' })).toBeVisible();
});
