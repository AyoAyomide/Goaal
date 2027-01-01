// What someone may do in the workspace of another person: read, write, both, or nothing anymore. The owner can change it
// while the page is open.
import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { at, copies, fakeGoal, FakeServer, KIM, openOverview, SAM, tabs, tool } from './places-service.ts';
import type { FakePlace } from './places-service.ts';

test.use({ serviceWorkers: 'block' });

let server: FakeServer;
let team: FakePlace;
const sam = () => team.members.find(({ id }) => id === SAM)!;

test.beforeEach(async ({ context, baseURL }, { title }) => {
  server = new FakeServer();
  server.change(server.draftsOf(), { tabs: [fakeGoal('My draft')] });
  const first = fakeGoal('Team goal', 'folder_1');
  first.tree.children = [{ id: 'node_child', title: 'A task', notes: '- [ ] Step', children: [], shortId: `${first.tree.shortId}12` }];
  team = server.add('w_team', 'Team', [first, fakeGoal('Second goal')], {
    owner: KIM, ownerName: 'Kim', folders: [{ id: 'folder_1', name: 'Work' }],
    members: [{ id: SAM, name: 'Sam', read: !title.includes('only write'), write: !title.includes('only read') }],
  });
  await server.open(context, baseURL!);
});
// A page asks for news every ten seconds, and when someone comes back to it.
const comeBack = (page: Page) => page.evaluate(() => window.dispatchEvent(new Event('focus')));
// The first goal is in a folder, so the row has only that one.
const isLoaded = (page: Page) => expect(tabs(page)).toHaveText(['Team goal']);

test('with only read nothing can be changed', async ({ page }) => {
  await page.goto(at('w_team'));
  await isLoaded(page);
  await expect(page.locator('#only-look')).toContainText('You can look, but not change');
  const before = JSON.stringify(team.workspace);
  for (const attribute of ['data-close-tab', 'data-node-add', 'data-node-attach', 'data-node-delete', 'data-node-deadline', 'id="btn-templates"']) await expect(page.locator(`[${attribute}]`)).toHaveCount(0);
  await expect(page.locator('#btn-undo')).toBeDisabled();
  await page.locator('#workspace-menu summary').click();
  for (const id of ['btn-share', 'btn-join-share', 'btn-import', 'btn-edit-deadline']) await expect(page.locator(`#${id}`)).toHaveCount(0);
  await expect(page.locator('#btn-export')).toBeVisible();
  await page.keyboard.press('Escape');
  await openOverview(page);
  await expect(page.locator('[data-open-folder], [data-open-goal]')).toHaveText(['Work', 'Second goal']);
  for (const selector of ['[data-goal-menu]', '[data-folder-menu]', '#btn-new-folder', '#overview-new-goal', '[draggable="true"]']) await expect(page.locator(selector)).toHaveCount(0);
  await page.locator('[data-open-folder]').click();
  await page.locator('[data-open-goal]').click();
  await expect(page.locator('#overview')).toHaveCount(0);

  // A task opens, but its fields are locked.
  await page.locator('[data-node-title="node_child"]').click();
  await expect(page.locator('[data-node-title-input="node_child"]')).toHaveAttribute('readonly', '');
  await expect(page.locator('[data-note-check]')).toBeDisabled();
  await page.locator('[data-notes-preview]').click();
  await expect(page.locator('[data-notes-input]')).toHaveCount(0);
  await expect(page.locator('[data-assign]')).toBeDisabled();
  await page.locator('[data-task-tab="rules"]').click();
  await expect(page.locator('[data-rule-input]')).toHaveCount(0);
  await page.locator('[data-task-tab="attachments"]').click();
  await expect(page.locator('.attachment-add')).toHaveCount(0);

  // Neither with keys, nor by double-click, nor for an agent in the page.
  await page.keyboard.press('Escape');
  await page.keyboard.press('ControlOrMeta+z');
  await tabs(page).first().dblclick();
  await expect(page.locator('[data-tab-rename]')).toHaveCount(0);
  await tabs(page).first().press('Alt+Shift+ArrowRight');
  await expect(page.locator('[data-node-toggle]').first()).toBeDisabled();
  await expect(tool(page, 'create_goal', { title: 'No' })).rejects.toThrow(/can look, but not change/);

  // Closing a branch is only for this page.
  await page.locator('[data-node-collapse]').click();
  await expect(page.locator('[data-node-title="node_child"]')).toHaveCount(0);
  await page.waitForTimeout(2500);
  await expect(page.locator('[data-node-title="node_child"]')).toHaveCount(0);
  expect(JSON.stringify(team.workspace)).toBe(before);
  expect(server.asked.filter(line => line.startsWith('PUT') || line.includes('/api/shares'))).toEqual([]);
});

