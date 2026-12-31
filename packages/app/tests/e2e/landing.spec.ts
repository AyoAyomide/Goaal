// goaal.app without a server for goals online: how to use Goaal on a computer, and invites. A made-up address is
// answered with this build, so the page knows it is the hosted site. It never calls Goaal on this computer, also when
// that is running. guests.spec.ts tests the goals online.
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

// Serves the site. Returns every call to this computer: there must be none.
async function visit(page: Page, baseURL: string, path = ''): Promise<string[]> {
  const asked: string[] = [];
  page.on('request', request => { if (/^https?:\/\/(127\.0\.0\.1|localhost)/.test(request.url())) asked.push(request.url()); });
  await page.route(`${SITE}/**`, async route => {
    const response = await fetch(route.request().url().replace(SITE, baseURL));
    await route.fulfill({ status: response.status, headers: { 'content-type': response.headers.get('content-type') ?? '' }, body: Buffer.from(await response.arrayBuffer()) });
  });
  await page.goto(SITE + path);
  return asked;
}


test.use({ serviceWorkers: 'block' });

test('the site never calls this computer, also for a browser that Goaal 2.0 had connected', async ({ page, baseURL }) => {
  await pretend(page, 'Mac');
  await page.addInitScript(() => { if (!sessionStorage.getItem('filled')) { sessionStorage.setItem('filled', '1'); localStorage.setItem('goaal.pairing.token', 'earlier-token'); } });
  const asked = await visit(page, baseURL!);
  const card = page.getByRole('dialog', { name: 'Your goals are on your computer' });
  await expect(card.getByRole('link', { name: 'Open my goals' })).toHaveAttribute('href', `${LOCAL}/`);
  expect(await page.evaluate(() => localStorage.getItem('goaal.pairing.token'))).toBeNull();
  await page.waitForTimeout(4000);
  expect(asked).toEqual([]);
  // The next visit says the same.
  await page.reload();
  await expect(card).toBeVisible();
  // And the browser would not let the page call it.
  const rules = await page.locator('meta[http-equiv="Content-Security-Policy"]').getAttribute('content');
  expect(rules).toContain("connect-src 'self'");
  expect(rules).not.toMatch(/127\.0\.0\.1|localhost/);
});

test('the link that Goaal 2.0 opens leads to the goals on the computer', async ({ page, baseURL }) => {
  await pretend(page, 'Mac');
  await visit(page, baseURL!, '/#pair=ABCDEFGH&port=4400');
  await expect(page.locator('#open-local')).toHaveAttribute('href', 'http://127.0.0.1:4400/');
  await expect(page).toHaveURL(`${SITE}/`);
});

test('an invite leads to Goaal on the computer, or can be copied', async ({ page, baseURL }) => {
  await pretend(page, 'Mac');
  const asked = await visit(page, baseURL!, '/#join=GOAAL-test');
  const card = page.getByRole('dialog', { name: 'You were invited to a goal' });
  await expect(card.getByRole('link', { name: 'Open the invite in Goaal' })).toHaveAttribute('href', `${LOCAL}/#join=GOAAL-test`);
  await expect(card.locator('#install-command')).toHaveCount(0);
  await card.getByRole('button', { name: 'I don’t have Goaal yet' }).click();
  await expect(card.locator('#install-command')).toContainText('install.sh');
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await card.getByRole('button', { name: 'Copy invite link' }).click();
  await expect(card.getByRole('button', { name: 'Copied' })).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('https://goaal.app/#join=GOAAL-test');
  // Another invite, opened in the same tab.
  await page.evaluate(() => { location.hash = '#join=GOAAL-two'; });
  await expect(card.locator('#open-invite')).toHaveAttribute('href', `${LOCAL}/#join=GOAAL-two`);
  expect(asked).toEqual([]);
});
