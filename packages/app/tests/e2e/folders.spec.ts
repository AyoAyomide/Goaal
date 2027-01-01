import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { at, fakeGoal, FakeServer, openOverview, tabs } from './places-service.ts';
import type { FakePlace } from './places-service.ts';

// Goaal on a computer has no folders of its own yet. When they are there, it must never lose them.
test('the page keeps folders when it saves, undoes, exports and imports', async ({ page }) => {
  // As the server gives them, so that the page has nothing to add.
  const codes: Record<string, object> = { a: { code: 'xnc', shortId: 'gl_xnc' }, b: { code: 'gyn', shortId: 'gl_gyn' } };
  const goal = (id: string, folderId?: string) => ({ id: `tab_${id}`, tree: { id: `node_${id}`, title: `Goal ${id}`, children: [], ...codes[id] }, ...(folderId ? { folderId } : {}) });
  // These answers are made up, so the server has no news about them: without a socket, the page asks on a timer.
  await page.routeWebSocket(/\/api\/news$/, socket => { void socket.close(); });
  let saved: any = { revision: 1, workspace: { tabs: [goal('a', 'folder_1'), goal('b')], folders: [{ id: 'folder_1', name: 'Work' }] } };
  const hints: any[] = [];
  await page.route('**/api/workspace*', route => {
    if (route.request().method() === 'PUT') {
      const { workspace, changes } = route.request().postDataJSON();
      hints.push(changes);
      saved = { revision: saved.revision + 1, workspace };
    }
    return route.fulfill({ json: saved });
  });
  const shape = () => ({ goals: saved.workspace.tabs.map((tab: any) => [tab.tree.title, tab.folderId ?? null]), folders: saved.workspace.folders?.map((folder: any) => folder.name) });
  const tabs = page.locator('#tabs-container [role="tab"]');

  await page.goto('/');
  await expect(tabs).toHaveCount(2);
  await page.evaluate(() => window.GoalOrganogramAgent.callTool('create_goal', { title: 'New' }));
  await expect.poll(shape).toEqual({ goals: [['Goal a', 'folder_1'], ['Goal b', null], ['New', null]], folders: ['Work'] });
  await page.locator('#btn-undo').click();
  await expect.poll(shape).toEqual({ goals: [['Goal a', 'folder_1'], ['Goal b', null]], folders: ['Work'] });
  expect(hints.every(changes => !changes.folders && !changes.goals.includes('tab_a')), JSON.stringify(hints)).toBe(true);

  // Someone else puts a goal in the folder.
  saved = { revision: saved.revision + 1, workspace: { ...saved.workspace, tabs: saved.workspace.tabs.map((tab: any) => ({ ...tab, folderId: 'folder_1' })) } };
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('goal_organogram_file_sync_v1') ?? '{}').local?.tabs.map((tab: any) => tab.folderId))).toEqual(['folder_1', 'folder_1']);

  await page.locator('#workspace-menu summary').click();
  await page.locator('#btn-settings').click();
  const download = page.waitForEvent('download');
  await page.locator('#btn-export-workspace').click();
  const file = await (await download).path();
  const { workspace } = JSON.parse(await readFile(file, 'utf8'));
  expect(workspace.folders).toEqual([{ id: 'folder_1', name: 'Work' }]);
  expect(workspace.tabs.map((tab: any) => tab.folderId)).toEqual(['folder_1', 'folder_1']);

  // The folders in the file replace the others.
  const other = { ...workspace, folders: [{ id: 'folder_9', name: 'From a file' }], tabs: [goal('x', 'folder_9'), goal('y', 'gone')] };
  await page.locator('#input-import-workspace').setInputFiles({ name: 'backup.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({ version: 2, workspace: other })) });
  await page.getByRole('button', { name: 'Replace all goals' }).click();
  await expect.poll(shape).toEqual({ goals: [['Goal x', 'folder_9'], ['Goal y', null]], folders: ['From a file'] });
});