test('a member with read and write can change goals, but not delete, move or share them', async ({ page }) => {
  await page.goto(at('w_team'));
  await isLoaded(page);
  await expect(page.locator('#only-look')).toHaveCount(0);
  await expect(page.locator('[data-close-tab]')).toHaveCount(0);
  await tool(page, 'rename_goal', { title: 'Team goal 2' });
  await expect.poll(() => server.titles(team)).toEqual(['Team goal 2', 'Second goal']);
  await openOverview(page);
  await page.locator('[data-goal-menu]').click();
  await expect(page.getByRole('menuitem', { name: 'Rename goal' })).toBeVisible();
  for (const name of ['Delete goal', 'Move to…']) await expect(page.getByRole('menuitem', { name })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await page.locator('[data-folder-menu]').click();
  await expect(page.getByRole('menuitem', { name: 'Rename folder' })).toBeVisible();
  await expect(page.getByRole('menuitem', { name: 'Delete folder' })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(tool(page, 'close_goal', { tabId: team.workspace.tabs[0]!.id })).rejects.toThrow(/Only the owner/);

  // Undoing a new goal would delete it. Nothing older is undone in its place.
  await tool(page, 'create_goal', { title: 'Mine' });
  await expect.poll(() => server.titles(team)).toContain('Mine');
  await page.locator('#btn-undo').click();
  await expect(page.getByText('Only the owner of this workspace can do that.')).toBeVisible();
  await expect(page.locator('#btn-undo')).toBeEnabled();
  await openOverview(page);
  await expect(page.locator('[data-open-goal]')).toHaveText(['Second goal', 'Mine']);
  expect(server.titles(team)).toEqual(['Team goal 2', 'Second goal', 'Mine']);
  await page.locator('#workspace-menu summary').click();
  await expect(page.locator('#btn-share')).toHaveCount(0);
  await page.locator('#btn-settings').click();
  await expect(page.locator('#btn-import-workspace')).toHaveCount(0);
  expect(server.asked.filter(line => line.includes('/api/shares'))).toEqual([]);
});

test('the page follows when the access changes, and gives back what was not saved', async ({ page }) => {
  await page.goto(at('w_team'));
  await isLoaded(page);
  await expect(page.locator('#save-status')).toHaveText('Saved');
  server.downFor = /\/api\/workspace$/;
  await tool(page, 'rename_goal', { title: 'Changed too late' });
  sam().write = false;
  server.downFor = null;
  const dialog = page.getByRole('dialog', { name: 'Some changes were not saved' });
  await expect(dialog).toContainText('You can’t change “Team” anymore');
  await expect(dialog.getByRole('listitem')).toHaveText(['Changed too late']);
  await expect(page.locator('#only-look')).toBeVisible();
  // The page shows what the server has.
  await isLoaded(page);
  expect(server.titles(team)).toEqual(['Team goal', 'Second goal']);

  // It is still there after a reload, and can't be closed by accident.
  await page.keyboard.press('Escape');
  await expect(dialog).toBeVisible();
  await page.reload();
  await expect(dialog).toBeVisible();
  const download = page.waitForEvent('download');
  await page.locator('#refused-download').click();
  expect((await download).suggestedFilename()).toBe('goaal-unsaved-goals.json');
  await page.locator('#refused-drop').click();
  await expect(dialog).toHaveCount(0);
  await page.reload();
  await isLoaded(page);
  await expect(dialog).toHaveCount(0);

  // And back.
  sam().write = true;
  await comeBack(page);
  await expect(page.locator('#only-look')).toHaveCount(0);
  await expect(page.locator('#btn-templates')).toBeVisible();
  await tool(page, 'rename_goal', { title: 'Allowed again' });
  await expect.poll(() => server.titles(team)[0]).toBe('Allowed again');
});

test('without read the goals go at once, also from this browser', async ({ page }) => {
  await page.goto(at('w_team'));
  await isLoaded(page);
  await page.evaluate(() => caches.open('goaal-images').then(cache => cache.put('/x', new Response('image'))));
  await page.locator('[data-node-title="node_child"]').click();
  sam().read = false;
  await comeBack(page);
  await expect(page.locator('#add-only')).toBeVisible();
  await expect(tabs(page)).toHaveCount(0);
  await expect(page.locator('body')).not.toContainText('Team goal');
  await expect.poll(async () => JSON.stringify(await page.evaluate(() => ({ ...localStorage })))).not.toContain('Team goal');
  await expect.poll(() => page.evaluate(() => caches.has('goaal-images'))).toBe(false);
  await page.waitForTimeout(2500);
  expect(server.titles(team)).toEqual(['Team goal', 'Second goal']);
  sam().read = true;
  await comeBack(page);
  await isLoaded(page);
  await expect(page.locator('#add-only')).toHaveCount(0);
});

test('with only write there is a form to add goals and tasks', async ({ page }) => {
  await page.goto(at('w_team'));
  await expect(page.locator('#add-only')).toContainText('You can add, but not look');
  await page.getByLabel('Title', { exact: true }).fill('A new goal');
  await page.keyboard.press('Enter');
  await expect(page.locator('#added li')).toHaveText(['Added the goal “A new goal”. Its ID: gl_new']);
  await expect(page.locator('#add-title')).toBeFocused();
  // Nothing is saved here, so nothing says so.
  await expect(page.locator('#sync-icon')).toHaveCount(0);
  await page.getByRole('radio', { name: 'A task' }).check();
  await page.locator('#add-title').fill('A new task');
  await expect(page.locator('#add-submit')).toBeDisabled();
  await page.locator('#add-parent').fill('gl_nope');
  await page.locator('#add-submit').click();
  await expect(page.locator('#add-only').getByRole('alert')).toContainText('There is no task with that ID');
  await expect(page.locator('#add-title')).toHaveValue('A new task');
  await page.locator('#add-parent').fill('#gl_xnc');
  await page.locator('#add-submit').click();
  await expect(page.locator('#added li').first()).toHaveText('Added the task “A new task”. Its ID: gl_xnc34');
  expect(server.calls).toEqual([
    { place: 'w_team', name: 'create_goal', input: { title: 'A new goal' } },
    { place: 'w_team', name: 'add_task', input: { parentId: 'gl_nope', title: 'A new task' } },
    { place: 'w_team', name: 'add_task', input: { parentId: 'gl_xnc', title: 'A new task' } },
  ]);
  expect(server.asked.filter(line => line.startsWith('PUT'))).toEqual([]);
  await expect(page.locator('#btn-templates')).toHaveCount(0);
  // The IDs show nowhere else, so they stay when the overview opens, with what was half typed.
  await page.locator('#add-title').fill('Half ty');
  await openOverview(page);
  await expect(page.locator('#overview #added li')).toHaveCount(2);
  await expect(page.locator('#overview #add-title')).toHaveValue('Half ty');
});

test('someone who was removed goes to Drafts, with what was not saved', async ({ page }) => {
  await page.goto(at('w_team'));
  await isLoaded(page);
  await expect(page.locator('#save-status')).toHaveText('Saved');
  server.downFor = /\/api\/workspace$/;
  await tool(page, 'rename_goal', { title: 'Too late' });
  team.members = team.members.filter(({ id }) => id !== SAM);
  server.downFor = null;
  await expect(page.locator('#app-notice')).toContainText('You are not in “Team” anymore');
  await expect(tabs(page)).toHaveText(['My draft']);
  const dialog = page.getByRole('dialog', { name: 'Some changes were not saved' });
  await expect(dialog).toContainText('Too late');
  expect(Object.keys(await copies(page)).some(key => key.includes('w_team'))).toBe(false);
  expect(server.titles(server.draftsOf())).toEqual(['My draft']);
  await page.locator('#refused-drop').click();
  await page.locator('#modal-confirm').click();
  await expect(dialog).toHaveCount(0);
  await openOverview(page);
  await expect(page.locator('#places a')).toHaveCount(1);
});

test('changes that wait for a workspace you were removed from come back to you, not into Drafts', async ({ page }) => {
  await page.goto(at('w_team'));
  await isLoaded(page);
  await expect(page.locator('#save-status')).toHaveText('Saved');
  server.down = true;
  await tool(page, 'rename_goal', { title: 'Waiting' });
  await page.goto(at());
  team.members = team.members.filter(({ id }) => id !== SAM);
  server.down = false;
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect(page.getByRole('dialog', { name: 'Some changes were not saved' })).toContainText('Waiting');
  await expect(tabs(page)).toHaveText(['My draft']);
  expect(server.titles(server.draftsOf())).toEqual(['My draft']);
});
