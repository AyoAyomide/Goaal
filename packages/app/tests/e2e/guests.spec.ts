// Goals online, for a guest. As in landing.spec.ts, a made-up address is answered with this build. Here the page
// also names a server for goals online: a real one, with sign-in on, that the page asks from another origin.
import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';

const SITE = 'https://goaal.test';
const LOCAL = 'http://127.0.0.1:4317';
const START = fileURLToPath(new URL('../../../server/src/node/start.ts', import.meta.url));
const PHONE = 'Mozilla/5.0 (Linux; Android 15) AppleWebKit/537.36 Chrome/140.0 Mobile Safari/537.36';
const SAFARI = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/26.0 Safari/605.1.15';
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a9XcAAAAASUVORK5CYII=', 'base64');

let home = '';
let cloud = '';
const server = async (...args: string[]): Promise<string> => (await promisify(execFile)(process.execPath, [START, ...args, '--data-dir', join(home, 'data')], {
  cwd: home,
  env: {
    PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, HOME: home, USERPROFILE: home,
    GOAAL_AUTH: 'openid', GOAAL_AUTH_ISSUER: 'https://sign-in.test', GOAAL_AUTH_AUDIENCE: 'test', GOAAL_AUTH_KEYS: '{"keys":[]}',
    GOAAL_ALLOWED_ORIGINS: SITE, GOAAL_GUEST_MAX_GOALS: '3', GOAAL_GUESTS_PER_ADDRESS: '1000',
  },
})).stdout;

