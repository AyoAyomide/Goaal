// Goals online, for a guest. As in landing.spec.ts, a made-up address is answered with this build. Here the page
// also names a server for goals online: a real one, with sign-in on, that the page asks from another origin.
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';

const SITE = 'https://goaal.test';
const MCP = 'https://mcp.goaal.test';
const LOCAL = 'http://127.0.0.1:4317';
const START = fileURLToPath(new URL('../../../server/src/node/start.ts', import.meta.url));

let home = '';
let cloud = '';
const server = async (...args: string[]): Promise<string> => (await promisify(execFile)(process.execPath, [START, ...args, '--data-dir', join(home, 'data')], {
  cwd: home,
  env: {
    PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, HOME: home, USERPROFILE: home,
    // Not the usual port: `site` blocks that one, as the port of Goaal on this computer.
    // The relay of these tests tells this server about changes.
    GOAAL_APP_PORT: process.env.GOAAL_TEST_SERVER_PORT ?? '4417',
    GOAAL_AUTH: 'openid', GOAAL_AUTH_ISSUER: 'https://sign-in.test', GOAAL_AUTH_AUDIENCE: 'test', GOAAL_AUTH_KEYS: '{"keys":[]}',
    GOAAL_RELAY_URL: process.env.GOAAL_TEST_RELAY_URL, GOAAL_SHARE_SYNC_SECONDS: '0.1',
    GOAAL_ALLOWED_ORIGINS: SITE, GOAAL_MCP_URL: MCP, GOAAL_GUEST_MAX_GOALS: '3', GOAAL_GUEST_MAX_FILES_MB: '8', GOAAL_GUESTS_PER_ADDRESS: '1000',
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
async function site(page: Page, baseURL: string, { online = true, system = '', address = SITE, website = 'https://www.goaal.app' } = {}): Promise<{ sent: string[]; local: string[] }> {
  const seen = { sent: [] as string[], local: [] as string[] };
  // The server of this test is on this computer, which Chrome asks about first.
  await page.context().grantPermissions(['local-network-access'], { origin: SITE }).catch(() => {});
  if (system) await page.addInitScript(agent => Object.defineProperty(navigator, 'userAgent', { get: () => agent }), system);
  page.on('request', request => { if (request.url().startsWith(cloud)) seen.sent.push(`${request.method()} ${new URL(request.url()).pathname} ${request.postData() ?? ''}`); });
  await page.route(`${LOCAL}/**`, route => { seen.local.push(route.request().url()); return route.abort(); });
  await page.route(`${SITE}/**`, async route => {
    const response = await fetch(route.request().url().replace(SITE, baseURL));
    let body = Buffer.from(await response.arrayBuffer());
    // As vite.config.ts does with GOAAL_CLOUD_URL and GOAAL_WEBSITE_URL.
    if (online && response.headers.get('content-type')?.includes('text/html')) {
      body = Buffer.from(body.toString().replace('<meta name="goaal-cloud" content="">', `<meta name="goaal-cloud" content="${cloud}">`).replace('connect-src', `connect-src ${cloud} ${cloud.replace('http', 'ws')}`)
        .replace('<meta name="goaal-website" content="">', `<meta name="goaal-website" content="${website}">`));
    }
    await route.fulfill({ status: response.status, headers: { 'content-type': response.headers.get('content-type') ?? '' }, body });
  });
  await page.goto(address);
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
  await expect(card).toContainText('deleted after 7 days without use');
  await expect(card).toContainText('Every goal starts with a task.');
  // The card's page hides the map behind it.
  expect(await page.locator('#start-page').evaluate(el => getComputedStyle(el).backgroundColor)).toMatch(/ \/ 0\.95\)$|, 0\.95\)$/);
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

// An agent of this guest, somewhere else.
async function agent(page: Page): Promise<(tool: string, args: Record<string, string>) => Promise<string>> {
  const ask = (path: string, token: string, body?: object) => fetch(`${cloud}/api/${path}`, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
  const { token } = await (await ask('agents', (await page.evaluate(() => localStorage.getItem('goaal.guest.token')))!)).json() as { token: string };
  return async (name, args) => {
    const answer = await fetch(`${cloud}/mcp`, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) });
    const text = await answer.text();
    expect(answer.status, text).toBe(200);
    expect(text).not.toContain('"isError":true');
    return text;
  };
}

test('a quiet page asks nothing, and shows the change of an agent at once', async ({ page, baseURL }) => {
  const seen = await site(page, baseURL!);
  const socket = page.waitForEvent('websocket');
  await start(page);
  await command(page, 'goaal goal create "Move house"');
  await expect.poll(() => online(page)).toContain('Move house');
  // The token is not in the address.
  expect((await socket).url()).toBe(`${cloud.replace('http', 'ws')}/api/news`);
  const use = await agent(page);
  await page.waitForTimeout(3000);
  const before = seen.sent.length;
  // Longer than each timer of a page without a socket.
  await page.waitForTimeout(22_000);
  expect(seen.sent.slice(before)).toEqual([]);

  await use('add_task', { title: 'Call the movers' });
  await expect(goal(page, 'Call the movers')).toBeVisible({ timeout: 1000 });
  // One question for the goals, and one more at most.
  expect(seen.sent.slice(before).filter(line => line.includes('/api/workspace'))).toHaveLength(1);
  expect(seen.sent.slice(before).length).toBeLessThanOrEqual(2);

  const taskId = (await page.locator('[data-node-card]', { hasText: 'Call the movers' }).getAttribute('data-node-card'))!;
  await use('claim_task', { taskId, providerHandle: 'claude-code', agentName: 'Max' });
  await expect(page.locator(`[data-node-work="${taskId}"]`)).toHaveText('Max is working', { timeout: 1000 });
});

test('a page connects again by itself, and works without a socket too', async ({ page, baseURL }) => {
  let isBlocked = false;
  let end = (): void => {};
  await page.routeWebSocket(/\/api\/news$/, socket => {
    if (isBlocked) { void socket.close(); return; }
    socket.connectToServer();
    end = () => { void socket.close(); };
  });
  await site(page, baseURL!);
  await start(page);
  await command(page, 'goaal goal create "Garden"');
  await expect.poll(() => online(page)).toContain('Garden');
  const use = await agent(page);
  const add = (title: string) => use('add_task', { title });

  // What happens while it is away is there after it is back.
  end();
  await add('Buy seeds');
  await expect(goal(page, 'Buy seeds')).toBeVisible({ timeout: 4000 });
  isBlocked = true;
  end();
  await add('Dig a pond');
  await expect(goal(page, 'Dig a pond')).toBeVisible({ timeout: 15_000 });
});

test('a page with a shared goal still asks who is online, and tries again after a problem', async ({ page, baseURL }) => {
  // The server asks for a check every second here, and not every 5 minutes.
  await page.routeWebSocket(/\/api\/news$/, socket => {
    const server = socket.connectToServer();
    server.onMessage(text => socket.send(String(text).replace(/"checkSeconds":\d+/, '"checkSeconds":1')));
  });
  await site(page, baseURL!);
  await start(page);
  await command(page, 'goaal goal create "Trip"');
  await expect.poll(() => online(page)).toContain('Trip');
  const { workspace: { tabs: [{ id: tabId }] } } = JSON.parse(await online(page));
  let answer = { online: 1 } as { online: number; error?: string };
  await page.route(`${cloud}/api/shares`, route => route.request().method() === 'GET' ? route.fulfill({
    headers: { 'Access-Control-Allow-Origin': SITE },
    json: { shares: [{ tabId, title: 'Trip', role: 'host', relay: '', chats: false, code: 'GOAAL-x', lastSyncAt: new Date().toISOString(), error: answer.error ?? null, live: true, members: { joined: 1, online: answer.online } }], notices: [] },
  }) : route.continue());
  await page.reload();
  const header = page.locator('#share-indicator');
  await expect(header).toContainText('1 online');
  answer = { online: 0, error: 'The relay did not answer.' };
  await expect(header).toContainText('0 online', { timeout: 15_000 });
  await expect(header).toHaveAttribute('title', /Sync problem/);
  answer = { online: 0 };
  await expect(header).toHaveAttribute('title', /Last synced/, { timeout: 15_000 });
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
  // A link that Goaal 2.0 opened covers the goals too, with the same way back.
  await page.evaluate(() => { location.hash = '#pair=ABCDEFGH&port=4400'; });
  await expect(page.getByRole('dialog', { name: 'Your goals are on your computer' })).toBeVisible();
  await page.getByRole('button', { name: 'Back to my online goals' }).click();
  await expect(page.locator('#start-page')).toHaveCount(0);
  await expect(goal(page, 'Online plan')).toBeVisible();
  await expect(goal(page, 'Private plan')).toHaveCount(0);
  expect(seen.local).toEqual([]);
});

test('a guest shares a goal, another joins with the link, and an agent works on it', async ({ page, baseURL, browser }) => {
  const seen = await site(page, baseURL!);
  await start(page);
  await command(page, 'goaal goal create "Trip to Rome"');
  await expect.poll(() => online(page)).toContain('Trip to Rome');
  await page.locator('#workspace-menu summary').click();
  await page.locator('#btn-share').click();
  const members = page.getByRole('dialog', { name: 'Members' });
  await members.getByRole('button', { name: 'Create invite link' }).click();
  const link = members.getByLabel('Invite link', { exact: true });
  await expect(link).toHaveValue(/^https:\/\/goaal\.test\/#join=GOAAL-/);

  // Someone else, in a browser of their own.
  const context = await browser.newContext({ serviceWorkers: 'block' });
  const other = await context.newPage();
  await site(other, baseURL!, { address: await link.inputValue() });
  await other.getByRole('dialog', { name: 'You were invited to a goal' }).getByRole('button', { name: 'Join the goal' }).click();
  const join = other.getByRole('dialog', { name: 'Join a shared goal' });
  await expect(join.getByLabel('Invite link or code')).toHaveValue(/^GOAAL-/);
  expect(new URL(other.url()).hash).toBe('');
  await join.getByLabel('Display name').fill('Ada');
  await join.getByRole('button', { name: 'Join', exact: true }).click();
  await other.getByRole('tab', { name: /Trip to Rome/ }).click();
  await command(other, 'goaal task add "Book a train"');
  await expect(members.locator('[data-member]')).toContainText('Ada', { timeout: 15000 });
  await expect(goal(page, 'Book a train')).toBeVisible({ timeout: 15000 });
  await context.close();

  // An agent, with a key that the guest makes and ends.
  await page.keyboard.press('Escape');
  await page.locator('#workspace-menu summary').click();
  await page.locator('#btn-settings').click();
  await page.getByRole('button', { name: 'MCP / CLI' }).click();
  await expect(page.locator('#agent-address')).toHaveText(`${MCP}/mcp`);
  await expect(page.locator('#agent-approvals')).toContainText('ChatGPT and Gemini ask you before each change');
  await page.getByRole('button', { name: 'Make a key' }).click();
  await expect(page.locator('#agent-login')).toHaveText(`goaal auth login --server ${cloud}`);
  await expect(page.locator('#agent-key')).toHaveText(/^goaal_/);
  if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT });
  const { url, headers } = JSON.parse((await page.locator('#agent-settings').textContent())!).mcpServers.goaal;
  const ask = () => fetch(url.replace(MCP, cloud), { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'list_goals', arguments: {} } }) });
  expect(await (await ask()).text()).toContain('Trip to Rome');
  await page.getByRole('button', { name: 'End access' }).click();
  await expect(page.locator('#agent-settings')).toHaveCount(0);
  expect((await ask()).status).toBe(401);
  // Goals, work and shares are only asked for about every 10 seconds, and nothing of this computer.
  expect(seen.sent.length).toBeLessThan(60);
  expect(seen.local).toEqual([]);
});

