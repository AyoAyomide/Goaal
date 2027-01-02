// Drafts and workspaces: the overview, switching, moving goals, and that no change gets into another place.
import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import type { Locator } from '@playwright/test';
import { clientIdOf } from '../../../server/src/shared/app-request.ts';
import { at, copies, fakeGoal, FakeServer, KIM, openOverview, placeAction, SAM, SITE, tabs, tool } from './places-service.ts';

test.use({ serviceWorkers: 'block' });

let server: FakeServer;
test.beforeEach(() => { server = new FakeServer(); });

test('only a workspace offers folders before its goals are there', async ({ context, page, baseURL }) => {
  const kims = server.draftsOf(KIM);
  kims.members.push({ id: SAM, name: 'Sam', role: 'member', read: true, write: true, joinedAt: '2026-06-01T10:00:00Z' });
  server.add('w_team', 'Team', []);
  await server.open(context, baseURL!);
  // The list of places works, and the goals don't come.
  server.downFor = /\/api\/workspace$/;
  // The second time, this browser knows the place from the start.
  for (const _ of ['first', 'again']) {
    await page.goto(at(kims.id));
    // Without goals, the overview is open at once.
    await expect(page.locator('#empty-place')).toBeVisible();
    await expect(page.locator('#places [data-place]')).toHaveCount(3);
    await expect(page.locator('#btn-new-folder')).toHaveCount(0);
  }
  // Only the sign-in stays, so this browser does not know the workspace.
  await page.evaluate(() => { for (const key of Object.keys(localStorage)) if (key !== 'goaal.session') localStorage.removeItem(key); });
  await page.goto(at('w_team'));
  await expect(page.locator('#btn-new-folder')).toBeVisible();
});

test('the overview lists Drafts first, and opens another place after saving', async ({ context, page, baseURL }) => {
  server.change(server.draftsOf(), { tabs: [fakeGoal('My draft')] });
  const team = server.add('w_team', 'Team', [fakeGoal('Team goal')]);
  await server.open(context, baseURL!);
  await page.goto(at());
  await expect(tabs(page)).toHaveText(['My draft']);
  await expect(page.locator('#btn-places')).toHaveText('Drafts');
  await openOverview(page);
  await expect(page.locator('#places a')).toHaveText([/Drafts$/, /Team$/]);
  await expect(page.locator('#places a').first()).toHaveAttribute('aria-current', 'true');
  // Drafts can't be renamed or deleted. People can be invited.
  await expect(page.locator('#btn-place-menu')).toHaveCount(0);
  await expect(page.locator('#btn-people')).toBeVisible();
  await expect(page.locator('#btn-new-place')).toBeVisible();

  // The change of the last moment is saved in Drafts before the page goes.
  await page.keyboard.press('Escape');
  await expect(page.locator('#overview')).toHaveCount(0);
  await expect(page.locator('#btn-places')).toBeFocused();
  await tool(page, 'create_goal', { title: 'Last moment' });
  await openOverview(page);
  await page.locator('[data-place="w_team"]').click();
  await expect(tabs(page)).toHaveText(['Team goal']);
  // The other place opens with its overview too, and stays there after a reload.
  await expect(page.locator('#overview-title')).toHaveText('Team');
  await expect(page.locator('[data-open-goal]')).toHaveText(['Team goal']);
  expect(new URL(page.url()).search).toBe('?w=w_team');
  expect(server.titles(server.draftsOf())).toEqual(['My draft', 'Last moment']);
  expect(server.titles(team)).toEqual(['Team goal']);
  // Only the open place has a copy in this browser.
  await expect.poll(async () => Object.keys(await copies(page)).filter(key => !key.includes('w_team'))).toEqual([]);

  await page.reload();
  await expect(tabs(page)).toHaveText(['Team goal']);
  await expect(page.locator('#overview')).toBeVisible();
  await page.locator('#places a').first().click();
  await expect(page.locator('[data-open-goal]')).toHaveText(['My draft', 'Last moment']);
  await page.locator('[data-open-goal]').last().click();
  await expect(page.locator('#overview')).toHaveCount(0);
  await expect(page.locator('[role="tab"][aria-selected="true"]')).toHaveText('Last moment');
  expect(page.url()).toBe(`${SITE}/`);
});

