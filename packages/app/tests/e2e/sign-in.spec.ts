// Signing in on the hosted site. As in guests.spec.ts, a made-up address is answered with this build, and the goals are on
// a real server. The sign-in service is a small stand-in (sign-in-service.ts), whose tokens that server accepts.
// Google and the OpenID service are pages of this test: nothing here ever asks the real ones.
import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { expect, test } from '@playwright/test';
import type { BrowserContext, Locator, Page } from '@playwright/test';
import { SUPPORTED_LOCALES } from '../../src/i18n/index.ts';
import { AUDIENCE, ISSUER, SIGN_IN, startSignInService } from './sign-in-service.ts';
import type { SignInService } from './sign-in-service.ts';

const SITE = 'https://goaal.test';
const MCP = 'https://mcp.goaal.test';
const GOOGLE = 'https://accounts.google.com';
const PASSWORD = 'a good password';
const START = fileURLToPath(new URL('../../../server/src/node/start.ts', import.meta.url));

let home = '';
let cloud = '';
let service: SignInService;
const server = async (...args: string[]): Promise<string> => (await promisify(execFile)(process.execPath, [START, ...args, '--data-dir', join(home, 'data')], {
  cwd: home,
  env: {
    PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, HOME: home, USERPROFILE: home,
    GOAAL_APP_PORT: '4427',
    GOAAL_AUTH: 'openid', GOAAL_AUTH_ISSUER: ISSUER, GOAAL_AUTH_AUDIENCE: AUDIENCE, GOAAL_AUTH_KEYS: service.keys,
    GOAAL_RELAY_URL: process.env.GOAAL_TEST_RELAY_URL,
    GOAAL_ALLOWED_ORIGINS: SITE, GOAAL_MCP_URL: MCP, GOAAL_GUESTS_PER_ADDRESS: '1000', GOAAL_ADDRESS_REQUESTS: '100000',
  },
})).stdout;