test('a guest at the limit reads why nothing more is saved', async ({ page, baseURL }) => {
  await site(page, baseURL!);
  await start(page);
  for (const title of ['One', 'Two', 'Three', 'Four']) await command(page, `goaal goal create "${title}"`);
  await expect(page.locator('#save-status')).toContainText(/goals/);
  await expect(page.locator('#save-status')).toContainText('Your changes are kept in this browser.');
});

test('a guest exports one goal, and another guest imports it with its image', async ({ page, baseURL, browser }) => {
  await site(page, baseURL!);
  await start(page);
  await command(page, 'goaal goal create "Private diary"');
  await command(page, 'goaal goal create "Trip"');
  const chooser = page.waitForEvent('filechooser');
  await page.locator('[data-node-card]', { has: goal(page, 'Trip') }).locator('[data-node-attach]').click();
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a9XcAAAAASUVORK5CYII=';
  await (await chooser).setFiles({ name: 'pixel.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64') });
  await expect.poll(() => online(page)).toContain('pixel.png');
  await page.keyboard.press('Escape');
  await page.getByLabel('More options', { exact: true }).click();
  const saving = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export goal' }).click();
  const chunks: Buffer[] = [];
  for await (const chunk of await (await saving).createReadStream()) chunks.push(chunk as Buffer);
  const file = Buffer.concat(chunks);
  expect(file.toString()).toContain(png);
  expect(file.toString()).not.toContain('Private diary');

  const context = await browser.newContext({ serviceWorkers: 'block' });
  const other = await context.newPage();
  await site(other, baseURL!);
  await start(other);
  await command(other, 'goaal goal create "Garden"');
  await other.locator('#input-import').setInputFiles({ name: 'Trip.json', mimeType: 'application/json', buffer: file });
  await expect(goal(other, 'Trip')).toBeVisible();
  await expect.poll(() => online(other)).toContain('pixel.png');
  const { workspace } = JSON.parse(await online(other));
  expect(workspace.tabs.map((tab: { tree: { title: string } }) => tab.tree.title)).toEqual(expect.arrayContaining(['Garden', 'Trip']));
  const { sha256 } = workspace.tabs.find((tab: { tree: { title: string } }) => tab.tree.title === 'Trip').tree.attachments[0];
  const image = await other.evaluate(async address => {
    const answer = await fetch(address, { headers: { Authorization: `Bearer ${localStorage.getItem('goaal.guest.token')}` } });
    return [...new Uint8Array(await answer.arrayBuffer())];
  }, `${cloud}/api/attachments/${sha256}`);
  expect(Buffer.from(image).toString('base64')).toBe(png);
  await context.close();
});