test('changes made offline only reach the workspace where they were made', async ({ context, page, baseURL }) => {
  const drafts = server.draftsOf();
  server.change(drafts, { tabs: [fakeGoal('My draft')] });
  const team = server.add('w_team', 'Team', [fakeGoal('Team goal')]);
  await server.open(context, baseURL!);
  await page.goto(at('w_team'));
  await expect(tabs(page)).toHaveText(['Team goal']);
  await expect(page.locator('#save-status')).toHaveText('Saved');

  server.down = true;
  await tool(page, 'create_goal', { title: 'Made offline' });
  await openOverview(page);
  await page.locator('#places a').first().click();
  await expect(page.locator('.app-confirm')).toContainText('Open another place?');
  await page.getByRole('button', { name: 'Open', exact: true }).click();
  await expect(page.locator('#btn-places')).toHaveText('Drafts');
  await expect(page.locator('#empty-place')).toContainText('not loaded yet');
  await expect(page.locator('[data-place="w_team"]')).toContainText('not saved yet');

  // With a connection, the page of Drafts also saves what waits in Team, and only there.
  server.down = false;
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect.poll(() => server.titles(team)).toEqual(['Team goal', 'Made offline']);
  await expect(tabs(page)).toHaveText(['My draft']);
  expect(server.titles(drafts)).toEqual(['My draft']);
  await expect.poll(async () => Object.keys(await copies(page)).filter(key => key.includes('w_team'))).toEqual([]);
  await expect(page.locator('[data-place="w_team"]')).not.toContainText('not saved yet');
});

for (const isOpen of [true, false]) test(`changes in a goal that is gone come back to you, ${isOpen ? 'in the open workspace' : 'from a workspace that is not open'}`, async ({ context, page, baseURL }) => {
  const team = server.add('w_team', 'Team', [fakeGoal('Team goal'), fakeGoal('Other goal'), fakeGoal('Third goal')]);
  await server.open(context, baseURL!);
  await page.goto(at('w_team'));
  await expect(tabs(page)).toHaveCount(3);
  await expect(page.locator('#save-status')).toHaveText('Saved');
  server.down = true;
  await tool(page, 'rename_goal', { title: 'Hours of work' });
  await expect(page.locator('#save-status')).not.toHaveText('Saved');
  if (!isOpen) {
    await page.goto(at());
    await expect(page.locator('#btn-places')).toHaveText('Drafts');
  }
  // Someone deletes that goal, and one that was not changed here.
  server.change(team, { ...team.workspace, tabs: team.workspace.tabs.slice(2) });
  server.down = false;
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  const dialog = page.getByRole('dialog', { name: 'Some changes were not saved' });
  await expect(dialog).toContainText('Someone deleted or moved these goals');
  await expect(dialog.locator('li')).toHaveText(['Hours of work']);
  expect(server.titles(team)).toEqual(['Third goal']);
  const download = page.waitForEvent('download');
  await dialog.locator('#refused-download').click();
  expect(await readFile(await (await download).path(), 'utf8')).toContain('Hours of work');
  await dialog.locator('#refused-drop').click();
  await expect(dialog).toHaveCount(0);
  expect(await page.evaluate(() => JSON.stringify({ ...localStorage }))).not.toContain('Hours of work');
});

test('signing out says where changes wait, and each can be downloaded', async ({ context, page, baseURL }) => {
  server.change(server.draftsOf(), { tabs: [fakeGoal('My draft')] });
  server.add('w_team', 'Team', [fakeGoal('Team goal')]);
  await server.open(context, baseURL!);
  await page.goto(at('w_team'));
  await expect(page.locator('#save-status')).toHaveText('Saved');
  server.downFor = /^\/api\/workspace$/;
  await tool(page, 'create_goal', { title: 'Waits in Team' });
  await page.goto(at());
  await expect(page.locator('#btn-places')).toHaveText('Drafts');
  await page.locator('#btn-account').click();
  await page.locator('#sign-out').click();
  await expect(page.locator('#sign-out-unsaved')).toBeVisible({ timeout: 20_000 });
  const copy = page.locator('[data-download="w_team"]');
  await expect(copy).toHaveText('Download “Team”');
  const download = page.waitForEvent('download');
  await copy.click();
  const file = await download;
  expect(file.suggestedFilename()).toBe('Team.json');
  expect(JSON.parse(await readFile(await file.path(), 'utf8')).workspace.tabs.map(({ tree }: any) => tree.title)).toEqual(['Team goal', 'Waits in Team']);
});