test.describe('folders in a workspace', () => {
  test.use({ serviceWorkers: 'block' });
  let server: FakeServer;
  let team: FakePlace;
  test.beforeEach(async ({ context, baseURL }) => {
    server = new FakeServer();
    server.change(server.draftsOf(), { tabs: [fakeGoal('My draft')] });
    team = server.add('w_team', 'Team', [fakeGoal('One'), fakeGoal('Two'), fakeGoal('Three')]);
    await server.open(context, baseURL!);
  });
  const shape = () => ({
    folders: team.workspace.folders!.map(({ name }) => name),
    goals: team.workspace.tabs.map(({ tree, folderId }) => `${tree.title}: ${team.workspace.folders!.find(({ id }) => id === folderId)?.name ?? '-'}`).sort(),
  });
  const folder = (page: Page, name: string) => page.locator('[data-folder]', { hasText: name });
  const goal = (page: Page, title: string) => page.locator('[data-goal]', { hasText: title });
  const goals = (page: Page) => page.locator('[data-open-goal]');
  const inMenu = (page: Page, name: string) => page.getByRole('menuitem', { name, exact: true });
  async function withFolders(page: Page): Promise<void> {
    const [one, two, three] = team.workspace.tabs;
    server.change(team, { folders: [{ id: 'folder_a', name: 'Alpha' }, { id: 'folder_b', name: 'Beta' }], tabs: [{ ...one!, folderId: 'folder_a' }, two!, three!] });
    await page.goto(at('w_team'));
    await expect(page.locator('#save-status')).toHaveText('Saved');
    await openOverview(page);
    await expect(page.locator('[data-open-folder]')).toHaveText(['Alpha', 'Beta']);
    await expect(goals(page)).toHaveText(['Two', 'Three']);
  }

  test('Drafts and the row of goals have nothing about folders', async ({ page }) => {
    await page.goto(at('w_team'));
    await expect(tabs(page)).toHaveCount(3);
    await page.goto(at());
    await expect(tabs(page)).toHaveText(['My draft']);
    await openOverview(page);
    await expect(goals(page)).toHaveText(['My draft']);
    await expect(page.locator('#btn-new-folder')).toHaveCount(0);
    await page.locator('[data-goal-menu]').click();
    await expect(inMenu(page, 'Rename goal')).toBeVisible();
    await expect(inMenu(page, 'New folder…')).toHaveCount(0);
  });

  test('open a folder, a goal in it, and go back, as in a file manager', async ({ page }) => {
    await withFolders(page);
    await expect(folder(page, 'Alpha').locator('.folder-count')).toHaveText('1');
    // The page has no row of goals of its own: the cards are enough.
    await expect(tabs(page).first()).toBeHidden();
    await expect(folder(page, 'Alpha').getByRole('button', { name: 'Folder Alpha, goals: 1' })).toBeVisible();
    // The whole card opens it.
    await folder(page, 'Alpha').click({ position: { x: 12, y: 12 } });
    await expect(page.locator('#overview-title')).toHaveText('Alpha');
    await expect(page.locator('#overview-title')).toBeFocused();
    await expect(goals(page)).toHaveText(['One']);
    await page.reload();
    await expect(page.locator('#overview-title')).toHaveText('Alpha');
    await goals(page).click();

    // The row has the goals next to it, and the name of the workspace alone.
    await expect(page.locator('#overview')).toHaveCount(0);
    await expect(tabs(page)).toHaveText(['One']);
    await expect(page.locator('.place-path')).toHaveText('Team');
    await openOverview(page);
    await expect(page.locator('#overview-title')).toHaveText('Team');
    await folder(page, 'Alpha').click();
    await page.locator('#overview-up').click();
    await expect(page.locator('#overview-title')).toHaveText('Team');
    await goals(page).first().click();
    await expect(tabs(page)).toHaveText(['Two', 'Three']);

    // A task that someone looks for opens, wherever it is.
    await openOverview(page);
    await page.locator('#btn-search').click();
    await page.locator('#search-input').fill('One');
    await expect(page.locator('[data-search-result]').first()).toContainText('Alpha › One');
    await page.locator('[data-search-result]').first().click();
    await expect(page.locator('#overview')).toHaveCount(0);
    await expect(tabs(page)).toHaveText(['One']);
  });

  test('a new goal goes in the folder that is open', async ({ page }) => {
    await withFolders(page);
    await folder(page, 'Beta').click();
    await expect(page.locator('#empty-place')).toContainText('This folder is empty');
    await page.locator('#empty-new-goal').click();
    await page.getByRole('button', { name: /Blank Goal/ }).click();
    await expect(page.locator('#overview')).toHaveCount(0);
    await expect.poll(() => shape().goals.filter(line => line.endsWith(': Beta'))).toHaveLength(1);
  });

  test('make, rename and reorder folders', async ({ page }) => {
    await page.goto(at('w_team'));
    await expect(tabs(page)).toHaveCount(3);
    await openOverview(page);
    for (const name of ['Alpha', 'Beta']) {
      await page.locator('#btn-new-folder').click();
      await page.getByLabel('Name of the folder').fill(name);
      await page.keyboard.press('Enter');
      await expect(folder(page, name)).toBeVisible();
    }
    await expect.poll(shape).toEqual({ folders: ['Alpha', 'Beta'], goals: ['One: -', 'Three: -', 'Two: -'] });
    await folder(page, 'Alpha').locator('[data-folder-menu]').click();
    await inMenu(page, 'Rename folder').click();
    await page.getByLabel('Name of the folder').fill('Gamma');
    await page.keyboard.press('Enter');
    await expect.poll(() => shape().folders).toEqual(['Gamma', 'Beta']);
    // With the menu, and by dragging.
    await folder(page, 'Gamma').locator('[data-folder-menu]').click();
    await expect(inMenu(page, 'Move to the left')).toHaveAttribute('aria-disabled', 'true');
    await inMenu(page, 'Move to the right').click();
    await expect.poll(() => shape().folders).toEqual(['Beta', 'Gamma']);
    await folder(page, 'Gamma').dragTo(folder(page, 'Beta'), { targetPosition: { x: 8, y: 20 } });
    await expect.poll(() => shape().folders).toEqual(['Gamma', 'Beta']);
  });

  test('rename a goal on its card', async ({ page }) => {
    await withFolders(page);
    for (const key of ['Enter', 'Escape']) {
      await goal(page, 'Two').locator('[data-goal-menu]').click();
      await inMenu(page, 'Rename goal').click();
      await expect(page.getByRole('textbox', { name: 'Rename goal' })).toBeFocused();
      await page.getByRole('textbox', { name: 'Rename goal' }).fill(key === 'Enter' ? 'Two again' : 'Not this');
      await page.keyboard.press(key);
      await expect(goals(page)).toHaveText(['Two again', 'Three']);
      await expect(goals(page).first()).toBeFocused();
      await expect(page.locator('#overview')).toBeVisible();
    }
    await expect.poll(() => shape().goals).toContain('Two again: -');
  });

  test('put a goal in a folder and out of it, with the menu and by dragging, and undo that', async ({ page }) => {
    await withFolders(page);
    // The keyboard: Escape closes only the menu.
    const menuOfTwo = goal(page, 'Two').locator('[data-goal-menu]');
    await menuOfTwo.focus();
    await page.keyboard.press('Enter');
    await expect(inMenu(page, 'No folder')).toHaveAttribute('aria-current', 'true');
    await page.keyboard.press('Escape');
    await expect(inMenu(page, 'No folder')).toHaveCount(0);
    await expect(page.locator('#overview')).toBeVisible();
    await expect(menuOfTwo).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(inMenu(page, 'No folder')).toBeVisible();
    // Rename, no folder, Alpha, Beta.
    for (let step = 0; step < 4; step++) await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    await expect.poll(() => shape().goals).toEqual(['One: Alpha', 'Three: -', 'Two: Beta']);
    await page.locator('#btn-undo').click();
    await expect.poll(() => shape().goals).toEqual(['One: Alpha', 'Three: -', 'Two: -']);
    await page.locator('#btn-redo').click();
    await expect.poll(() => shape().goals).toEqual(['One: Alpha', 'Three: -', 'Two: Beta']);

    await goal(page, 'Three').dragTo(folder(page, 'Alpha'));
    await expect.poll(() => shape().goals).toEqual(['One: Alpha', 'Three: Alpha', 'Two: Beta']);
    await expect(goals(page)).toHaveCount(0);
    await folder(page, 'Alpha').click();
    await expect(goals(page)).toHaveText(['One', 'Three']);
    await goal(page, 'Three').dragTo(goal(page, 'One'), { targetPosition: { x: 8, y: 20 } });
    await expect(goals(page)).toHaveText(['Three', 'One']);

    // Out again, onto the name of the workspace.
    await goal(page, 'Three').dragTo(page.locator('#overview-up'));
    await expect.poll(() => shape().goals).toEqual(['One: Alpha', 'Three: -', 'Two: Beta']);
    await page.locator('#overview-up').click();

    // A new folder with the goal in it.
    await goal(page, 'Three').click({ button: 'right' });
    await inMenu(page, 'New folder…').click();
    await page.getByLabel('Name of the folder').fill('Later');
    await page.keyboard.press('Enter');
    await expect.poll(shape).toEqual({ folders: ['Alpha', 'Beta', 'Later'], goals: ['One: Alpha', 'Three: Later', 'Two: Beta'] });
  });

  test('deleting a folder deletes its goals, and undo brings both back', async ({ page }) => {
    await withFolders(page);
    await folder(page, 'Alpha').locator('[data-folder-menu]').click();
    await inMenu(page, 'Delete folder').click();
    await expect(page.locator('.app-confirm')).toContainText('Goals in this folder: 1');
    await page.locator('#modal-cancel').click();
    await expect(folder(page, 'Alpha')).toBeVisible();
    // Also from inside. What is left of the workspace shows then.
    await folder(page, 'Alpha').click();
    await page.locator('#overview [data-folder-menu]').click();
    await inMenu(page, 'Delete folder').click();
    await page.locator('#modal-confirm').click();
    await expect(page.locator('#overview-title')).toHaveText('Team');
    await expect(goals(page)).toHaveText(['Two', 'Three']);
    await expect.poll(shape).toEqual({ folders: ['Beta'], goals: ['Three: -', 'Two: -'] });
    await page.locator('#btn-undo').click();
    await expect.poll(shape).toEqual({ folders: ['Alpha', 'Beta'], goals: ['One: Alpha', 'Three: -', 'Two: -'] });
  });

  test('on a small phone, by touch', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 600 });
    await withFolders(page);
    await goal(page, 'Two').locator('[data-goal-menu]').click();
    const item = inMenu(page, 'Beta');
    // A menu needs a background, or the goals show through.
    await expect(page.locator('.goal-menu')).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
    const box = (await item.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(320);
    await item.click();
    await expect.poll(() => shape().goals).toContain('Two: Beta');
    await folder(page, 'Beta').click();
    await goals(page).click();
    await expect(page.locator('#btn-places')).toBeVisible();
    await expect(page.locator('#btn-templates')).toBeInViewport();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  });
});