// A goal with images of 1 MB each.
const album = (count: number) => {
  const attachments = Array.from({ length: count }, (_, index) => {
    const bytes = Buffer.alloc(1_000_000, index);
    Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwC', 'base64').copy(bytes);
    return { id: `attachment_${index}`, name: `${index}.png`, kind: 'image', mime: 'image/png', language: null, encoding: 'base64', content: bytes.toString('base64'), size: bytes.length, createdAt: '2026-01-01T00:00:00.000Z' };
  });
  return { name: 'Album.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({ title: 'Album', attachments })) };
};

test('a guest without room for the images reads why the import failed, until they close it', async ({ page, baseURL }) => {
  await site(page, baseURL!);
  await start(page);
  await page.locator('#input-import').setInputFiles(album(9));
  const problem = page.getByRole('dialog', { name: 'Import failed' });
  await expect(problem).toContainText(/Your goals have not changed\. \d\.png could not be stored\. You can store 8 MB of files here/);
  await page.waitForTimeout(3000);
  await expect(problem).toBeVisible();
  await problem.getByRole('button', { name: 'OK' }).click();
  await expect(problem).toBeHidden();
  await expect(goal(page, 'Album')).toHaveCount(0);
});

test('a guest imports a goal with more images than fit in one save', async ({ page, baseURL }) => {
  await site(page, baseURL!);
  await start(page);
  await page.locator('#input-import').setInputFiles(album(7));
  await expect(goal(page, 'Album')).toBeVisible();
  await expect.poll(() => online(page)).toContain('6.png');
  await expect(page.locator('#save-status')).toHaveText('Saved');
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
  const card = page.getByRole('dialog', { name: 'Your goals were deleted' });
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
  const privacy = page.locator('#start-privacy');
  await expect(privacy).toHaveAttribute('href', 'https://www.goaal.app/privacy/');
  // The website has its own storage, so the link takes along what someone chose here.
  await page.evaluate(() => { localStorage.setItem('goal_organogram_theme', 'dark'); localStorage.setItem('goal_organogram_theme_at', '5'); });
  await page.reload();
  await expect(privacy).toHaveAttribute('href', 'https://www.goaal.app/privacy/#theme=dark.5');
  await start(page);
  await command(page, 'goaal goal create "Secret plan"');
  await expect.poll(() => online(page)).toContain('Secret plan');
  const token = await page.evaluate(() => localStorage.getItem('goaal.guest.token'));
  const second = await page.context().newPage();
  await site(second, baseURL!);
  await expect(goal(second, 'Secret plan')).toBeVisible();

  await page.locator('#btn-guest').click();
  await expect(page.locator('#guest-privacy')).toHaveAttribute('href', 'https://www.goaal.app/privacy/#theme=dark.5');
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

test("a site of someone else links to its own privacy page and terms, or to none", async ({ page, baseURL }) => {
  await site(page, baseURL!, { website: 'https://example.com/about' });
  await expect(page.locator('#start-privacy')).toHaveAttribute('href', 'https://example.com/about/privacy/');
  await expect(page.getByRole('link', { name: 'Terms' })).toHaveAttribute('href', 'https://example.com/about/terms/');
  await page.unrouteAll();

  await site(page, baseURL!, { website: '' });
  await expect(page.getByRole('button', { name: 'Start now' })).toBeVisible();
  await expect(page.locator('#start-privacy')).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Terms' })).toHaveCount(0);
  await start(page);
  await page.locator('#btn-guest').click();
  await expect(page.locator('#guest-modal')).toBeVisible();
  await expect(page.locator('#guest-privacy')).toHaveCount(0);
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

test('without a server for goals online, the site only says how to install Goaal', async ({ page, baseURL }) => {
  const seen = await site(page, baseURL!, { online: false });
  await expect(page.getByRole('dialog', { name: 'Goaal on your computer' })).toBeVisible();
  await expect(page.getByText('online instead')).toHaveCount(0);
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin: SITE });
  const copied = () => page.evaluate(() => navigator.clipboard.readText());
  await page.locator('#copy-command').click();
  await expect.poll(copied).toContain('/install.');
  await page.locator('#copy-prompt').click();
  await expect.poll(copied).toContain('/install.md');
  // A browser that doesn't let the page copy: the text shows, to copy by hand.
  await expect(page.locator('#copy-by-hand')).toHaveCount(0);
  await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true }));
  await page.locator('#copy-prompt').click();
  await expect(page.locator('#copy-by-hand')).toContainText('/install.md');
  expect(seen.local).toEqual([]);
});