test.beforeAll(async () => {
  service = await startSignInService();
  home = await mkdtemp(join(tmpdir(), 'goaal-sign-in-'));
  cloud = JSON.parse(await server('start', '--json', '--any-port')).url.replace(/\/$/, '');
});
test.afterAll(async () => {
  await server('stop');
  await service.stop();
  await rm(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});
test.beforeEach(() => { Object.assign(service, { email: true, google: true, taken: false, lifetime: 900, grace: 60_000, fresh: 600_000, down: false, asked: [], mails: [] }); });

test.use({ serviceWorkers: 'block' });

// asPerson: what was asked with a token of the sign-in service.
interface Seen { asPerson: string[]; logs: string[] }
// Every page of this browser gets the site, with sign-in. `google`: who signs in there.
async function browserFor(context: BrowserContext, baseURL: string, { signIn = true, google = '', state = '' } = {}): Promise<Seen> {
  const seen: Seen = { asPerson: [], logs: [] };
  await context.grantPermissions(['local-network-access'], { origin: SITE }).catch(() => {});
  context.on('request', request => {
    const url = new URL(request.url());
    if (url.origin === cloud && request.headers().authorization?.startsWith('Bearer eyJ')) seen.asPerson.push(`${request.method()} ${url.pathname}`);
    // Codes and tokens are only in the address of the link itself, and of the page that it opens.
    if (!request.isNavigationRequest() && !url.href.startsWith(GOOGLE)) expect(url.search).not.toMatch(/token|secret|code|password|nonce/i);
  });
  await context.route(`${SIGN_IN}/**`, async route => {
    const request = route.request();
    try {
      const answer = await fetch(request.url().replace(SIGN_IN, service.url), { method: request.method(), headers: await request.allHeaders(), ...(request.postData() ? { body: request.postData()! } : {}) });
      await route.fulfill({ status: answer.status, headers: Object.fromEntries(answer.headers), body: await answer.text() });
    } catch { await route.abort().catch(() => {}); }
  });
  context.on('console', message => seen.logs.push(message.text()));
  await context.route('http://127.0.0.1:4317/**', route => route.abort());
  await context.route(`${SITE}/**`, async route => {
    const response = await fetch(route.request().url().replace(SITE, baseURL));
    let body = Buffer.from(await response.arrayBuffer());
    // As vite.config.ts does with GOAAL_CLOUD_URL and GOAAL_SIGN_IN_URL.
    if (response.headers.get('content-type')?.includes('text/html')) {
      const html = body.toString();
      expect(html).toContain('<meta name="goaal-sign-in" content="">');
      body = Buffer.from(html.replace('<meta name="goaal-cloud" content="">', `<meta name="goaal-cloud" content="${cloud}">`)
        .replace('<meta name="goaal-sign-in" content="">', signIn ? `<meta name="goaal-sign-in" content="${SIGN_IN}">` : '$&')
        .replace('connect-src', `connect-src ${cloud}${signIn ? ` ${SIGN_IN}` : ''}`));
    }
    await route.fulfill({ status: response.status, headers: { 'content-type': response.headers.get('content-type') ?? '' }, body });
  });
  await context.route(`${GOOGLE}/**`, route => {
    const asked = new URL(route.request().url()).searchParams;
    expect([asked.get('response_type'), asked.get('redirect_uri'), asked.get('prompt')])
      .toEqual(['code', `${SITE}/auth/google`, 'select_account']);
    expect([asked.get('code_challenge_method'), asked.get('code_challenge')]).toEqual(['S256', expect.stringMatching(/^[\w-]{43}$/)]);
    const back = google ? new URLSearchParams({ state: state || asked.get('state')!, code: service.googleCode(google, asked.get('nonce')!, asked.get('code_challenge')!) }) : new URLSearchParams({ state: asked.get('state')!, error: 'access_denied' });
    return route.fulfill({ contentType: 'text/html', body: `<script>location.replace(${JSON.stringify(`${asked.get('redirect_uri')}?${back}`)})</script>` });
  });
  return seen;
}

const card = (page: Page, name: string | RegExp) => page.getByRole('dialog', { name, exact: true });
const goal = (page: Page, title: string) => page.locator('[data-node-title]', { hasText: title });
const command = (page: Page, text: string): Promise<unknown> => page.evaluate(line => window.GoalOrganogramAgent.execCLI(line), text);
const stored = (page: Page): Promise<Record<string, string>> => page.evaluate(() => ({ ...localStorage }));
const session = async (page: Page): Promise<{ access: string; workspace: string; ended?: boolean }> => JSON.parse((await stored(page))['goaal.session'] ?? 'null');
const isSaved = (page: Page): Promise<void> => expect(page.locator('#save-status')).toHaveText('Saved');

async function start(page: Page, title = ''): Promise<void> {
  await page.getByRole('button', { name: 'Start now' }).click();
  await isSaved(page);
  if (title) await addGoal(page, title);
}
async function addGoal(page: Page, title: string): Promise<void> {
  await command(page, `goaal goal create "${title}"`);
  await expect(goal(page, title)).toBeVisible();
  await expect(page.locator('#save-status')).toHaveText('Saved');
  await expect.poll(() => online(page)).toContain(title);
}
// What the server has in the workspace that is open.
const online = (page: Page): Promise<string> => page.evaluate(async address => {
  const session = JSON.parse(localStorage.getItem('goaal.session') ?? 'null');
  if (session) session.workspace = new URLSearchParams(location.search).get('w') ?? session.workspace;
  const headers: Record<string, string> = session ? { Authorization: `Bearer ${session.access}`, 'Goaal-Workspace': session.workspace } : { Authorization: `Bearer ${localStorage.getItem('goaal.guest.token')}` };
  return (await fetch(`${address}/api/workspace`, { headers })).text();
}, cloud);

async function fill(page: Page, email: string, password = PASSWORD): Promise<void> {
  const field = page.getByLabel('Email', { exact: true });
  if (await field.isEditable()) await field.fill(email);
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.locator('#sign-in-submit').click();
}
async function signIn(page: Page, email: string, password = PASSWORD): Promise<void> {
  await fill(page, email, password);
  await expect(page.locator('#btn-account')).toBeVisible();
  await isSaved(page);
}
const newEmail = (name: string): string => `${name}-${randomUUID().slice(0, 8)}@example.com`;
// Someone who has an account, with a goal in it.
async function accountWith(name: string, ...titles: string[]): Promise<string> {
  const email = newEmail(name);
  service.addAccount(email, PASSWORD);
  const token = await tokenOf(email);
  if (titles.length) await save(token, titles);
  return email;
}
async function tokenOf(email: string): Promise<string> {
  const answer = await fetch(`${service.url}/v1/signin`, { method: 'POST', body: JSON.stringify({ email, password: PASSWORD }) });
  return (await answer.json() as { data: { accessToken: string } }).data.accessToken;
}
async function save(token: string, titles: string[]): Promise<void> {
  const tabs = titles.map(title => { const id = `tab_${randomUUID().slice(0, 8)}`; return { id, tree: { id: `${id}_root`, title, completed: false, collapsed: false, children: [] } }; });
  const answer = await fetch(`${cloud}/api/workspace`, { method: 'PUT', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ revision: 0, workspace: { tabs } }) });
  expect(answer.status, await answer.text()).toBe(200);
}
const headersOf = async (email: string, workspace = ''): Promise<Record<string, string>> => ({ Authorization: `Bearer ${await tokenOf(email)}`, 'Content-Type': 'application/json', ...(workspace && { 'Goaal-Workspace': workspace }) });
interface Place { id: string; name: string; kind: string }
async function workspacesOf(email: string): Promise<Place[]> {
  const answer = await fetch(`${cloud}/api/workspaces`, { headers: await headersOf(email) });
  return (await answer.json() as { workspaces: Place[] }).workspaces.filter(({ kind }) => kind === 'workspace');
}
async function newWorkspace(email: string, name: string): Promise<string> {
  const answer = await fetch(`${cloud}/api/workspaces`, { method: 'POST', headers: await headersOf(email), body: JSON.stringify({ name }) });
  const text = await answer.text();
  expect(answer.ok, text).toBe(true);
  return (JSON.parse(text) as { workspace: Place }).workspace.id;
}
async function openAccount(page: Page): Promise<ReturnType<typeof card>> {
  await page.locator('#btn-account').click();
  return card(page, 'Your account');
}
// In Drafts.
const openComputers = async (page: Page): Promise<Locator> => {
  if (!await page.locator('#overview').count()) await page.locator('#btn-places').click();
  await page.locator('#btn-people').click();
  const people = card(page, 'People in “Drafts”');
  await people.getByRole('tab', { name: 'Computers and apps' }).click();
  return people;
};
const shot = async (page: Page, name: string): Promise<void> => { if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}-${name}.png` }); };

test('without the setting, nothing about sign-in shows and nothing is asked', async ({ page, context, baseURL }) => {
  await browserFor(context, baseURL!, { signIn: false });
  await page.goto(`${SITE}/auth/cli?code=ABCD-1234`);
  await expect(card(page, 'Plan your goals with Goaal')).toBeVisible();
  await expect(page.getByText('Sign in')).toHaveCount(0);
  await start(page, 'Run a marathon');
  await page.locator('#workspace-menu summary').click();
  await expect(page.locator('#btn-settings')).toBeVisible();
  await expect(page.locator('#btn-sign-in')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await page.locator('#btn-guest').click();
  await expect(card(page, 'You are here as a guest').or(page.locator('#guest-modal'))).toBeVisible();
  await expect(page.locator('#guest-keep')).toHaveCount(0);
  expect(service.asked).toEqual([]);
  expect(Object.keys(await stored(page)).filter(key => key.startsWith('goaal.session'))).toEqual([]);
});

test('a guest makes an account, confirms the email, and keeps the goals', async ({ page, context, baseURL }) => {
  const email = newEmail('ada');
  const seen = await browserFor(context, baseURL!);
  await page.goto(SITE);
  await expect(page.locator('#start-sign-in')).toBeVisible();
  // Starting without an account is still the main thing, and asks nothing of the sign-in service.
  await start(page, 'Run a marathon');
  expect(service.asked).toEqual([]);

  await page.locator('#btn-guest').click();
  await page.locator('#guest-sign-in').click();
  await expect(card(page, 'Sign in')).toContainText('The goals that you made in this browser go to your account.');
  await page.locator('#sign-in-create').click();
  await expect(card(page, 'Create an account')).toBeVisible();
  await expect(page.getByLabel('Password', { exact: true })).toHaveAttribute('autocomplete', 'new-password');
  await shot(page, 'sign-up');
  await fill(page, email);
  const check = card(page, 'Check your email');
  await expect(check).toContainText(`We sent a link to ${email}.`);
  await shot(page, 'check');
  await check.getByRole('button', { name: 'Send it again' }).click();
  await expect(check).toContainText('We sent it again.');
  expect(service.mails.filter(({ to }) => to === email)).toHaveLength(2);

  // Before the email is confirmed: uniform invalid-credentials response (anti-enumeration).
  await page.locator('#check-sign-in').click();
  await expect(page.getByLabel('Password', { exact: true })).toHaveAttribute('autocomplete', 'current-password');
  await fill(page, email, 'a wrong password');
  await expect(page.locator('#sign-in-problem')).toHaveText('The email or the password is wrong.');
  await fill(page, email);
  await expect(page.locator('#sign-in-problem')).toHaveText('The email or the password is wrong.');

  await page.goto(SITE + service.lastMail(email));
  await expect(page.locator('#sign-in-note')).toHaveText('Your email is confirmed.');
  expect(page.url()).toBe(`${SITE}/`);
  await expect(page.getByLabel('Email', { exact: true })).toHaveValue(email);
  await signIn(page, email);
  await expect(goal(page, 'Run a marathon')).toBeVisible();
  await expect(page.locator('#btn-account')).toHaveText(/ada-/);
  await expect(page.locator('#btn-guest')).toHaveCount(0);
  // Before anything else, as this person.
  expect(seen.asPerson[0]).toBe('POST /api/guest/keep');
  const storage = await stored(page);
  expect(storage['goaal.guest.token']).toBeUndefined();
  expect(Object.keys(storage).filter(key => key.startsWith('goaal.cloud.')).every(key => key.startsWith(`goaal.cloud.${service.idOf(email)}.`))).toBe(true);

  // The same link again is used.
  await page.goto(`${SITE}/auth/action?mode=verifyEmail&oobCode=used`);
  await expect(card(page, 'This link does not work anymore')).toBeVisible();
  expect(page.url()).toBe(`${SITE}/`);
  await page.locator('#link-go-on').click();
  await expect(goal(page, 'Run a marathon')).toBeVisible();

  const dialog = await openAccount(page);
  await expect(dialog.locator('#account-email')).toHaveText(email);
  await expect(dialog.locator('#account-workspaces')).toHaveCount(0);
  await expect(dialog.locator('#computer-command')).toHaveCount(0);
  await page.keyboard.press('Escape');
  const computers = await openComputers(page);
  await expect(computers.locator('#computer-command')).toHaveText(`goaal auth login --server ${cloud}`);
  await computers.getByRole('button', { name: 'Copy command' }).click();
  await expect(page.locator('#toast')).toHaveText('Copied');
  // People can be invited to Drafts too, and nobody leaves their own.
  await computers.getByRole('tab', { name: 'People' }).click();
  await expect(page.locator('#make-invite')).toBeVisible();
  await expect(page.locator('#people-leave')).toHaveCount(0);
  expect(seen.logs.join('\n')).not.toMatch(/eyJ|oobCode|a good password/);
});

test('changes that the server did not get yet go along to the account', async ({ page, context, baseURL }) => {
  const email = await accountWith('eve');
  await browserFor(context, baseURL!);
  await page.goto(SITE);
  await start(page, 'Saved goal');
  await context.route(`${cloud}/api/workspace`, route => route.request().method() === 'PUT' ? route.abort() : route.fallback());
  await command(page, 'goaal goal create "Not saved yet"');
  await expect(page.locator('#save-status')).not.toHaveText('Saved');
  await context.unroute(`${cloud}/api/workspace`);
  await page.locator('#workspace-menu summary').click();
  await page.locator('#btn-sign-in').click();
  await signIn(page, email);
  await expect(goal(page, 'Not saved yet')).toBeVisible();
  await expect.poll(() => online(page)).toMatch(/Saved goal.*Not saved yet|Not saved yet.*Saved goal/);
});

test('an account with goals gets those of the guest in its drafts', async ({ page, context, baseURL }) => {
  const email = await accountWith('grace', 'Goal of the account');
  await browserFor(context, baseURL!);
  await page.goto(SITE);
  await start(page, 'Goal of the guest');
  await page.locator('#btn-guest').click();
  await page.locator('#guest-sign-in').click();
  await fill(page, email);

  // They hear once where the guest's goals are.
  await expect(page.locator('#app-notice')).toContainText('The goals that you made as a guest are now in your Drafts.');
  await shot(page, 'account');
  await isSaved(page);
  await expect.poll(() => online(page)).toMatch(/Goal of the account.*Goal of the guest|Goal of the guest.*Goal of the account/);
  expect(await workspacesOf(email)).toEqual([]);
  await addGoal(page, 'Added later');
  await page.reload();
  await expect(goal(page, 'Added later')).toBeVisible();
  await expect(page.locator('#app-notice')).toHaveCount(0);
});

// The account already has a goal with the same ID, so the drafts can not take the goals of the guest.
async function sameGoalIn(page: Page, email: string): Promise<void> {
  const { workspace } = JSON.parse(await online(page)) as { workspace: { tabs: { tree: { title: string } }[] } };
  const tabs = workspace.tabs.map(tab => ({ ...tab, tree: { ...tab.tree, title: 'First' } }));
  const answer = await fetch(`${cloud}/api/workspace`, { method: 'PUT', headers: await headersOf(email), body: JSON.stringify({ revision: 0, workspace: { tabs } }) });
  expect(answer.status, await answer.text()).toBe(200);
}

test('goals of the guest that the drafts can not take become a workspace', async ({ page, context, baseURL }) => {
  const email = await accountWith('same');
  await browserFor(context, baseURL!);
  await page.goto(SITE);
  await start(page, 'Goal of the guest');
  await sameGoalIn(page, email);
  await page.locator('#btn-guest').click();
  await page.locator('#guest-sign-in').click();
  await fill(page, email);
  await expect(page.locator('#app-notice')).toContainText('They are in a workspace of their own.');
  await isSaved(page);
  expect(await online(page)).not.toContain('Goal of the guest');
  await page.locator('#btn-places').click();
  await page.locator('#places a', { hasText: 'Guest goals' }).click();
  await expect(goal(page, 'Goal of the guest')).toBeVisible();
  expect(await online(page)).toContain('Goal of the guest');
});

test('when the goals of the guest can not be kept, nothing is lost', async ({ page, context, baseURL }) => {
  const email = await accountWith('full');
  for (const name of ['Two', 'Three', 'Four', 'Five', 'Six']) await newWorkspace(email, name);
  await browserFor(context, baseURL!);
  await page.goto(SITE);
  await start(page, 'Goal of the guest');
  await sameGoalIn(page, email);
  const before = (await stored(page))['goaal.guest.token'];
  const openSignIn = async (): Promise<void> => { await page.locator('#btn-guest').click(); await page.locator('#guest-sign-in').click(); };
  await openSignIn();

  // No network.
  await context.route(`${cloud}/api/guest/keep`, route => route.abort());
  await fill(page, email);
  const problem = card(page, 'Your goals are not in your account yet');
  await expect(problem).toContainText('Could not reach Goaal.');
  await expect(problem).toContainText('Nothing is lost.');
  await context.unroute(`${cloud}/api/guest/keep`);
  // No room.
  await page.locator('#keep-again').click();
  await expect(page.locator('#not-kept-reason')).toHaveText('Your account has no room for all of these goals. Some of them may be there already.');
  await shot(page, 'not-kept');
  expect((await stored(page))['goaal.guest.token']).toBe(before);
  await page.locator('#keep-stay').click();
  await expect(goal(page, 'Goal of the guest')).toBeVisible();
  await expect(page.locator('#btn-guest')).toBeVisible();
  expect(await session(page)).toBeNull();

  // The account opens without them, and they wait here.
  await openSignIn();
  await fill(page, email);
  await page.locator('#keep-without').click();
  await expect(goal(page, 'First').first()).toBeVisible();
  await isSaved(page);
  expect((await stored(page))['goaal.guest.token']).toBe(before);
  const dialog = await openAccount(page);
  await expect(dialog.locator('#account-guest-later')).toBeVisible();
  // The guest comes back after a sign-out.
  await dialog.locator('#sign-out').click();
  await expect(goal(page, 'Goal of the guest')).toBeVisible();
  expect(JSON.stringify(await stored(page))).not.toContain('First');
});

test('a guest whose goals are gone from the server can keep the copy, and still sign in', async ({ page, context, baseURL }) => {
  const email = await accountWith('old', 'Goal of the account');
  await browserFor(context, baseURL!);
  await page.goto(SITE);
  await start(page, 'Forgotten goal');
  const control = new DatabaseSync(join(home, 'data', 'control.db'));
  control.exec('PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000');
  control.exec('UPDATE users SET expires_at = 1 WHERE expires_at IS NOT NULL');
  control.close();
  await page.reload();
  await expect(card(page, 'Your goals were deleted')).toBeVisible();
  await page.locator('#start-sign-in').click();
  await fill(page, email);
  await expect(page.locator('#not-kept-reason')).toContainText('This browser still has a copy.');
  const saving = page.waitForEvent('download');
  await page.locator('#keep-copy').click();
  const chunks: Buffer[] = [];
  for await (const chunk of await (await saving).createReadStream()) chunks.push(chunk as Buffer);
  expect(Buffer.concat(chunks).toString()).toContain('Forgotten goal');
  await page.locator('#keep-without').click();
  await expect(goal(page, 'Goal of the account')).toBeVisible();
  expect(JSON.stringify(await stored(page))).not.toMatch(/Forgotten goal|goaal\.guest/);
});

test('a reload and two tabs stay signed in when the access token is over', async ({ page, context, baseURL }) => {
  const email = await accountWith('tabs', 'Learn to swim');
  // An old refresh token ends the session at once here, so two tabs may never use the same one.
  Object.assign(service, { lifetime: 1, grace: 0 });
  await browserFor(context, baseURL!);
  await page.goto(SITE);
  await page.locator('#start-sign-in').click();
  await signIn(page, email);
  const second = await context.newPage();
  await second.goto(SITE);
  await expect(goal(second, 'Learn to swim')).toBeVisible();
  // Each request needs a new token now.
  await page.waitForTimeout(1500);
  await Promise.all([page.reload(), second.reload()]);
  for (const tab of [page, second]) { await expect(goal(tab, 'Learn to swim')).toBeVisible(); await isSaved(tab); }
  await Promise.all([page, second].map((tab, index) => command(tab, `goaal task add "From tab ${index}"`)));
  service.lifetime = 900;
  for (const index of [0, 1]) await expect(goal(page, `From tab ${index}`)).toBeVisible({ timeout: 30_000 });
  // This one, and the one that made the account.
  expect([(await session(page)).ended, service.openSessions(email)]).toEqual([undefined, 2]);

  // A token that the server does not take: one new one, and it goes on.
  await page.evaluate(() => { const session = JSON.parse(localStorage.getItem('goaal.session')!); localStorage.setItem('goaal.session', JSON.stringify({ ...session, access: `${session.access}x`, until: Date.now() + 900_000 })); });
  await page.reload();
  await expect(goal(page, 'Learn to swim')).toBeVisible();
  await addGoal(page, 'After a new token');

  // No answer says nothing about the session.
  service.down = true;
  await page.evaluate(() => { const session = JSON.parse(localStorage.getItem('goaal.session')!); localStorage.setItem('goaal.session', JSON.stringify({ ...session, until: 0 })); });
  await page.reload();
  await expect(page.getByRole('tab', { name: 'Learn to swim' })).toBeVisible();
  await expect(page.locator('#start-page')).toHaveCount(0);
  await expect(page.locator('#btn-account')).toBeVisible();
  expect((await session(page)).ended).toBeUndefined();
  service.down = false;
  await page.reload();
  await isSaved(page);
});

test('no script in the page can read the refresh token, and signing out takes its cookie away', async ({ page, context, baseURL }) => {
  const email = await accountWith('ivy', 'Plant a tree');
  const cookies = async () => (await context.cookies(SIGN_IN)).map(({ name, httpOnly, secure, sameSite }) => ({ name, httpOnly, secure, sameSite }));
  await browserFor(context, baseURL!);
  const answers: string[] = [];
  page.on('response', async response => { if (response.url().startsWith(SIGN_IN)) answers.push(await response.text().catch(() => '')); });
  await page.goto(SITE);
  await page.locator('#start-sign-in').click();
  await signIn(page, email);
  const { id } = JSON.parse((await stored(page))['goaal.session']!) as { id: string };
  expect(await cookies()).toEqual([{ name: `__Host-goaal-refresh-${id}`, httpOnly: true, secure: true, sameSite: 'Strict' }]);
  const secrets = (await context.cookies(SIGN_IN)).map(({ value }) => value);
  const seen = await page.evaluate(() => JSON.stringify([{ ...localStorage }, { ...sessionStorage }, document.cookie]));
  for (const secret of secrets) expect(seen + answers.join('')).not.toContain(secret);

  // Nobody hears that they sign out here. The next page says it again.
  service.down = true;
  await (await openAccount(page)).locator('#sign-out').click();
  await expect.poll(async () => { const all = await stored(page); return [all['goaal.session'], all['goaal.sign-out']]; }).toEqual([undefined, expect.stringContaining(id)]);
  expect(await cookies()).toHaveLength(1);
  service.down = false;
  const open = service.openSessions(email);
  await page.reload();
  await expect.poll(cookies).toEqual([]);
  expect(service.openSessions(email)).toBe(open - 1);
  await expect.poll(async () => (await stored(page))['goaal.sign-out']).toBeUndefined();
});

test('when a session has ended, only the same person gets back what this browser kept', async ({ page, context, baseURL }) => {
  const [email, other] = [await accountWith('kim', 'Write a book'), await accountWith('lee', 'Goal of someone else')];
  await browserFor(context, baseURL!);
  await page.goto(SITE);
  await page.locator('#start-sign-in').click();
  await signIn(page, email);
  await context.route(`${cloud}/api/workspace`, route => route.request().method() === 'PUT' ? route.abort() : route.fallback());
  await command(page, 'goaal goal create "Only in this browser"');
  await expect(page.locator('#save-status')).not.toHaveText('Saved');
  service.endSessions(email);
  await page.evaluate(() => { const session = JSON.parse(localStorage.getItem('goaal.session')!); localStorage.setItem('goaal.session', JSON.stringify({ ...session, until: 0 })); });
  await page.reload();
  const again = card(page, 'Sign in again');
  await expect(again).toContainText('your last changes are still in this browser');
  await context.unroute(`${cloud}/api/workspace`);
  await expect(again.getByLabel('Email', { exact: true })).toHaveValue(email);
  await expect(again.getByLabel('Email', { exact: true })).toHaveAttribute('readonly', '');
  await shot(page, 'again');

  // Someone else, through Google.
  await context.unroute(`${GOOGLE}/**`);
  await browserFor(context, baseURL!, { google: other });
  await page.locator('#sign-in-google').click();
  await expect(page.locator('#sign-in-problem')).toContainText(`The goals in this browser belong to ${email}.`);
  await expect(again).toBeVisible();
  await expect.poll(() => service.openSessions(other)).toBe(1);
  expect(JSON.stringify(await stored(page))).toContain('Only in this browser');

  await signIn(page, email);
  await expect(goal(page, 'Only in this browser')).toBeVisible();
  await expect.poll(() => online(page)).toContain('Only in this browser');
  expect(await online(page)).toContain('Write a book');
});

test('signing out leaves nothing in this browser, and says so before changes are lost', async ({ page, context, baseURL }) => {
  const email = await accountWith('max', 'Secret plan');
  await browserFor(context, baseURL!);
  await page.goto(SITE);
  const before = Object.keys(await stored(page));
  await page.locator('#start-sign-in').click();
  await signIn(page, email);
  const second = await context.newPage();
  await second.goto(SITE);
  await expect(goal(second, 'Secret plan')).toBeVisible();

  await context.route(`${cloud}/api/workspace`, route => route.request().method() === 'PUT' ? route.abort() : route.fallback());
  await command(page, 'goaal goal create "Late change"');
  let dialog = await openAccount(page);
  await dialog.locator('#sign-out').click();
  await expect(dialog.locator('#sign-out-unsaved')).toContainText('If you sign out now, you lose them.', { timeout: 30_000 });
  await shot(page, 'unsaved');
  expect((await session(page)).workspace).not.toBe('');
  await context.unroute(`${cloud}/api/workspace`);
  await dialog.locator('#sign-out').click();

  for (const tab of [page, second]) await expect(card(tab, 'Plan your goals with Goaal')).toBeVisible();
  const storage = await stored(page);
  expect(JSON.stringify(storage)).not.toMatch(/Secret plan|Late change|goaal\.cloud|goaal\.session|eyJ/);
  expect(Object.keys(storage).filter(key => !before.includes(key) && key.startsWith('goaal.'))).toEqual([]);
  expect(await page.evaluate(() => sessionStorage.length)).toBe(0);
  await expect.poll(() => service.openSessions(email)).toBe(1);
  // It was saved first.
  await page.locator('#start-sign-in').click();
  await signIn(page, email);
  await expect(page.getByRole('tab', { name: 'Late change' })).toBeVisible();
  dialog = await openAccount(page);
  await dialog.locator('#sign-out').click();

  // Someone else can sign in now, and sees nothing of the first one.
  const other = await accountWith('zoe', 'Another life');
  await page.locator('#start-sign-in').click();
  await signIn(page, other);
  await expect(goal(page, 'Another life')).toBeVisible();
  expect(JSON.stringify(await stored(page))).not.toContain('Secret plan');
});

test('someone who forgot the password sets a new one', async ({ page, context, baseURL }) => {
  const email = await accountWith('ida', 'Plant a tree');
  await browserFor(context, baseURL!);
  await page.goto(SITE);
  await page.locator('#start-sign-in').click();
  await page.locator('#sign-in-forgot').click();
  // The same answer for an address without an account.
  for (const address of [newEmail('nobody'), email]) {
    await page.getByLabel('Email', { exact: true }).fill(address);
    await page.getByRole('button', { name: 'Send the link' }).click();
    await expect(card(page, 'Check your email')).toContainText(`If there is an account for ${address}`);
    await page.locator('#check-sign-in').click();
    await page.locator('#sign-in-forgot').click();
  }
  await page.goto(SITE + service.lastMail(email));
  await expect(card(page, 'Set a new password')).toBeVisible();
  expect(page.url()).toBe(`${SITE}/`);
  await page.getByLabel('New password', { exact: true }).fill('another good password');
  await page.getByRole('button', { name: 'Save the password' }).click();
  await expect(page.locator('#sign-in-note')).toHaveText('Your new password is saved.');
  await fill(page, email);
  await expect(page.locator('#sign-in-problem')).toHaveText('The email or the password is wrong.');
  await signIn(page, email, 'another good password');
  await expect(goal(page, 'Plant a tree')).toBeVisible();
});

test('someone approves a computer, after a sign-in, and removes it', async ({ page, context, baseURL }) => {
  const email = await accountWith('noa', 'Learn Spanish');
  await browserFor(context, baseURL!);
  const code = await service.startCommand('goaal on noa-laptop <b>x</b>');
  await page.goto(`${SITE}/auth/cli?code=${code}`);
  expect(page.url()).toBe(`${SITE}/`);
  await expect(card(page, 'Sign in')).toContainText('Sign in to connect your computer.');
  await fill(page, email);
  const ask = card(page, 'Connect a computer?');
  await expect(ask.locator('#computer-asks')).toContainText('goaal on noa-laptop <b>x</b>');
  await expect(ask.locator('#computer-asks')).toContainText('Lagos, NG');
  await expect(ask.locator('#computer-code')).toHaveText(/^[A-Z0-9]{4}-[A-Z0-9]{4}$/);
  await expect(ask).toContainText(email);
  await expect(ask).toContainText('Only approve a command that you just started yourself.');
  await shot(page, 'computer');
  await ask.getByRole('button', { name: 'Approve', exact: true }).click();
  await expect(card(page, 'The computer is connected')).toBeVisible();
  await page.locator('#computer-close').click();
  await expect(goal(page, 'Learn Spanish')).toBeVisible();

  // A code works once.
  await page.goto(`${SITE}/auth/cli?code=${code}`);
  await expect(card(page, 'This request does not work anymore')).toBeVisible();
  // Without a yes, nothing is connected.
  await page.goto(`${SITE}/auth/cli?code=${await service.startCommand('Another')}`);
  await page.getByRole('button', { name: 'Don’t approve' }).click();
  await expect(card(page, 'Nothing was connected')).toBeVisible();
  await page.locator('#computer-close').click();

  const dialog = await openComputers(page);
  await expect(dialog.locator('#computers li')).toHaveCount(1);
  // In a workspace it is with the people.
  await page.goto(`${SITE}/?w=${await newWorkspace(email, 'Team')}`);
  await expect(page.locator('#overview-title')).toHaveText('Team');
  await page.locator('#btn-people').click();
  const people = card(page, 'People in “Team”');
  await expect(people.locator('[data-person]')).toHaveCount(1);
  // The computers have their own tab.
  await expect(people.locator('#computers')).toBeHidden();
  await people.getByRole('tab', { name: 'Computers and apps' }).click();
  await expect(people.locator('#people')).toBeHidden();
  await expect(people.getByRole('tabpanel', { name: 'Computers and apps' }).locator('li')).toHaveCount(1);
  await people.getByRole('button', { name: /^Access of goaal on noa-laptop/ }).click();
  await page.getByRole('menuitem', { name: 'Remove' }).click();
  await page.locator('#modal-confirm').click();
  await expect(people.locator('#computers')).toHaveCount(0);
  await expect(people.locator('#computer-command')).toBeVisible();
});

test('someone who signed in long ago shows who they are before a computer is approved', async ({ page, context, baseURL }) => {
  const [email, other] = [await accountWith('ben', 'Fix the roof'), await accountWith('joy')];
  await browserFor(context, baseURL!, { google: email });
  await page.goto(SITE);
  await page.locator('#start-sign-in').click();
  await signIn(page, email);
  await addGoal(page, 'Second goal');

  // With the password.
  const approve = async (): Promise<void> => {
    service.fresh = 0;
    await page.goto(`${SITE}/auth/cli?code=${await service.startCommand('A laptop')}`);
    await page.getByRole('button', { name: 'Approve', exact: true }).click();
    await expect(card(page, 'Is it still you?')).toContainText(email);
    service.fresh = 600_000;
  };
  await approve();
  await shot(page, 'prove');
  await fill(page, email, 'a wrong password');
  await expect(page.locator('#sign-in-problem')).toHaveText('The email or the password is wrong.');
  await fill(page, email);
  await expect(card(page, 'The computer is connected')).toBeVisible();

  // With Google, on a page that opens again.
  await approve();
  await page.locator('#sign-in-google').click();
  await expect(card(page, 'The computer is connected')).toBeVisible();
  await page.locator('#computer-close').click();
  await expect(goal(page, 'Second goal')).toBeVisible();

  // Someone else can't approve it.
  await browserFor(context, baseURL!, { google: other });
  await approve();
  await page.locator('#sign-in-google').click();
  await expect(page.locator('#sign-in-problem')).toContainText('That is another account.');
  await expect(card(page, 'Is it still you?')).toBeVisible();
  await page.reload();
  await expect(page.locator('#btn-account')).toHaveAccessibleName(`Your account: ${email}`);
});

test('someone gives an app access to their account, also through Google', async ({ page, context, baseURL }) => {
  const email = newEmail('uma');
  const app = 'https://chat.test';
  const { client_id } = await (await fetch(`${cloud}/oauth/register`, { method: 'POST', body: JSON.stringify({ client_name: 'Chat', redirect_uris: [`${app}/back`] }) })).json() as { client_id: string };
  const verifier = 'a-secret-that-only-the-app-knows-0123456789';
  const query = new URLSearchParams({ client_id, redirect_uri: `${app}/back`, response_type: 'code', state: 'x', code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256', resource: `${MCP}/mcp` });
  const address = (await fetch(`${cloud}/oauth/authorize?${query}`, { redirect: 'manual' })).headers.get('location')!;
  await context.route(`${app}/**`, route => route.fulfill({ contentType: 'text/html', body: 'Back in the app' }));
  await browserFor(context, baseURL!, { google: email });
  await page.goto(address);
  const ask = card(page, 'Connect “Chat” to your goals?');
  await expect(ask.getByRole('button', { name: 'Continue without an account' })).toBeVisible();
  await shot(page, 'connect');
  await ask.getByRole('button', { name: 'Sign in', exact: true }).click();
  await page.locator('#sign-in-back').click();
  await expect(ask).toBeVisible();
  await page.locator('#connect-sign-in').click();
  await page.locator('#sign-in-google').click();
  await expect(ask.locator('#connect-account')).toContainText(`Signed in as ${email}.`);
  await expect(ask.getByRole('button', { name: 'Continue without an account' })).toHaveCount(0);
  await ask.getByRole('button', { name: 'Allow', exact: true }).click();
  await expect(page.locator('body')).toHaveText('Back in the app');
  const body = new URLSearchParams({ grant_type: 'authorization_code', client_id, redirect_uri: `${app}/back`, code_verifier: verifier, code: new URL(page.url()).searchParams.get('code')! });
  const { access_token } = await (await fetch(`${cloud}/oauth/token`, { method: 'POST', body })).json() as { access_token: string };
  expect(access_token).toBeTruthy();
  await page.goto(SITE);
  await page.locator('#workspace-menu summary').click();
  await page.locator('#btn-settings').click();
  await page.getByRole('button', { name: 'MCP / CLI' }).click();
  await expect(page.locator('#connected-apps')).toContainText('chat.test');
  // They need no key for the command.
  await expect(page.locator('#agent-login')).toHaveText(`goaal auth login --server ${cloud}`);
});

test('a guest on a site with sign-in is told how to use a key', async ({ page, context, baseURL }) => {
  await browserFor(context, baseURL!);
  await page.goto(SITE);
  await start(page);
  await page.locator('#workspace-menu summary').click();
  await page.locator('#btn-settings').click();
  await page.getByRole('button', { name: 'MCP / CLI' }).click();
  await page.getByRole('button', { name: 'Make a key' }).click();
  await expect(page.locator('#agent-login')).toHaveText(`goaal auth login --key --server ${cloud}`);
});

test('an answer of Google that this tab did not ask for is refused', async ({ page, context, baseURL }) => {
  const victim = newEmail('attacker');
  await browserFor(context, baseURL!, { google: victim, state: 'made-up' });
  await page.goto(SITE);
  await page.locator('#start-sign-in').click();
  await page.locator('#sign-in-google').click();
  await expect(page.locator('#sign-in-problem')).toContainText('did not start in this tab');
  expect(page.url()).toBe(`${SITE}/`);
  await page.goto(`${SITE}/auth/google?state=undefined&code=${service.googleCode(victim, 'x', 'x')}`);
  await expect(page.locator('#sign-in-problem')).toContainText('did not start in this tab');
  expect(page.url()).toBe(`${SITE}/`);
  expect(service.asked.filter(line => line.includes('google'))).toEqual([]);
  expect(await session(page)).toBeNull();

  // Someone who stops at Google.
  await browserFor(context, baseURL!);
  await page.locator('#sign-in-google').click();
  await expect(page.locator('#sign-in-problem')).toHaveText('The sign-in was stopped. Try again.');
});

test('with Google-only configured, only the Google button shows', async ({ page, context, baseURL }) => {
  service.email = false;
  service.google = true;
  const email = newEmail('oli');
  await browserFor(context, baseURL!, { google: email });
  await page.goto(SITE);
  await start(page, 'Goal of the guest');
  await page.locator('#btn-guest').click();
  await page.locator('#guest-sign-in').click();
  await expect(page.locator('#sign-in-google')).toBeVisible();
  await expect(page.locator('#sign-in-form, #sign-in-create')).toHaveCount(0);
  await page.locator('#sign-in-google').click();
  await expect(page.locator('#btn-account')).toHaveAccessibleName(`Your account: ${email}`);
  await expect(goal(page, 'Goal of the guest')).toBeVisible();
  expect(page.url()).toBe(`${SITE}/`);
  // Deleting the account asks Google again who it is.
  await (await openAccount(page)).locator('#account-delete').click();
  const warning = card(page, 'Delete your account?');
  await expect(warning.locator('#sign-in-google')).toBeVisible();
  await expect(warning.locator('#delete-now')).toHaveCount(0);
  await page.locator('#sign-in-google').click();
  await warning.locator('#delete-now').click();
  await expect(card(page, 'Your account is deleted')).toBeVisible();
  expect(service.idOf(email)).toBe('');
});

test('people sign up, resend, handle Google conflict, sign in, and delete their account', async ({ page, context, baseURL }) => {
  const email = newEmail('gwen');
  await browserFor(context, baseURL!, { google: email });
  await page.goto(SITE);
  await start(page, 'Goal of the guest');
  await page.locator('#btn-guest').click();
  await page.locator('#guest-sign-in').click();
  await expect(page.locator('#sign-in-google')).toBeVisible();
  await page.locator('#sign-in-create').click();
  await fill(page, email);
  const check = card(page, 'Check your email');
  await check.getByRole('button', { name: 'Send it again' }).click();
  await expect(check).toContainText('We sent it again.');
  expect(service.mails.filter(({ to }) => to === email)).toHaveLength(2);
  await page.locator('#check-sign-in').click();
  await fill(page, email);
  await expect(page.locator('#sign-in-problem')).toHaveText('The email or the password is wrong.');
  await page.goto(SITE + service.lastMail(email));
  await expect(page.locator('#sign-in-note')).toHaveText('Your email is confirmed.');

  // Google does not know whose address this is, so the page says what does work.
  service.taken = true;
  await page.locator('#sign-in-google').click();
  await expect(page.locator('#sign-in-problem')).toHaveText('There is already an account with this email. Sign in with the password.');
  await signIn(page, email);
  await expect(goal(page, 'Goal of the guest')).toBeVisible();

  await (await openAccount(page)).locator('#account-delete').click();
  await fill(page, email);
  await card(page, 'Delete your account?').locator('#delete-now').click();
  await expect(card(page, 'Your account is deleted')).toBeVisible();
  expect(service.idOf(email)).toBe('');
});

test('someone deletes the account, after they show who they are', async ({ page, context, baseURL }) => {
  const email = await accountWith('del', 'Old plans');
  await browserFor(context, baseURL!);
  await page.goto(SITE);
  await page.locator('#start-sign-in').click();
  await signIn(page, email);
  await (await openAccount(page)).locator('#account-delete').click();
  const warning = card(page, 'Delete your account?');
  await expect(warning.locator('#delete-warning')).toContainText('You can’t undo this.');
  await expect(warning.locator('#delete-now')).toHaveCount(0);
  await shot(page, 'delete');
  await page.locator('#sign-in-back').click();
  await expect(goal(page, 'Old plans')).toBeVisible();
  await (await openAccount(page)).locator('#account-delete').click();
  await fill(page, email);
  await warning.locator('#delete-now').click();
  await expect(card(page, 'Your account is deleted')).toBeVisible();
  expect(service.idOf(email)).toBe('');
  expect(JSON.stringify(await stored(page))).not.toMatch(/Old plans|goaal\.cloud|goaal\.session/);
  await page.locator('#deleted-close').click();
  await expect(card(page, 'Plan your goals with Goaal')).toBeVisible();
});

test.describe('on a small phone, in the dark', () => {
  test.use({ viewport: { width: 320, height: 568 }, colorScheme: 'dark' });
  test('everything works with the keyboard and fits', async ({ page, context, baseURL }) => {
    const email = await accountWith('pia', 'A goal on the phone');
    await browserFor(context, baseURL!);
    await page.goto(SITE);
    const fits = async (name: string): Promise<void> => {
      expect(await page.evaluate(() => [document.documentElement, document.querySelector('#start-page')!].every(one => one.scrollWidth <= one.clientWidth))).toBe(true);
      await shot(page, `phone-${name}`);
    };
    await fits('start');
    await page.locator('#start-sign-in').focus();
    await page.keyboard.press('Enter');
    await expect(page.getByLabel('Email', { exact: true })).toBeFocused();
    await fits('sign-in');
    // Escape goes back, and the sign-in opens again.
    await page.keyboard.press('Escape');
    await expect(card(page, 'Plan your goals with Goaal')).toBeVisible();
    await page.locator('#start-sign-in').press('Enter');
    await page.keyboard.type(email);
    await page.keyboard.press('Tab');
    await page.keyboard.type(PASSWORD);
    await page.keyboard.press('Enter');
    await expect(page.locator('#btn-account')).toHaveAccessibleName(`Your account: ${email}`);
    expect(await page.evaluate(() => { const [one, two] = ['#btn-account', '#btn-search'].map(id => document.querySelector(id)!.getBoundingClientRect()); return one!.right <= two!.left; })).toBe(true);
    await page.goto(`${SITE}/auth/cli?code=${await service.startCommand('goaal on a-computer-with-a-very-long-name-that-goes-on-and-on.local')}`);
    await expect(page.locator('#computer-approve')).toBeVisible();
    await fits('computer');
    await expect(page.locator('#start-page-title')).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(page.locator('#computer-approve')).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(card(page, 'The computer is connected')).toBeVisible();
    await page.locator('#computer-close').press('Enter');
    const fitsIn = (dialog: Locator): Promise<boolean> => dialog.evaluate(one => [one, one.querySelector('.window-body')!].every(part => part.scrollWidth <= part.clientWidth));
    await page.locator('#btn-account').press('Enter');
    const dialog = card(page, 'Your account');
    await expect(dialog).toBeVisible();
    await page.waitForTimeout(400);
    await shot(page, 'phone-account');
    expect(await fitsIn(dialog)).toBe(true);
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await page.locator('#btn-places').press('Enter');
    await page.locator('#btn-people').press('Enter');
    const computers = card(page, 'People in “Drafts”');
    await computers.getByRole('tab', { name: 'People' }).press('ArrowRight');
    await expect(computers.locator('#computers li')).toHaveCount(1);
    expect(await fitsIn(computers)).toBe(true);
    await page.keyboard.press('Escape');
    await expect(computers).toHaveCount(0);
    await expect(page.locator('#overview')).toBeVisible();
  });
});

test.describe('in every language', () => {
  test.use({ viewport: { width: 320, height: 568 } });
  test('the cards fit a small phone', async ({ page, context, baseURL }) => {
    test.setTimeout(90_000);
    const email = await accountWith('lang');
    const team = await newWorkspace(email, 'Team');
    await browserFor(context, baseURL!);
    await page.goto(SITE);
    await page.locator('#start-sign-in').click();
    await signIn(page, email);
    const code = await service.startCommand('A laptop');
    for (const locale of SUPPORTED_LOCALES) {
      await page.evaluate(name => localStorage.setItem('goaal_locale', name), locale);
      await page.goto(`${SITE}/auth/cli?code=${code}`);
      await expect(page.locator('html')).toHaveAttribute('lang', locale);
      await expect(page.locator('#computer-approve')).toBeVisible();
      const overflow = (id: string): Promise<boolean> => page.evaluate(one => { const element = document.querySelector(one)!; return element.scrollWidth > element.clientWidth; }, id);
      expect(await overflow('#start-page'), locale).toBe(false);
      await shot(page, `lang-${locale}`);
      await page.locator('#computer-refuse').click();
      await page.locator('#computer-close').click();
      await page.locator('#btn-account').click();
      await expect(page.locator('#sign-out')).toBeVisible();
      expect(await overflow('#account-modal .window-body'), locale).toBe(false);
      await page.keyboard.press('Escape');
      // No name of a tab is cut off.
      await page.goto(`${SITE}/?w=${team}`);
      await page.locator('#btn-people').click();
      await expect(page.locator('#people-tab-computers')).toBeVisible();
      expect(await page.locator('.window-tabs span').evaluateAll(names => names.filter(one => one.scrollWidth > one.clientWidth).map(one => one.textContent)), locale).toEqual([]);
      // And the note above the command is one line.
      await page.locator('#people-tab-computers').click();
      expect((await page.locator('#computer-note').boundingBox())!.height, locale).toBeLessThan(28);
      await page.keyboard.press('Escape');
      await page.locator('#btn-account').click();
      await page.locator('#account-delete').click();
      await expect(page.locator('#sign-in-form')).toBeVisible();
      expect(await overflow('#start-page'), locale).toBe(false);
      await shot(page, `lang-delete-${locale}`);
      // Back to no card.
      await page.locator('#sign-in-back').click();
    }
  });
});

test('the addresses of the sign-in open the app', async ({ request }) => {
  for (const page of ['google', 'callback', 'action?mode=verifyEmail&oobCode=x', 'cli?code=ABCD-1234']) {
    const answer = await request.get(`/auth/${page}`);
    expect([answer.status(), answer.headers()['content-type']]).toEqual([200, expect.stringContaining('text/html')]);
  }
});

// Workspaces with the real server. With made-up answers: workspaces.spec.ts, folders.spec.ts, access.spec.ts and people.spec.ts.
test.describe('workspaces on the server', () => {
  async function openAs(context: BrowserContext, baseURL: string, email: string, address = SITE): Promise<Page> {
    await browserFor(context, baseURL);
    const page = await context.newPage();
    await page.goto(address);
    if (address === SITE) await page.locator('#start-sign-in').click();
    return page;
  }
  const inWorkspace = async (email: string, id: string): Promise<{ folders?: { id: string; name: string }[]; tabs: { id: string; folderId?: string; tree: { title: string } }[] }> => {
    const answer = await fetch(`${cloud}/api/workspace`, { headers: await headersOf(email, id) });
    return (await answer.json() as { workspace: { folders?: { id: string; name: string }[]; tabs: [] } }).workspace;
  };
  const titlesIn = async (email: string, id: string): Promise<string[]> => (await inWorkspace(email, id)).tabs.map(({ tree }) => tree.title).sort();
  const comeBack = (page: Page): Promise<unknown> => page.evaluate(() => window.dispatchEvent(new Event('focus')));

  test('make one, use folders, move a goal there, and delete it', async ({ context, baseURL }) => {
    const email = await accountWith('ina', 'My draft', 'Goes along');
    const page = await openAs(context, baseURL!, email);
    await signIn(page, email);
    await page.locator('#btn-places').click();
    await page.locator('#btn-new-place').click();
    await page.locator('#workspace-name').fill('Team');
    await page.locator('#workspace-submit').click();
    await expect(page.locator('#empty-place')).toBeVisible();
    const id = new URL(page.url()).searchParams.get('w')!;
    expect(await workspacesOf(email)).toMatchObject([{ id, name: 'Team' }]);

    await addGoal(page, 'Team goal');
    await page.locator('#btn-places').click();
    await page.locator('[data-goal-menu]').click();
    await page.getByRole('menuitem', { name: 'New folder…' }).click();
    await page.locator('#folder-name').fill('Spring');
    await page.keyboard.press('Enter');
    await expect.poll(async () => { const { folders, tabs } = await inWorkspace(email, id); return [folders?.[0]?.name, tabs[0]?.folderId === folders?.[0]?.id]; }).toEqual(['Spring', true]);
    await isSaved(page);

    // From Drafts to the workspace.
    await page.locator('#places a', { hasText: 'Drafts' }).click();
    await expect(page.locator('#tabs-container')).toContainText('Goes along');
    await isSaved(page);
    await page.getByRole('button', { name: 'Menu of the goal Goes along' }).click();
    await page.getByRole('menuitem', { name: 'Move to…' }).click();
    await page.locator('#move-goal-dialog').getByText('Team', { exact: true }).click();
    await page.locator('#move-submit').click();
    await expect(page.locator('#tabs-container')).not.toContainText('Goes along');
    await expect.poll(() => titlesIn(email, id)).toEqual(['Goes along', 'Team goal']);
    expect(await titlesIn(email, '')).toEqual(['My draft']);

    // The folder goes with its goal, and comes back.
    await page.goto(`${SITE}/?w=${id}`);
    await expect(page.locator('[data-open-folder]')).toHaveText(['Spring']);
    await isSaved(page);
    await page.locator('[data-folder-menu]').click();
    await page.getByRole('menuitem', { name: 'Delete folder' }).click();
    await page.locator('#modal-confirm').click();
    await expect.poll(() => titlesIn(email, id)).toEqual(['Goes along']);
    await isSaved(page);
    await page.locator('#btn-undo').click();
    await expect.poll(() => titlesIn(email, id)).toEqual(['Goes along', 'Team goal']);
    await isSaved(page);

    await page.locator('#btn-place-menu').click();
    await page.getByRole('menuitem', { name: 'Delete workspace' }).click();
    await page.locator('#workspace-name').fill('Team');
    await page.locator('#workspace-submit').click();
    await expect(page.locator('#app-notice')).toContainText('“Team” is deleted');
    expect(await workspacesOf(email)).toEqual([]);
    expect(await titlesIn(email, '')).toEqual(['My draft']);
  });

  test('changes made without a network reach their own workspace', async ({ context, baseURL }) => {
    const email = await accountWith('leo', 'My draft');
    const [one, two] = [await newWorkspace(email, 'One'), await newWorkspace(email, 'Two')];
    const page = await openAs(context, baseURL!, email);
    await signIn(page, email);
    await page.goto(`${SITE}/?w=${one}`);
    await expect(page.locator('#empty-place')).toBeVisible();
    await isSaved(page);
    await context.route(`${cloud}/**`, route => route.abort());
    await command(page, 'goaal goal create "Made in One"');
    await expect(page.locator('#save-status')).not.toHaveText('Saved');
    await page.goto(`${SITE}/?w=${two}`);
    await expect(page.locator('#places a')).not.toHaveCount(0);
    await context.unroute(`${cloud}/**`);
    await page.reload();
    await isSaved(page);
    await expect.poll(() => titlesIn(email, one), { timeout: 30_000 }).toEqual(['Made in One']);
    expect(await titlesIn(email, two)).toEqual([]);
    expect(await titlesIn(email, '')).toEqual(['My draft']);
  });

  test('someone joins, and the owner changes what they may do', async ({ context, browser, baseURL }) => {
    test.setTimeout(90_000);
    const [owner, other] = [await accountWith('olga'), await accountWith('pia', 'Private')];
    const id = await newWorkspace(owner, 'Team');
    const page = await openAs(context, baseURL!, owner);
    await signIn(page, owner);
    await page.goto(`${SITE}/?w=${id}`);
    await isSaved(page);
    await addGoal(page, 'Team goal');
    await page.locator('#btn-places').click();
    await page.locator('#btn-people').click();
    await page.locator('#people-owner-name').fill('Olga');
    await page.locator('#make-invite').click();
    const link = await page.locator('#invite-link').inputValue();
    expect(link).toMatch(/^https:\/\/goaal\.test\/#invite=/);

    const theirs = await browser.newContext({ serviceWorkers: 'block' });
    try {
      const guest = await openAs(theirs, baseURL!, other, link);
      expect(guest.url()).not.toContain('invite');
      await expect(guest.locator('#invite-sign-in')).toBeVisible();
      await guest.locator('#invite-sign-in').click();
      await fill(guest, other);
      await expect(guest.getByText('Olga invites you.')).toBeVisible();
      await guest.locator('#invite-name').fill('Pia');
      await guest.locator('#invite-join').click();
      await expect(goal(guest, 'Team goal')).toBeVisible();
      await isSaved(guest);
      await addGoal(guest, 'From Pia');
      // Only the owner deletes.
      await guest.locator('#btn-places').click();
      await guest.getByRole('button', { name: 'Menu of the goal From Pia' }).click();
      await expect(guest.getByRole('menuitem', { name: 'Rename goal' })).toBeVisible();
      await expect(guest.getByRole('menuitem', { name: 'Delete goal' })).toHaveCount(0);
      await guest.keyboard.press('Escape');

      // The overview is still open under the window.
      await page.keyboard.press('Escape');
      await page.locator('#btn-people').click();
      const access = page.getByRole('button', { name: 'Access of Pia' });
      await access.click();
      await page.getByRole('menuitemradio', { name: 'but can’t change them' }).click();
      await expect(access).toHaveText('Read');
      await comeBack(guest);
      await expect(guest.locator('#only-look')).toBeVisible();
      await expect(goal(guest, 'From Pia')).toBeVisible();

      await access.click();
      await page.getByRole('menuitemradio', { name: 'but sees none' }).click();
      await expect(access).toHaveText('Write');
      await comeBack(guest);
      await expect(guest.locator('#add-only')).toBeVisible();
      await expect(goal(guest, 'From Pia')).toHaveCount(0);
      expect(JSON.stringify(await stored(guest))).not.toMatch(/Team goal|From Pia/);
      await guest.locator('#add-only').getByLabel('Title').fill('Sent in');
      await guest.locator('#add-only').getByRole('button', { name: 'Add', exact: true }).click();
      await expect(guest.locator('#add-only')).toContainText('Added the goal “Sent in”. Its ID: ');
      // The ID that it says is good for a task there.
      const made = (await guest.locator('#added li').first().innerText()).split('Its ID: ')[1]!.trim();
      await guest.locator('#add-only').getByText('A task', { exact: true }).click();
      await guest.locator('#add-parent').fill(made);
      await guest.locator('#add-title').fill('A task inside');
      await guest.locator('#add-submit').click();
      await expect(guest.locator('#added li').first()).toContainText(/Added the task “A task inside”. Its ID: gl_\w+/);
      expect(JSON.stringify((await inWorkspace(owner, id)).tabs.find(({ tree }) => tree.title === 'Sent in'))).toContain('A task inside');
      await expect.poll(() => titlesIn(owner, id)).toEqual(['From Pia', 'Sent in', 'Team goal']);

      await access.click();
      await page.getByRole('menuitem', { name: 'Remove' }).click();
      await page.locator('#modal-confirm').click();
      await expect(page.locator('[data-person]')).toHaveCount(1);
      await comeBack(guest);
      await expect(guest.locator('#app-notice')).toContainText('You are not in “Team” anymore');
      await expect(goal(guest, 'Private')).toBeVisible();
      expect(await titlesIn(other, '')).toEqual(['Private']);
    } finally { await theirs.close(); }
  });
});
