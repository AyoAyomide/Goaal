// The people of a workspace: their access, invites before and after a sign-in, and their names on goals.
import { expect, test } from '@playwright/test';
import { at, fakeGoal, FakeServer, KIM, openOverview, SAM, SITE, tabs } from './places-service.ts';

test.use({ serviceWorkers: 'block' });

let server: FakeServer;
test.beforeEach(() => { server = new FakeServer(); });

const invite = { id: 'i_1', code: 'secret-code', place: 'w_team', from: 'Kim', read: true, write: true, createdAt: '2026-06-01T10:00:00Z', expiresAt: '2026-06-08T10:00:00Z' };

test('the owner changes access, invites and removes people', async ({ context, page, baseURL }) => {
  const team = server.add('w_team', 'Team', [fakeGoal('Team goal')], { members: [{ id: KIM, name: 'Kim' }] });
  const kim = () => team.members.find(({ id }) => id === KIM);
  await server.open(context, baseURL!);
  await page.goto(at('w_team'));
  await expect(tabs(page)).toHaveCount(1);
  await openOverview(page);
  await page.locator('#btn-people').click();
  const dialog = page.getByRole('dialog', { name: 'People in “Team”' });
  await expect(dialog.locator('[data-person]')).toHaveCount(2);
  const access = dialog.getByRole('button', { name: 'Access of Kim' });
  const choice = (name: string) => page.getByRole('menuitemradio', { name });
  await expect(access).toHaveText('Read and write');
  // Each of the two alone, or both.
  for (const [name, text, read, write] of [['Sees the goals, but can’t change them', 'Read', true, false], ['Adds goals and tasks', 'Write', false, true], ['Sees the goals and changes them', 'Read and write', true, true]] as const) {
    await access.click();
    await expect(page.getByRole('menuitemradio', { checked: true })).toHaveCount(1);
    await choice(name).click();
    await expect(access).toHaveText(text);
    await expect.poll(() => [kim()!.read, kim()!.write]).toEqual([read, write]);
  }
  // Escape closes the menu and not the window.
  await access.click();
  await expect(choice('Adds goals')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('menu')).toHaveCount(0);
  await expect(dialog).toBeVisible();
  await expect(access).toBeFocused();

  await expect(page.locator('#make-invite')).toBeDisabled();
  await page.locator('#people-owner-name').fill('Sam');
  await page.locator('#invite-access').click();
  await choice('but can’t change them').click();
  await expect(page.locator('#invite-access')).toHaveText('Read');
  await page.locator('#make-invite').click();
  await expect(page.locator('#invite-link')).toHaveValue(`${SITE}/#invite=code-1`);
  await expect(dialog).toContainText('It works once, until June 8, 2026');
  await expect(page.locator('#open-invites li')).toHaveText([/Read, until June 8, 2026$/]);
  // The name is asked only once.
  await expect(page.locator('#people-owner-name')).toHaveCount(0);
  await expect(dialog.locator('[data-person]').first()).toContainText('Sam');
  await page.locator('#open-invites').getByRole('button', { name: 'End invite' }).click();
  await expect(page.locator('#open-invites')).toHaveCount(0);
  // Its link does not work anymore, so nobody can copy it.
  await expect(page.locator('#invite-link')).toHaveCount(0);
  await expect(page.locator('#make-invite')).toBeEnabled();

  await access.click();
  await page.getByRole('menuitem', { name: 'Remove' }).click();
  await page.locator('#modal-confirm').click();
  await expect(dialog.locator('[data-person]')).toHaveCount(1);
  expect(kim()).toBeUndefined();
});

test('a name stays when it was typed before the people were there', async ({ context, page, baseURL }) => {
  server.add('w_team', 'Team', [fakeGoal('Team goal')]);
  await server.open(context, baseURL!);
  await page.goto(at('w_team'));
  await expect(tabs(page)).toHaveCount(1);
  await openOverview(page);
  let goOn = (): void => {};
  const held = new Promise<void>(resolve => { goOn = resolve; });
  await page.route('**/people', async route => { await held; await route.fallback(); });
  await page.locator('#btn-people').click();
  await page.locator('#people-owner-name').fill('Sam');
  const answer = page.waitForResponse('**/people');
  goOn();
  await answer;
  await expect(page.locator('#people')).toHaveAttribute('aria-busy', 'false');
  await expect(page.locator('#people-owner-name')).toHaveValue('Sam');
  await expect(page.locator('#make-invite')).toBeEnabled();
});

