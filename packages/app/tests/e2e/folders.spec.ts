import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { at, fakeGoal, FakeServer, tabs } from './places-service.ts';
import type { FakePlace } from './places-service.ts';

// Goaal on a computer has no folders of its own yet. When they are there, it must never lose them.
test('the page keeps folders when it saves, undoes, exports and imports', async ({ page }) => {
  // As the server gives them, so that the page has nothing to add.
  const codes: Record<string, object> = { a: { code: 'xnc', shortId: 'gl_xnc' }, b: { code: 'gyn', shortId: 'gl_gyn' } };
  const goal = (id: string, folderId?: string) => ({ id: `tab_${id}`, tree: { id: `node_${id}`, title: `Goal ${id}`, children: [], ...codes[id] }, ...(folderId ? { folderId } : {}) });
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
  await expect.poll(() => page.evaluate(() => localStorage.getItem('goal_organogram_file_sync_v1')?.match(/folderId/g)?.length)).toBe(2);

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
  const folder = (page: Page, name: string) => page.locator('.goal-folder', { hasText: name });
  const toggle = (page: Page, name: string) => folder(page, name).locator('[data-toggle-folder]');
  const goal = (page: Page, title: string) => tabs(page).filter({ hasText: title });
  async function withFolders(page: Page): Promise<void> {
    const [one, two, three] = team.workspace.tabs;
    server.change(team, { folders: [{ id: 'folder_a', name: 'Alpha' }, { id: 'folder_b', name: 'Beta' }], tabs: [{ ...one!, folderId: 'folder_a' }, two!, three!] });
    await page.goto(at('w_team'));
    await expect(tabs(page)).toHaveText(['One', 'Two', 'Three']);
    await expect(page.locator('#save-status')).toHaveText('Saved');
  }

  test('without folders the goals look as before, and Drafts have nothing about folders', async ({ page }) => {
    await page.goto(at('w_team'));
    await expect(tabs(page)).toHaveCount(3);
    await expect(page.locator('#tabs-container')).toHaveAttribute('role', 'tablist');
    await expect(page.locator('.goal-folder')).toHaveCount(0);
    await page.goto(at());
    await expect(tabs(page)).toHaveText(['My draft']);
    await page.locator('#workspace-menu summary').click();
    await expect(page.locator('#btn-new-folder')).toHaveCount(0);
    await page.keyboard.press('Escape');
    await page.locator('[data-goal-menu]').click();
    await expect(page.getByRole('menuitem', { name: 'Rename goal' })).toBeVisible();
    await expect(page.getByRole('menuitem', { name: 'New folder…' })).toHaveCount(0);
  });

  test('make, rename, reorder and close folders', async ({ page }) => {
    await page.goto(at('w_team'));
    await expect(tabs(page)).toHaveCount(3);
    for (const name of ['Alpha', 'Beta']) {
      await page.locator('#workspace-menu summary').click();
      await page.locator('#btn-new-folder').click();
      await page.getByLabel('Name of the folder').fill(name);
      await page.keyboard.press('Enter');
      await expect(folder(page, name)).toBeVisible();
    }
    await expect.poll(shape).toEqual({ folders: ['Alpha', 'Beta'], goals: ['One: -', 'Three: -', 'Two: -'] });
    await folder(page, 'Alpha').locator('[data-folder-menu]').click();
    await page.getByRole('menuitem', { name: 'Rename folder' }).click();
    await page.getByLabel('Name of the folder').fill('Gamma');
    await page.keyboard.press('Enter');
    await expect.poll(() => shape().folders).toEqual(['Gamma', 'Beta']);
    // With the menu, with keys, and by dragging.
    await folder(page, 'Gamma').locator('[data-folder-menu]').click();
    await expect(page.getByRole('menuitem', { name: 'Move to the left' })).toHaveAttribute('aria-disabled', 'true');
    await page.getByRole('menuitem', { name: 'Move to the right' }).click();
    await expect.poll(() => shape().folders).toEqual(['Beta', 'Gamma']);
    await toggle(page, 'Gamma').press('Alt+Shift+ArrowLeft');
    await expect.poll(() => shape().folders).toEqual(['Gamma', 'Beta']);
    await expect(toggle(page, 'Gamma')).toBeFocused();
    await folder(page, 'Beta').dragTo(folder(page, 'Gamma'), { targetPosition: { x: 5, y: 15 } });
    await expect.poll(() => shape().folders).toEqual(['Beta', 'Gamma']);
  });

  test('closing a folder hides its goals on this device', async ({ page }) => {
    await withFolders(page);
    await expect(toggle(page, 'Alpha')).toHaveAccessibleName('Folder Alpha, goals: 1');
    await toggle(page, 'Alpha').press('Enter');
    await expect(toggle(page, 'Alpha')).toHaveAttribute('aria-expanded', 'false');
    await expect(tabs(page)).toHaveText(['Two', 'Three']);
    await page.reload();
    await expect(tabs(page)).toHaveText(['Two', 'Three']);
    await toggle(page, 'Alpha').click();
    await expect(tabs(page)).toHaveText(['One', 'Two', 'Three']);
  });

  test('put a goal in a folder and out of it, with the menu and by dragging, and undo that', async ({ page }) => {
    await withFolders(page);
    // The keyboard: the menu key on a goal.
    await goal(page, 'Two').click();
    await page.locator('[data-goal-menu]').focus();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('menuitem', { name: 'No folder' })).toHaveAttribute('aria-current', 'true');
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
    await expect(tabs(page)).toHaveText(['One', 'Three', 'Two']);

    // Out again, although there is no goal without a folder to drop it on.
    await goal(page, 'Three').hover();
    await page.mouse.down();
    const box = (await folder(page, 'Alpha').boundingBox())!;
    await page.mouse.move(box.x + 10, box.y + 10, { steps: 5 });
    await page.locator('[data-drop-out]').hover();
    await page.mouse.up();
    await expect.poll(() => shape().goals).toEqual(['One: Alpha', 'Three: -', 'Two: Beta']);
    await expect(page.locator('[data-drop-out]')).toHaveCount(0);

    // A new folder with the goal in it.
    await goal(page, 'Three').click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'New folder…' }).click();
    await page.getByLabel('Name of the folder').fill('Later');
    await page.keyboard.press('Enter');
    await expect.poll(shape).toEqual({ folders: ['Alpha', 'Beta', 'Later'], goals: ['One: Alpha', 'Three: Later', 'Two: Beta'] });
  });

  test('deleting a folder deletes its goals, and undo brings both back', async ({ page }) => {
    await withFolders(page);
    await folder(page, 'Alpha').locator('[data-folder-menu]').click();
    await page.getByRole('menuitem', { name: 'Delete folder' }).click();
    await expect(page.locator('.app-confirm')).toContainText('Goals in this folder: 1');
    await page.locator('#modal-cancel').click();
    await expect(tabs(page)).toHaveCount(3);
    await folder(page, 'Alpha').locator('[data-folder-menu]').click();
    await page.getByRole('menuitem', { name: 'Delete folder' }).click();
    await page.locator('#modal-confirm').click();
    await expect(tabs(page)).toHaveText(['Two', 'Three']);
    await expect.poll(shape).toEqual({ folders: ['Beta'], goals: ['Three: -', 'Two: -'] });
    await page.locator('#btn-undo').click();
    await expect.poll(shape).toEqual({ folders: ['Alpha', 'Beta'], goals: ['One: Alpha', 'Three: -', 'Two: -'] });
  });

  test('search says in which folder a goal is', async ({ page }) => {
    await withFolders(page);
    await page.locator('#btn-search').click();
    await page.locator('#search-input').fill('One');
    await expect(page.locator('[data-search-result]').first()).toContainText('Alpha › One');
  });

  test('on a small phone, by touch', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 600 });
    await withFolders(page);
    await goal(page, 'Two').click();
    await page.locator('[data-goal-menu]').click();
    const item = page.getByRole('menuitem', { name: 'Beta' });
    // A menu needs a background, or the goals show through.
    await expect(page.locator('.goal-menu')).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
    const box = (await item.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(320);
    await item.click();
    await expect.poll(() => shape().goals).toContain('Two: Beta');
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  });
});
