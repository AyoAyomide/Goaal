import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';

// A workspace with folders. There is no way to change them in the web app yet, but it must never lose them.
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