test('a change counts at once, also while an older answer is on its way', async ({ context, page, baseURL }) => {
  const team = server.add('w_team', 'Team', [fakeGoal('Team goal')], { ownerName: 'Sam', members: [{ id: KIM, name: 'Kim' }] });
  await server.open(context, baseURL!);
  await page.goto(at('w_team'));
  await expect(tabs(page)).toHaveCount(1);
  await openOverview(page);
  const old = JSON.stringify({ me: SAM, people: team.members, invites: [] });
  let goOn = (): void => {};
  const held = new Promise<void>(resolve => { goOn = resolve; });
  let isHeld = false;
  // The first question of the window gets its answer late, with what was there before.
  await page.route('**/people', async route => {
    if (isHeld || route.request().method() !== 'GET') return route.fallback();
    isHeld = true;
    await held;
    await route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': SITE }, body: old });
  });
  await page.locator('#btn-people').click();
  await expect.poll(() => isHeld).toBe(true);
  const access = page.getByRole('button', { name: 'Access of Kim' });
  await access.click();
  await page.getByRole('menuitemradio', { name: 'but can’t change them' }).click();
  await expect.poll(() => team.members[1]!.write).toBe(false);
  await expect(access).toHaveText('Read');
  await page.locator('#make-invite').click();
  await expect(page.locator('#invite-link')).toBeVisible();
  const answer = page.waitForResponse(response => response.url().endsWith('/people') && response.request().method() === 'GET');
  goOn();
  await answer;
  await expect(page.locator('#people')).toHaveAttribute('aria-busy', 'false');
  await expect(access).toHaveText('Read');
  await expect(page.locator('#invite-link')).toBeVisible();
  await expect(page.locator('#open-invites li')).toHaveCount(1);
});

test('a member changes their own name and leaves', async ({ context, page, baseURL }) => {
  server.change(server.draftsOf(), { tabs: [fakeGoal('My draft')] });
  const team = server.add('w_team', 'Team', [fakeGoal('Team goal')], { owner: KIM, ownerName: 'Kim', members: [{ id: SAM, name: 'Sam', write: false }] });
  await server.open(context, baseURL!);
  await page.goto(at('w_team'));
  await expect(tabs(page)).toHaveCount(1);
  await openOverview(page);
  await page.locator('#btn-place-menu').click();
  await expect(page.getByRole('menuitem')).toHaveText(['Leave “Team”']);
  await page.keyboard.press('Escape');
  await page.locator('#btn-people').click();
  const dialog = page.getByRole('dialog', { name: 'People in “Team”' });
  await expect(dialog.locator('[data-person]')).toHaveCount(2);
  await expect(dialog.locator('.access-button')).toHaveCount(0);
  // The arrow keys go from one tab to the other.
  const tab = (name: string) => dialog.getByRole('tab', { name });
  await tab('People').focus();
  const top = async (): Promise<number> => Math.round((await tab('People').boundingBox())!.y);
  // After it opened.
  await expect.poll(() => dialog.evaluate(one => one.getAnimations().length)).toBe(0);
  const before = await top();
  await page.keyboard.press('ArrowRight');
  await expect(tab('Computers and apps')).toBeFocused();
  await expect(tab('Computers and apps')).toHaveAttribute('aria-selected', 'true');
  // They stay where they are, also when the other tab is longer or shorter.
  expect(await top()).toBe(before);
  await expect(dialog.locator('#people')).toBeHidden();
  await page.keyboard.press('Home');
  await expect(tab('People')).toBeFocused();
  await expect(dialog.locator('#people')).toBeVisible();
  // Escape keeps the old name, and the window.
  await page.locator('#people-rename').click();
  await page.locator('#people-name').fill('Nobody');
  await page.keyboard.press('Escape');
  await expect(page.locator('#people-rename')).toBeFocused();
  await expect(dialog).toContainText('Sam');
  await page.locator('#people-rename').click();
  await expect(page.locator('#make-invite')).toHaveCount(0);
  await page.locator('#people-name').fill('Sammy');
  await page.locator('#people-save-name').click();
  await expect.poll(() => team.members[1]!.name).toBe('Sammy');
  await expect(dialog.locator('[data-person]').nth(1)).toContainText('Sammy');
  await page.locator('#people-leave').click();
  await page.locator('#modal-confirm').click();
  await expect(page.locator('#app-notice')).toContainText('You left “Team”');
  await expect(tabs(page)).toHaveText(['My draft']);
  expect(team.members.map(({ id }) => id)).toEqual([KIM]);
});