test('signing out does not lose changes that this browser has no room for', async ({ context, page, baseURL }) => {
  server.change(server.draftsOf(), { tabs: [fakeGoal('My draft')] });
  await server.open(context, baseURL!);
  await page.goto(at());
  await expect(page.locator('#save-status')).toHaveText('Saved');
  server.downFor = /^\/api\/workspace$/;
  await page.evaluate(() => {
    const set = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) { if (key.includes('file_sync')) throw new DOMException('Full', 'QuotaExceededError'); set.call(this, key, value); };
  });
  await tool(page, 'create_goal', { title: 'Only on this page' });
  await page.locator('#btn-account').click();
  await page.locator('#sign-out').click();
  await expect(page.locator('#sign-out-unsaved')).toBeVisible({ timeout: 20_000 });
  const download = page.waitForEvent('download');
  await page.locator('[data-download]').click();
  expect(await readFile(await (await download).path(), 'utf8')).toContain('Only on this page');
});

test('workspaces come when the server answers after all', async ({ context, page, baseURL }) => {
  server.change(server.draftsOf(), { tabs: [fakeGoal('My draft')] });
  server.add('w_team', 'Team', [fakeGoal('Team goal')]);
  server.downFor = /^\/api\/info$/;
  await server.open(context, baseURL!);
  await page.goto(at());
  await expect(tabs(page)).toHaveText(['My draft']);
  await expect(page.locator('#btn-places')).toHaveCount(0);
  server.downFor = null;
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await openOverview(page);
  await expect(page.locator('#places a')).toHaveText([/Drafts$/, /Team$/]);
});

test('two tabs can have two workspaces open', async ({ context, page, baseURL }) => {
  const [one, two] = [server.add('w_one', 'One', [fakeGoal('First')]), server.add('w_two', 'Two', [fakeGoal('Second')])];
  await server.open(context, baseURL!);
  const other = await context.newPage();
  await page.goto(at('w_one'));
  await other.goto(at('w_two'));
  await expect(tabs(page)).toHaveText(['First']);
  await expect(tabs(other)).toHaveText(['Second']);
  await Promise.all([tool(page, 'create_goal', { title: 'In one' }), tool(other, 'create_goal', { title: 'In two' })]);
  await expect.poll(() => server.titles(one)).toEqual(['First', 'In one']);
  await expect.poll(() => server.titles(two)).toEqual(['Second', 'In two']);
  await expect(tabs(page)).toHaveText(['First', 'In one']);
  await expect(tabs(other)).toHaveText(['Second', 'In two']);

  // A page that has unsaved changes keeps its copy, also when the other one looks for copies to save.
  server.downFor = /\/api\/workspace$/;
  await tool(page, 'create_goal', { title: 'Later' });
  await other.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect.poll(async () => JSON.stringify(Object.entries(await copies(other)).filter(([key]) => key.includes('w_one')))).toContain('Later');
  server.downFor = null;
  await expect.poll(() => server.titles(one)).toEqual(['First', 'In one', 'Later']);
  expect(server.titles(two)).toEqual(['Second', 'In two']);
});

test('an address with a place that you are not in opens Drafts and says so', async ({ context, page, baseURL }) => {
  server.change(server.draftsOf(), { tabs: [fakeGoal('My draft')] });
  server.add('w_other', 'Secret', [fakeGoal('Not yours')], { owner: KIM });
  await server.open(context, baseURL!);
  await page.goto(at('w_other'));
  await expect(page.locator('#app-notice')).toContainText('You are not in that workspace');
  await expect(tabs(page)).toHaveText(['My draft']);
  expect(page.url()).toBe(`${SITE}/`);
  expect(JSON.stringify(await copies(page))).not.toContain('Not yours');
  await page.locator('#app-notice-close').click();
  await expect(page.locator('#app-notice')).toHaveCount(0);
});