test('someone connects an app without an account, and removes it', async ({ page, baseURL }) => {
  const app = 'https://chat.test';
  const { client_id } = await (await fetch(`${cloud}/oauth/register`, { method: 'POST', body: JSON.stringify({ client_name: 'Chat', redirect_uris: [`${app}/back`] }) })).json() as { client_id: string };
  const verifier = 'a-secret-that-only-the-app-knows-0123456789';
  const query = new URLSearchParams({ client_id, redirect_uri: `${app}/back`, response_type: 'code', state: 'x', code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256', resource: `${MCP}/mcp` });
  const address = (await fetch(`${cloud}/oauth/authorize?${query}`, { redirect: 'manual' })).headers.get('location')!;
  expect(address).toMatch(/^https:\/\/goaal\.test\/#connect=/);
  await page.route(`${app}/**`, route => route.fulfill({ contentType: 'text/html', body: 'Back in the app' }));

  const seen = await site(page, baseURL!, { address });
  const card = page.getByRole('dialog', { name: 'Connect “Chat” to your goals?' });
  await expect(card.locator('#connect-host')).toContainText('chat.test');
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}-connect.png` });
  await card.getByRole('button', { name: 'Continue without an account' }).click();
  await card.getByRole('button', { name: 'Allow', exact: true }).click();
  await expect(page.locator('body')).toHaveText('Back in the app');
  const back = new URL(page.url());
  expect([back.origin, back.searchParams.get('state'), back.searchParams.get('iss')]).toEqual([app, 'x', MCP]);

  const body = new URLSearchParams({ grant_type: 'authorization_code', client_id, redirect_uri: `${app}/back`, code_verifier: verifier, code: back.searchParams.get('code')! });
  const { access_token } = await (await fetch(`${cloud}/oauth/token`, { method: 'POST', body })).json() as { access_token: string };
  const ask = (name: string, args: object) => fetch(`${cloud}/mcp`, { method: 'POST', headers: { Authorization: `Bearer ${access_token}`, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) });
  expect((await ask('create_goal', { title: 'Made in the chat' })).status).toBe(200);

  // The person sees what the app did, and removes the app.
  await page.goto(SITE);
  await expect(goal(page, 'Made in the chat')).toBeVisible();
  await page.locator('#workspace-menu summary').click();
  await page.locator('#btn-settings').click();
  await page.getByRole('button', { name: 'MCP / CLI' }).click();
  await expect(page.locator('#connected-apps')).toContainText('chat.test');
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}-apps.png` });
  await page.getByRole('button', { name: 'Remove Chat' }).click();
  await page.getByRole('button', { name: 'Remove', exact: true }).last().click();
  await expect(page.locator('#connected-apps')).toHaveCount(0);
  expect((await ask('list_goals', {})).status).toBe(401);

  // Without a yes, the app gets nothing.
  await page.goto('about:blank');
  await page.goto(address);
  await page.getByRole('button', { name: 'Don’t allow' }).click();
  await expect(page).toHaveURL(`${app}/back?error=access_denied&state=x&iss=${encodeURIComponent(MCP)}`);
  expect(seen.local).toEqual([]);
});