test('an invite link shows who invites, and joins', async ({ context, page, baseURL }) => {
  server.change(server.draftsOf(), { tabs: [fakeGoal('My draft')] });
  const team = server.add('w_team', '<b>Team</b>', [fakeGoal('Team goal')], { owner: KIM, ownerName: 'Kim' });
  server.invites.push({ ...invite, write: false });
  await server.open(context, baseURL!);
  await page.goto(`${SITE}/#invite=secret-code`);
  const card = page.getByRole('dialog', { name: 'Join “<b>Team</b>”?' });
  await expect(card).toContainText('Kim invites you.');
  await expect(card).toContainText('What you can do there: Read');
  expect(page.url()).toBe(`${SITE}/`);
  await page.getByLabel('Your name, as the others see it').fill('Sam');
  await page.locator('#invite-join').click();
  await expect(tabs(page)).toHaveText(['Team goal']);
  expect(new URL(page.url()).search).toBe('?w=w_team');
  await expect(card).toHaveCount(0);
  expect(team.members[1]).toMatchObject({ id: SAM, name: 'Sam', read: true, write: false });

  // A second time it does not work, and nothing else changes.
  await page.goto(`${SITE}/#invite=secret-code`);
  await expect(page.locator('#invite-over')).toContainText('does not work anymore');
  await page.locator('#invite-close').click();
  await expect(tabs(page)).toHaveText(['My draft']);
});

test('an invite waits while someone signs in', async ({ context, page, baseURL }) => {
  server.add('w_team', 'Team', [fakeGoal('Team goal')], { owner: KIM, ownerName: 'Kim' });
  server.invites.push(invite);
  await server.open(context, baseURL!, { as: null });
  const addresses: string[] = [];
  page.on('request', request => addresses.push(request.url()));
  await page.goto(`${SITE}/#invite=secret-code`);
  await expect(page.getByRole('dialog', { name: 'You have an invite' })).toContainText('Sign in to join it.');
  expect(page.url()).toBe(`${SITE}/`);
  await page.locator('#invite-sign-in').click();
  await page.getByLabel('Email', { exact: true }).fill('sam@example.com');
  await page.getByLabel('Password', { exact: true }).fill('a good password');
  await page.locator('#sign-in-submit').click();
  await expect(page.getByRole('dialog', { name: 'Join “Team”?' })).toContainText('Read and write');
  await page.locator('#invite-name').fill('Sam');
  await page.keyboard.press('Enter');
  await expect(tabs(page)).toHaveText(['Team goal']);
  expect(addresses.filter(address => address.split('#')[0]!.includes('secret-code'))).toEqual([]);
  expect(await page.evaluate(() => JSON.stringify({ ...localStorage, ...sessionStorage }))).not.toContain('secret-code');
});

test('someone can say no to an invite', async ({ context, page, baseURL }) => {
  server.change(server.draftsOf(), { tabs: [fakeGoal('My draft')] });
  server.add('w_team', 'Team', [], { owner: KIM });
  server.invites.push(invite);
  await server.open(context, baseURL!);
  await page.goto(`${SITE}/#invite=secret-code`);
  await page.locator('#invite-not-now').click();
  await expect(tabs(page)).toHaveText(['My draft']);
  await page.reload();
  await expect(tabs(page)).toHaveText(['My draft']);
  await expect(page.locator('#invite-join')).toHaveCount(0);
  expect(server.invites).toHaveLength(1);
});

test('other people show with the name that they have now', async ({ context, page, baseURL }) => {
  const first = fakeGoal('Team goal');
  first.tree.children = [{ id: 'node_child', title: 'A task', children: [], shortId: `${first.tree.shortId}12`, assignee: `member/${KIM}/person:Old name`, rules: [{ id: 'r1', text: 'Be kind', by: `member/${KIM}/person:Old name`, at: '2026-06-01T10:00:00.000Z' }] }];
  server.add('w_team', 'Team', [first], { ownerName: 'Sam', members: [{ id: KIM, name: 'Kim' }] });
  await server.open(context, baseURL!);
  await page.goto(at('w_team'));
  await expect(page.locator('[data-node-person="node_child"]')).toHaveAttribute('aria-label', 'Assigned to Kim');
  await page.locator('[data-node-title="node_child"]').click();
  await page.locator('[data-assign]').click();
  await expect(page.locator('[data-assign-to]')).toHaveText([/Sam \(me\)/, /Kim/]);
  await page.keyboard.press('Escape');
  await page.locator('[data-task-tab="rules"]').click();
  await expect(page.locator('[data-rule="r1"]')).toContainText('Kim');
  await expect(page.locator('[data-rule="r1"]')).not.toContainText('Old name');
});