test('making, renaming and deleting a workspace', async ({ context, page, baseURL }) => {
  server.change(server.draftsOf(), { tabs: [fakeGoal('My draft')] });
  server.max = 1;
  await server.open(context, baseURL!);
  await page.goto(at());
  await expect(tabs(page)).toHaveText(['My draft']);
  await openOverview(page);
  await page.locator('#btn-new-place').click();
  await page.getByLabel('Name of the workspace').fill('Garden');
  await page.keyboard.press('Enter');
  // A new workspace is empty.
  await expect(page.locator('#empty-place')).toContainText('No goals here yet');
  await expect(page.locator('#btn-places')).toHaveText('Garden');
  await page.locator('#empty-new-goal').click();
  await page.getByRole('button', { name: /Blank Goal/ }).click();
  await expect(tabs(page)).toHaveCount(1);
  const garden = server.places.find(({ name }) => name === 'Garden')!;
  await expect.poll(() => garden.workspace.tabs.length).toBe(1);

  await openOverview(page);
  await page.locator('#btn-new-place').click();
  await page.getByLabel('Name of the workspace').fill('One more');
  await page.locator('#workspace-submit').click();
  await expect(page.locator('#workspace-problem')).toContainText('More are not possible here');
  await page.locator('#workspace-dialog').getByRole('button', { name: 'Cancel' }).click();

  await placeAction(page, 'Rename workspace');
  await expect(page.locator('#workspace-name')).toHaveValue('Garden');
  await page.locator('#workspace-name').fill('Big garden');
  await page.keyboard.press('Enter');
  await expect(page.locator('#btn-places')).toHaveText('Big garden');

  await placeAction(page, 'Delete workspace');
  const dialog = page.getByRole('dialog', { name: 'Delete “Big garden”?' });
  await expect(dialog).toContainText('Goals that are deleted: 1');
  await expect(dialog).toContainText('Nothing brings them back');
  await expect(page.locator('#workspace-submit')).toBeDisabled();
  await page.locator('#workspace-name').fill('Garden');
  await expect(page.locator('#workspace-submit')).toBeDisabled();
  await page.locator('#workspace-name').fill('Big garden');
  await page.locator('#workspace-submit').click();
  await expect(page.locator('#app-notice')).toContainText('“Big garden” is deleted');
  await expect(tabs(page)).toHaveText(['My draft']);
  expect(page.url()).toBe(`${SITE}/`);
  expect(server.places.some(({ name }) => name === 'Big garden')).toBe(false);
  expect(Object.keys(await copies(page)).some(key => key.includes(garden.id))).toBe(false);
});

test('moving a goal to another place', async ({ context, page, baseURL }) => {
  const drafts = server.draftsOf();
  server.change(drafts, { tabs: [fakeGoal('Stays'), fakeGoal('Goes')] });
  const team = server.add('w_team', 'Team', []);
  server.add('w_look', 'Only looking', [], { owner: KIM, members: [{ id: SAM, name: 'Sam', write: false }] });
  server.add('w_kim', 'Of Kim', [], { owner: KIM, members: [{ id: SAM, name: 'Sam' }] });
  await server.open(context, baseURL!);
  await page.goto(at());
  await tabs(page).filter({ hasText: 'Goes' }).click();
  await openOverview(page);
  await page.getByRole('button', { name: 'Menu of the goal Goes' }).click();
  await page.getByRole('menuitem', { name: 'Move to…' }).click();
  const dialog = page.locator('#move-goal-dialog');
  await expect(page.getByRole('dialog', { name: 'Move “Goes”' })).toBeVisible();
  // Not the open place, and not where Sam may only look.
  await expect(dialog.getByRole('radio')).toHaveCount(2);
  await expect(page.locator('#move-submit')).toBeDisabled();
  await dialog.getByRole('radio', { name: 'Of Kim' }).check();
  await expect(page.locator('#move-others')).toContainText('Someone else owns this workspace');
  await dialog.getByRole('radio', { name: 'Team' }).check();
  await expect(page.locator('#move-others')).toHaveCount(0);

  // What was typed last has to be there first.
  server.downFor = /\/api\/workspace$/;
  await tool(page, 'rename_goal', { title: 'Goes, with a new name' });
  await page.locator('#move-submit').click();
  await expect(dialog.getByRole('alert')).toContainText('the goal stays here');
  expect(server.titles(team)).toEqual([]);
  server.downFor = null;
  await page.locator('#move-submit').click();
  await expect(dialog).toHaveCount(0);
  await expect(tabs(page)).toHaveText(['Stays']);
  expect(server.titles(team)).toEqual(['Goes, with a new name']);
  expect(server.titles(drafts)).toEqual(['Stays']);
  // Undo does not make a second one here.
  await page.keyboard.press('ControlOrMeta+z');
  await page.waitForTimeout(1000);
  await expect(tabs(page)).toHaveText(['Stays']);
  expect(server.titles(drafts)).toEqual(['Stays']);

  // The last goal can go too.
  await page.locator('[data-goal-menu]').click();
  await page.getByRole('menuitem', { name: 'Move to…' }).click();
  await dialog.getByRole('radio', { name: 'Team' }).check();
  await page.locator('#move-submit').click();
  await expect(page.locator('#empty-place')).toContainText('No goals here yet');
  await page.reload();
  await expect(page.locator('#empty-place')).toContainText('No goals here yet');
  expect(server.titles(drafts)).toEqual([]);
  expect(server.titles(team)).toEqual(['Goes, with a new name', 'Stays']);
});