test.beforeAll(async () => {
  home = await mkdtemp(join(tmpdir(), 'goaal-guests-'));
  cloud = JSON.parse(await server('start', '--json', '--any-port')).url.replace(/\/$/, '');
});
test.afterAll(async () => {
  await server('stop');
  await rm(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

test.use({ serviceWorkers: 'block' });

// What reached the server online, and what was asked of this computer.
async function site(page: Page, baseURL: string, { online = true, system = '' } = {}): Promise<{ sent: string[]; local: string[] }> {
  const seen = { sent: [] as string[], local: [] as string[] };
  // The server of this test is on this computer, which Chrome asks about first.
  await page.context().grantPermissions(['local-network-access'], { origin: SITE }).catch(() => {});
  if (system) await page.addInitScript(agent => Object.defineProperty(navigator, 'userAgent', { get: () => agent }), system);
  page.on('request', request => { if (request.url().startsWith(cloud)) seen.sent.push(`${request.method()} ${new URL(request.url()).pathname} ${request.postData() ?? ''}`); });
  await page.route(`${LOCAL}/**`, route => { seen.local.push(route.request().url()); return route.abort(); });
  await page.route(`${SITE}/**`, async route => {
    const response = await fetch(route.request().url().replace(SITE, baseURL));
    let body = Buffer.from(await response.arrayBuffer());
    // As vite.config.ts does with GOAAL_CLOUD_URL.
    if (online && response.headers.get('content-type')?.includes('text/html')) {
      body = Buffer.from(body.toString().replace('<meta name="goaal-cloud" content="">', `<meta name="goaal-cloud" content="${cloud}">`).replace('connect-src', `connect-src ${cloud}`));
    }
    await route.fulfill({ status: response.status, headers: { 'content-type': response.headers.get('content-type') ?? '' }, body });
  });
  await page.goto(SITE);
  return seen;
}

async function start(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Start now' }).click();
  await expect(page.locator('#save-status')).toHaveText('Saved');
  await expect(page.locator('#start-page')).toHaveCount(0);
}
const command = (page: Page, text: string): Promise<unknown> => page.evaluate(line => window.GoalOrganogramAgent.execCLI(line), text);
const goal = (page: Page, title: string) => page.locator('[data-node-title]', { hasText: title });
const online = (page: Page): Promise<string> => page.evaluate(async address => (await fetch(`${address}/api/workspace`, { headers: { Authorization: `Bearer ${localStorage.getItem('goaal.guest.token')}` } })).text(), cloud);

test('a new visitor starts without an account, and finds the goals again', async ({ page, baseURL }) => {
  const seen = await site(page, baseURL!);
  const card = page.getByRole('dialog', { name: 'Plan your goals with Goaal' });
  await expect(card).toContainText('when nobody uses them for 7 days');
  await expect(card).toContainText('can read them');
  // Nothing is asked of this computer, so the browser shows no question about it.
  expect(seen.local).toEqual([]);

  await start(page);
  await command(page, 'goaal goal create "Run a marathon"');
  await expect(goal(page, 'Run a marathon')).toBeVisible();
  await expect.poll(() => online(page)).toContain('Run a marathon');

  const date = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
  await expect(page.locator('#btn-guest')).toContainText('kept until');
  await page.locator('#btn-guest').click();
  const shown = await page.locator('#guest-delete-date').textContent();
  expect(Math.abs(new Date(shown!).getTime() - date.getTime())).toBeLessThan(2 * 24 * 60 * 60 * 1000);

  await page.reload();
  await expect(goal(page, 'Run a marathon')).toBeVisible();
  expect(seen.sent.filter(line => line.startsWith('POST /api/guest'))).toHaveLength(1);
  expect(seen.local).toEqual([]);
});

test('goals of this computer never reach the server, and come back unchanged', async ({ page, baseURL }) => {
  const goals = (title: string) => ({ activeTabId: 'mine', tabs: [{ id: 'mine', tree: { id: 'mine-root', title, completed: false, collapsed: false, children: [] } }] });
  const kept = {
    goal_organogram_file_sync_v1: JSON.stringify({ base: null, local: goals('Private plan'), revision: 0 }),
    goal_organogram_workspace_v2: JSON.stringify(goals('Older private plan')),
    goal_organogram_data_v1: JSON.stringify(goals('Oldest private plan').tabs[0]!.tree),
  };
  await page.addInitScript(items => {
    if (sessionStorage.getItem('filled')) return;
    sessionStorage.setItem('filled', '1');
    for (const [key, value] of Object.entries(items)) localStorage.setItem(key, value);
  }, kept);
  const seen = await site(page, baseURL!);
  await start(page);
  await command(page, 'goaal goal create "Online plan"');
  await expect.poll(() => online(page)).toContain('Online plan');
  expect(await online(page)).not.toMatch(/private plan/i);
  expect(seen.sent.join('\n')).not.toMatch(/private plan/i);
  expect(await page.evaluate(keys => keys.map(key => localStorage.getItem(key)), Object.keys(kept))).toEqual(Object.values(kept));

  // How to use a computer: the card about it, and back to the same goals.
  await page.locator('#btn-guest').click();
  await page.getByRole('button', { name: 'Get Goaal for a computer' }).click();
  await expect(page.getByRole('dialog', { name: 'Goaal on your computer' })).toBeVisible();
  await page.getByRole('button', { name: 'Back to my online goals' }).click();
  await expect(page.locator('#start-page')).toHaveCount(0);
  await expect(goal(page, 'Online plan')).toBeVisible();
  await expect(goal(page, 'Private plan')).toHaveCount(0);
  expect(seen.local).toEqual([]);
});

test('an invite and the card about a computer lead back to the online goals', async ({ page, baseURL }) => {
  const seen = await site(page, baseURL!);
  await page.getByRole('button', { name: 'Get Goaal for this computer' }).click();
  await expect(page.locator('#install-command')).toBeVisible();
  await page.getByRole('button', { name: 'Use Goaal online instead' }).click();
  await start(page);
  await command(page, 'goaal goal create "Online plan"');
  await page.evaluate(() => { location.hash = '#join=GOAAL-test'; });
  const invite = page.getByRole('dialog', { name: 'You were invited to a goal' });
  await expect(invite.locator('#open-invite')).toHaveAttribute('href', `${LOCAL}/#join=GOAAL-test`);
  await invite.getByRole('button', { name: 'Back to my online goals' }).click();
  await expect(page).toHaveURL(`${SITE}/`);
  await expect(goal(page, 'Online plan')).toBeVisible();
  expect(seen.sent.join('\n')).not.toContain('GOAAL-test');
  expect(seen.local).toEqual([]);
});

test('a guest sees nothing that only works on a computer', async ({ page, baseURL }) => {
  const seen = await site(page, baseURL!);
  await start(page);
  for (const id of ['btn-share', 'btn-join-share', 'btn-agent-bridge']) await expect(page.locator(`#${id}`)).toHaveCount(0);
  await page.waitForTimeout(6000);
  const asked = [...new Set(seen.sent.map(line => line.split(' ')[1]))];
  expect(asked.filter(path => /shares|events|pair/.test(path!))).toEqual([]);
  // A page that is only open: goals and work about every 10 and 20 seconds.
  expect(seen.sent.length).toBeLessThan(20);
});

test('images show, download, and are in a copy of the goals', async ({ page, baseURL }) => {
  await site(page, baseURL!);
  await start(page);
  await command(page, 'goaal goal create "Picture goal"');
  const card = page.locator('[data-node-card]', { has: goal(page, 'Picture goal') });
  const chooser = page.waitForEvent('filechooser');
  await card.locator('[data-node-attach]').click();
  await (await chooser).setFiles([{ name: 'pixel.png', mimeType: 'image/png', buffer: png }]);
  await expect.poll(() => online(page)).toContain('pixel.png');
  await page.reload();
  await goal(page, 'Picture goal').click();
  await page.getByRole('tab', { name: 'Attachments' }).click();
  await expect.poll(() => page.locator('.attachment-thumb-image').evaluate(image => (image as HTMLImageElement).naturalWidth)).toBe(1);
  await page.getByRole('button', { name: 'Preview pixel.png', exact: true }).click();
  const viewer = page.getByRole('dialog', { name: 'Preview pixel.png', exact: true });
  await expect.poll(() => viewer.locator('img').evaluate(image => (image as HTMLImageElement).naturalWidth)).toBe(1);
  const saving = page.waitForEvent('download');
  await viewer.getByRole('button', { name: 'Download', exact: true }).click();
  const chunks: Buffer[] = [];
  for await (const chunk of await (await saving).createReadStream()) chunks.push(chunk as Buffer);
  expect(Buffer.concat(chunks).equals(png)).toBe(true);
  await viewer.getByRole('button', { name: 'Close preview' }).click();

  await page.keyboard.press('Escape');
  await page.locator('#btn-guest').click();
  const copying = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download a copy' }).click();
  const copy: Buffer[] = [];
  for await (const chunk of await (await copying).createReadStream()) copy.push(chunk as Buffer);
  expect(Buffer.concat(copy).toString()).toContain(png.toString('base64'));
});

test('a guest at the limit reads why nothing more is saved', async ({ page, baseURL }) => {
  await site(page, baseURL!);
  await start(page);
  for (const title of ['One', 'Two', 'Three', 'Four']) await command(page, `goaal goal create "${title}"`);
  await expect(page.locator('#save-status')).toContainText(/goals/);
  await expect(page.locator('#save-status')).toContainText('Your changes are kept in this browser.');
});

test('after the goals were deleted, a guest can keep the copy and start again', async ({ page, baseURL }) => {
  await site(page, baseURL!);
  await start(page);
  await command(page, 'goaal goal create "Forgotten goal"');
  await expect.poll(() => online(page)).toContain('Forgotten goal');
  const control = new DatabaseSync(join(home, 'data', 'control.db'));
  control.exec('PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000');
  control.exec("UPDATE users SET expires_at = 1 WHERE expires_at IS NOT NULL");
  control.close();
  await page.reload();
  const card = page.getByRole('dialog', { name: 'These goals are not on our server anymore' });
  await expect(card).toBeVisible();
  const saving = page.waitForEvent('download');
  await card.getByRole('button', { name: 'Download my copy' }).click();
  const chunks: Buffer[] = [];
  for await (const chunk of await (await saving).createReadStream()) chunks.push(chunk as Buffer);
  expect(Buffer.concat(chunks).toString()).toContain('Forgotten goal');

  await card.getByRole('button', { name: 'Start again' }).click();
  await expect(page.locator('#save-status')).toHaveText('Saved');
  await expect(card).toHaveCount(0);
  await expect(goal(page, 'Forgotten goal')).toHaveCount(0);
  expect(await online(page)).not.toContain('Forgotten goal');
});

test('a guest deletes everything, on the server and in every tab of the browser', async ({ page, baseURL }) => {
  await site(page, baseURL!);
  await expect(page.locator('#start-privacy')).toHaveAttribute('href', '/privacy/');
  await start(page);
  await command(page, 'goaal goal create "Secret plan"');
  await expect.poll(() => online(page)).toContain('Secret plan');
  const token = await page.evaluate(() => localStorage.getItem('goaal.guest.token'));
  const second = await page.context().newPage();
  await site(second, baseURL!);
  await expect(goal(second, 'Secret plan')).toBeVisible();

  await page.locator('#btn-guest').click();
  await page.getByRole('button', { name: 'Delete my goals now' }).click();
  await page.locator('#modal-cancel').click();
  expect(await online(page)).toContain('Secret plan');
  await page.getByRole('button', { name: 'Delete my goals now' }).click();
  await page.locator('#modal-confirm').click();
  for (const tab of [page, second]) {
    await expect(tab.getByRole('dialog', { name: 'Plan your goals with Goaal' })).toBeVisible();
    await expect(tab.locator('#app')).not.toContainText('Secret plan');
  }
  expect(await page.evaluate(() => JSON.stringify({ ...localStorage }))).not.toMatch(/Secret plan|goaal\.cloud|goaal\.guest/);
  const status = await page.evaluate(async ([address, old]) => (await fetch(`${address}/api/workspace`, { headers: { Authorization: `Bearer ${old}` } })).status, [cloud, token]);
  expect(status).toBe(401);
  // A new start is empty.
  await start(page);
  expect(await online(page)).not.toContain('Secret plan');
});

test('a page that closes while it saves does not write a deleted copy back', async ({ page, baseURL }) => {
  await site(page, baseURL!);
  await start(page);
  await command(page, 'goaal goal create "Secret plan"');
  await expect.poll(() => online(page)).toContain('Secret plan');
  await page.evaluate(() => { for (const key of Object.keys(localStorage)) if (key.startsWith('goaal.cloud.') || key === 'goaal.guest.token') localStorage.removeItem(key); });
  await command(page, 'goaal goal create "Late change"');
  await page.waitForTimeout(1500);
  expect(await page.evaluate(() => JSON.stringify({ ...localStorage }))).not.toMatch(/Secret plan|Late change/);
});

test('when deleting fails, the goals stay and the guest reads why', async ({ page, baseURL }) => {
  await site(page, baseURL!);
  await start(page);
  await command(page, 'goaal goal create "Still here"');
  await expect.poll(() => online(page)).toContain('Still here');
  await page.route(`${cloud}/api/account`, route => route.request().method() === 'DELETE' ? route.abort() : route.fallback());
  await page.locator('#btn-guest').click();
  await page.getByRole('button', { name: 'Delete my goals now' }).click();
  await page.locator('#modal-confirm').click();
  await expect(page.locator('#guest-modal').getByRole('alert')).toContainText('may still be there');
  await expect(goal(page, 'Still here')).toBeVisible();
});

for (const [name, system] of [['a phone', PHONE], ['Safari', SAFARI]] as const) {
  test(`${name} can start online`, async ({ page, baseURL }) => {
    await page.setViewportSize({ width: 320, height: 640 });
    await site(page, baseURL!, { system });
    const box = await page.locator('#start-page > *').first().boundingBox();
    expect(box!.x).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width).toBeLessThanOrEqual(320);
    await start(page);
    await expect(page.locator('#btn-guest')).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  });
}

test('someone who used this site with their own computer can start online too', async ({ page, baseURL }) => {
  await page.addInitScript(() => localStorage.setItem('goaal.connected', '1'));
  await site(page, baseURL!);
  await expect(page.getByRole('dialog', { name: 'Your goals open on your computer now' })).toBeVisible();
  await page.getByRole('button', { name: 'Use Goaal online instead' }).click();
  await start(page);
});

test('without a server for goals online, the site only says how to install Goaal', async ({ page, baseURL }) => {
  const seen = await site(page, baseURL!, { online: false });
  await expect(page.getByRole('dialog', { name: 'Goaal on your computer' })).toBeVisible();
  await expect(page.getByText('online instead')).toHaveCount(0);
  expect(seen.local).toEqual([]);
});