test('people can be invited to Drafts, and see all goals in it', async ({ context, page, baseURL }) => {
  server.change(server.draftsOf(), { tabs: [fakeGoal('My draft')] });
  await server.open(context, baseURL!);
  await page.goto(SITE);
  await expect(tabs(page)).toHaveCount(1);
  await openOverview(page);
  // Nobody else is there, so nobody is asked for.
  expect(server.asked.filter(one => one.includes('/people'))).toEqual([]);
  await page.locator('#btn-people').click();
  const dialog = page.getByRole('dialog', { name: 'People in “Drafts”' });
  await expect(dialog.locator('#invite-drafts-note')).toContainText('They will see all goals in your Drafts');
  await dialog.locator('#people-owner-name').fill('Sam');
  await dialog.locator('#make-invite').click();
  await expect(dialog.locator('#invite-link')).toHaveValue(/#invite=code-1$/);
  // Whoever can only add sees none of them.
  await dialog.locator('#invite-access').click();
  await page.getByRole('menuitemradio', { name: 'Adds goals and tasks' }).click();
  await expect(dialog.locator('#invite-drafts-note')).toHaveCount(0);
  server.draftsOf().members.push({ id: KIM, name: 'Kim', role: 'member', read: true, write: true, joinedAt: '2026-06-01T10:00:00Z' });
  await expect(page.locator('.access-menu')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  // The overview is still open after this.
  await page.reload();
  await expect(page.locator('#btn-people')).toHaveText('2');
  await expect(page.locator('#btn-place-menu')).toHaveCount(0);
  await page.locator('#btn-people').click();
  await dialog.getByRole('button', { name: 'Access of Kim' }).click();
  await page.getByRole('menuitemradio', { name: 'Sees the goals, but can’t change them' }).click();
  await expect.poll(() => server.draftsOf().members[1]!.write).toBe(false);
});

test('the Drafts of someone else have their name, and your own stay yours', async ({ context, page, baseURL }) => {
  server.change(server.draftsOf(), { tabs: [fakeGoal('My draft')] });
  const kims = server.draftsOf(KIM);
  server.change(kims, { tabs: [fakeGoal('Plan of Kim')] });
  server.invites.push({ ...invite, place: kims.id });
  kims.members[0]!.name = 'Kim';
  await server.open(context, baseURL!);
  await page.goto(`${SITE}/#invite=secret-code`);
  const card = page.getByRole('dialog', { name: 'Join “Kim’s Drafts”?' });
  await card.locator('#invite-name').fill('Sam');
  await card.locator('#invite-join').click();
  await expect(page).toHaveURL(at(kims.id));
  await expect(tabs(page)).toHaveText(['Plan of Kim']);
  await openOverview(page);
  await expect(page.locator('#overview-title')).toHaveText('Kim’s Drafts');
  await expect(page.locator('#places [data-place]')).toHaveText(['Drafts', 'Kim’s Drafts']);
  await expect(page.locator('#btn-new-folder')).toHaveCount(0);
  await page.locator('#btn-place-menu').click();
  await expect(page.getByRole('menuitem')).toHaveText(['Leave “Kim’s Drafts”']);
  await page.keyboard.press('Escape');
  // Without a place in the address, a page opens your own.
  await page.goto(SITE);
  await expect(tabs(page)).toHaveText(['My draft']);
  // The owner removes you while you are there.
  await page.goto(at(kims.id));
  await expect(tabs(page)).toHaveText(['Plan of Kim']);
  kims.members.pop();
  await page.reload();
  await expect(page.locator('#app-notice')).toContainText('You are not in “Kim’s Drafts” anymore');
  await expect(tabs(page)).toHaveText(['My draft']);
});

test('the person says what each computer, app and key may do in this place', async ({ context, page, baseURL }) => {
  const day = Date.parse('2026-06-01T10:00:00Z');
  server.add('w_team', 'Team', [fakeGoal('Team goal')]);
  server.computers = [{ id: 's_laptop', device: 'c_laptop', label: 'goaal on laptop', createdAt: day, lastUsedAt: day }];
  const app = (id: string, name: string, workspace: string) => ({ id, name, host: 'chat.test', since: '2026-06-01T10:00:00Z', usedAt: '2026-06-01T10:00:00Z', workspace });
  server.apps = [{ ...app('a_1', 'ChatGPT', 'w_team'), connection: 'app_chat' }, app('a_2', 'Other', server.draftsOf().id)];
  server.agentsSince = '2026-06-01T10:00:00Z';
  // The access belongs to what stays when it connects again, and not to this sign-in.
  server.limits.w_team = { app_chat: { read: true, write: false } };
  await server.open(context, baseURL!);
  await page.goto(at('w_team'));
  await openOverview(page);
  await page.locator('#btn-people').click();
  const dialog = page.getByRole('dialog', { name: 'People in “Team”' });
  await dialog.getByRole('tab', { name: 'Computers and apps' }).click();
  // An app uses one place, and is only there.
  await expect(dialog.locator('[data-connection]')).toHaveCount(3);
  await expect(dialog.locator('#connected-note')).toContainText('“Team”');
  const access = (name: string) => dialog.getByRole('button', { name: `Access of ${name}` });
  await expect(access('ChatGPT')).toHaveText('Read');
  await expect(access('Key for agents')).toHaveText('Read and write');
  for (const [name, text, limit] of [['Sees the goals, but can’t change them', 'Read', { read: true, write: false }], ['Adds goals and tasks', 'Write', { read: false, write: true }], ['Sees the goals and changes them', 'Read and write', undefined]] as const) {
    await access('goaal on laptop').click();
    await page.getByRole('menuitemradio', { name }).click();
    await expect(access('goaal on laptop')).toHaveText(text);
    expect(server.limits.w_team!.c_laptop).toEqual(limit);
  }
  // When it does not work, it shows what is true.
  server.downFor = /connections/;
  await access('ChatGPT').click();
  await page.getByRole('menuitemradio', { name: 'Sees the goals and changes them' }).click();
  await expect(dialog.getByRole('tabpanel', { name: 'Computers and apps' }).getByRole('alert')).toBeVisible();
  await expect(access('ChatGPT')).toHaveText('Read');
});

test('a computer can not get more than its person has', async ({ context, page, baseURL }) => {
  server.add('w_team', 'Team', [fakeGoal('Team goal')], { owner: KIM, ownerName: 'Kim', members: [{ id: SAM, name: 'Sam', write: false }] });
  server.computers = [{ id: 's_laptop', label: 'goaal on laptop', createdAt: 1, lastUsedAt: 1 }, { id: 's_desk', label: 'goaal on desk', createdAt: 1, lastUsedAt: 1 }];
  server.limits.w_team = { s_desk: { read: false, write: true } };
  await server.open(context, baseURL!);
  await page.goto(at('w_team'));
  await openOverview(page);
  await page.locator('#btn-people').click();
  const dialog = page.getByRole('dialog', { name: 'People in “Team”' });
  await dialog.getByRole('tab', { name: 'Computers and apps' }).click();
  await expect(dialog.getByRole('button', { name: 'Access of goaal on desk' })).toHaveText('No access');
  await dialog.getByRole('button', { name: 'Access of goaal on laptop' }).click();
  await expect(page.getByRole('menuitemradio')).toHaveCount(1);
});

test('a guest signs in before inviting people, and can limit an app', async ({ context, page, baseURL }) => {
  server.agentsSince = '2026-06-01T10:00:00Z';
  await server.open(context, baseURL!, { as: null });
  await page.goto(SITE);
  await page.getByRole('button', { name: 'Start now' }).click();
  // This guest has no goal, so the overview is open at once.
  await expect(page.locator('#empty-place')).toBeVisible();
  await page.locator('#btn-people').click();
  const dialog = page.getByRole('dialog', { name: 'People in “Drafts”' });
  await expect(dialog.locator('#people-guest-note')).toContainText('Your goals come along');
  await dialog.getByRole('tab', { name: 'Computers and apps' }).click();
  await dialog.getByRole('button', { name: 'Access of Key for agents' }).click();
  await page.getByRole('menuitemradio', { name: 'Sees the goals, but can’t change them' }).click();
  await expect.poll(() => server.limits.g_1?.agents).toEqual({ read: true, write: false });
  await dialog.getByRole('tab', { name: 'People' }).click();
  await dialog.locator('#people-sign-in').click();
  await expect(page.getByRole('dialog', { name: 'Sign in' })).toBeVisible();
});