test('the last goal can be deleted, and undo brings it back', async ({ context, page, baseURL }) => {
  const drafts = server.draftsOf();
  server.change(drafts, { tabs: [fakeGoal('Only one')] });
  await server.open(context, baseURL!);
  await page.goto(at());
  await expect(tabs(page)).toHaveText(['Only one']);
  await page.locator('[data-close-tab]').click();
  await page.locator('#modal-confirm').click();
  await expect(page.locator('#empty-place')).toBeVisible();
  await expect.poll(() => server.titles(drafts)).toEqual([]);
  // Nothing in the header is about a goal now.
  await page.locator('#workspace-menu summary').click();
  for (const id of ['btn-history', 'btn-share', 'btn-export', 'btn-edit-deadline']) await expect(page.locator(`#${id}`)).toHaveCount(0);
  await page.keyboard.press('Escape');
  await page.keyboard.press('ControlOrMeta+z');
  await expect(tabs(page)).toHaveText(['Only one']);
  await expect(page.locator('#overview')).toHaveCount(0);
  await expect.poll(() => server.titles(drafts)).toEqual(['Only one']);
});

test('a guest has Drafts, and hears that workspaces need a sign-in', async ({ context, page, baseURL }) => {
  await server.open(context, baseURL!, { as: null });
  await page.goto(at());
  await page.getByRole('button', { name: 'Start now' }).click();
  // This guest has no goal, so the overview is open at once.
  await expect(page.locator('#empty-place')).toBeVisible();
  await expect(page.locator('#places a')).toHaveText([/^Drafts/]);
  await expect(page.locator('#places-sign-in-note')).toHaveText('Workspaces need a sign-in.');
  await expect(page.locator('#btn-new-place')).toHaveCount(0);
  await page.locator('#btn-places-sign-in').click();
  await expect(page.getByLabel('Email', { exact: true })).toBeVisible();
});

test('the goals of a guest are in Drafts after a sign-in', async ({ context, page, baseURL }) => {
  server.change(server.draftsOf(), { tabs: [fakeGoal('In the account')] });
  await server.open(context, baseURL!, { as: null });
  await page.goto(at());
  await page.getByRole('button', { name: 'Start now' }).click();
  await expect(page.locator('#save-status')).toHaveText('Saved');
  await tool(page, 'create_goal', { title: 'As a guest' });
  await expect.poll(() => JSON.stringify(server.guest)).toContain('As a guest');
  // The server never got this one.
  server.downFor = /\/api\/workspace$/;
  await tool(page, 'create_goal', { title: 'Not saved yet' });
  await openOverview(page);
  await page.locator('#btn-places-sign-in').click();
  await page.getByLabel('Email', { exact: true }).fill('sam@example.com');
  await page.getByLabel('Password', { exact: true }).fill('a good password');
  // Not before the page of the guest is gone, or that page would save it.
  context.on('request', request => { if (request.url().endsWith('/api/guest/keep')) server.downFor = null; });
  await page.locator('#sign-in-submit').click();
  await expect(tabs(page).filter({ hasText: 'In the account' })).toHaveCount(1);
  await expect(page.locator('#app-notice')).toContainText('now in your Drafts');
  await expect.poll(() => server.titles(server.draftsOf()).sort()).toEqual(['As a guest', 'In the account', 'Not saved yet']);
  // The overview was open before the sign-in, and still is.
  await expect(page.locator('#places a')).toHaveCount(1);
});

test('the overview has a small picture of each goal, also of a very large one', async ({ context, page, baseURL }) => {
  const large = fakeGoal('Large');
  const task = (id: string, children: unknown[] = []): unknown => ({ ...structuredClone(large.tree as object), id, title: id, completed: false, children });
  (large.tree as { children: unknown[] }).children = Array.from({ length: 60 }, (_, a) => task(`t${a}`, Array.from({ length: 30 }, (_, b) => task(`t${a}x${b}`))));
  server.change(server.draftsOf(), { tabs: [large, fakeGoal('Small')] });
  await server.open(context, baseURL!);
  await page.goto(at());
  await openOverview(page);
  const cards = (title: string): Locator => page.locator('[data-goal]', { hasText: title }).locator('.preview-card');
  await expect(cards('Small')).toHaveCount(1);
  // The goal, 4 tasks, and 3 below each.
  await expect(cards('Large')).toHaveCount(17);
  await page.locator('[data-open-goal]', { hasText: 'Large' }).click();
  await expect(page.locator('#overview')).toHaveCount(0);
  await expect(tabs(page).filter({ hasText: 'Large' })).toBeVisible();
});

test('without workspaces on the server there is no overview', async ({ context, page, baseURL }) => {
  server.hasWorkspaces = false;
  server.change(server.draftsOf(), { tabs: [fakeGoal('My draft')] });
  await server.open(context, baseURL!);
  await page.goto(at());
  await expect(tabs(page)).toHaveText(['My draft']);
  await expect(page.locator('#save-status')).toHaveText('Saved');
  await expect(page.locator('#btn-places')).toHaveCount(0);
  // An older server needs one goal.
  await expect(page.locator('[data-close-tab]')).toHaveCount(0);
});

test('an app gets one place, and the list of apps says which', async ({ context, page, baseURL }) => {
  server.add('w_team', 'Team');
  await server.open(context, baseURL!);
  await page.goto(at());
  await expect(page.locator('#overview')).toBeVisible();
  const request = new URLSearchParams({ client_id: clientIdOf({ name: 'Helper', redirects: ['https://helper.test/back'] }), redirect_uri: 'https://helper.test/back', response_type: 'code', code_challenge: 'a'.repeat(43), code_challenge_method: 'S256', resource: 'https://mcp.goaal.test/', state: 's' });
  await page.goto(`${SITE}/#connect=${request}`);
  const choice = page.locator('#connect-place');
  await expect(choice.locator('option')).toHaveText(['Drafts', 'Team']);
  await expect(choice.locator('option:checked')).toHaveText('Drafts');
  await choice.selectOption('Team');
  await page.locator('#connect-allow').click();
  await expect.poll(() => server.apps.map(({ workspace }) => workspace)).toEqual(['w_team']);
  await page.goto(at());
  await page.locator('#workspace-menu summary').click();
  await page.locator('#btn-settings').click();
  await page.locator('#btn-agent-bridge').click();
  await expect(page.locator('#connected-apps')).toContainText('Uses: Team');
});

test('on a small phone everything in the header is in reach', async ({ context, page, baseURL }) => {
  await page.setViewportSize({ width: 320, height: 600 });
  server.change(server.draftsOf(), { tabs: [fakeGoal('My draft with quite a long name'), fakeGoal('Another')] });
  await server.open(context, baseURL!);
  await page.goto(at());
  await expect(tabs(page)).toHaveCount(2);
  const fits = async (...ids: string[]): Promise<void> => {
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
    for (const id of ['#workspace-menu summary', '#btn-search', ...ids]) {
      const box = (await page.locator(id).boundingBox())!;
      expect(box.x, id).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width, id).toBeLessThanOrEqual(320);
    }
  };
  await fits('#btn-places', '#btn-templates');
  await openOverview(page);
  await expect(page.locator('.overview-item')).toHaveCount(2);
  const inOverview = ['#btn-account', '.overview-dock', '#btn-new-place', '#overview-title'];
  await fits('#overview-new-goal', '.overview-item >> nth=0', '.overview-item >> nth=1', ...inOverview);
  await page.locator('#btn-new-place').click();
  await page.getByLabel('Name of the workspace').fill('A workspace with a name that is too long for a phone');
  await page.keyboard.press('Enter');
  await expect(page.locator('#empty-place')).toBeVisible();
  await fits('#btn-people', '#btn-place-menu', ...inOverview);
});
