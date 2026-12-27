import { test, expect, type Page } from '@playwright/test';
import { createWorkspaceRepository } from '../../../core/src/models/workspace-repository.ts';
import { TEST_DATA } from './test-data.ts';

const repository = createWorkspaceRepository(TEST_DATA);
const saved = (page: Page) => expect(page.locator('#save-status')).toHaveText('Saved to file');
async function openHistory(page: Page) {
  await page.getByLabel('More options', { exact: true }).click();
  await page.getByRole('button', { name: 'Goal history' }).click();
  const dialog = page.getByRole('dialog', { name: 'Goal history' });
  await expect(dialog).toBeVisible();
  return dialog;
}

test('preview, cancel, restore a whole tree, undo and restore again after a reload', async ({ page }) => {
  await page.goto('/');
  await saved(page);
  await page.evaluate(() => window.GoalOrganogramAgent.execCLI('goaal goal create "Unaffected goal"'));
  await page.evaluate(() => window.GoalOrganogramAgent.execCLI('goaal goal create "Before release"'));
  await page.evaluate(() => window.GoalOrganogramAgent.execCLI('goaal task add "Launch plan"'));
  const parentId = await page.locator('[data-node-card]', { hasText: 'Launch plan' }).getAttribute('data-node-card');
  await page.evaluate(parentId => window.GoalOrganogramAgent.callTool('add_task', { title: 'Nested checklist', parentId }), parentId!);
  await saved(page);
  const before = (await repository.read()).workspace!;
  const goalId = await page.getByRole('tab', { selected: true }).getAttribute('data-select-tab');
  const goal = before.tabs.find(t => t.id === goalId)!;
  const others = before.tabs.filter(tab => tab.id !== goal.id);
  const dialog = await openHistory(page);
  await expect(dialog).toContainText('No earlier versions yet');
  await page.keyboard.press('Escape');
  await page.evaluate(id => window.GoalOrganogramAgent.callTool('delete_node', { nodeId: id }), parentId!);
  await page.evaluate(() => window.GoalOrganogramAgent.callTool('rename_goal', { title: 'After release' }));
  await page.evaluate(() => window.GoalOrganogramAgent.execCLI('goaal task add "New task"'));
  await saved(page);
  const after = (await repository.read()).workspace!.tabs.find(t => t.id === goal.id)!;
  await page.reload();
  await saved(page);
  await openHistory(page);
  await expect(dialog).toContainText('Bring back');
  await expect(dialog).toContainText('Remove');
  await expect(dialog).toContainText('New task');
  await dialog.getByRole('button', { name: 'Goal tree' }).click();
  await expect(dialog).toContainText('Nested checklist');
  const restore = dialog.getByRole('button', { name: 'Restore version' });
  await restore.click();
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(dialog).toBeVisible();
  expect((await repository.read()).workspace!.tabs.find(t => t.id === goal.id)).toEqual(after);
  await restore.click();
  await page.getByRole('button', { name: 'Restore goal', exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(page.locator('#nodes-layer')).toContainText('Nested checklist');
  const restored = (await repository.read()).workspace!;
  // Everything is back, with the same IDs. Only the count of numbers given out goes on.
  expect(restored.tabs.find(tab => tab.id === goal.id)).toEqual({ ...goal, tree: { ...goal.tree, lastNumber: 3 } });
  expect(restored.tabs.filter(tab => tab.id !== goal.id)).toEqual(others);
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(page.locator('#nodes-layer')).toContainText('New task');
  await saved(page);
  await page.reload();
  await saved(page);
  await openHistory(page);
  await expect(dialog.getByRole('navigation').getByRole('button')).toHaveCount(3);
  await restore.click();
  await page.getByRole('button', { name: 'Restore goal', exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(page.locator('#nodes-layer')).toContainText('Nested checklist');
});

test('a stale preview cannot overwrite a new edit, including on a phone', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 667 });
  await page.goto('/');
  await saved(page);
  await page.evaluate(() => window.GoalOrganogramAgent.execCLI('goaal goal create "History on mobile"'));
  await saved(page);
  const goalId = await page.getByRole('tab', { selected: true }).getAttribute('data-select-tab');
  await page.evaluate(() => window.GoalOrganogramAgent.execCLI('goaal task add "First task"'));
  const dialog = await openHistory(page);
  const restore = dialog.getByRole('button', { name: 'Restore version' });
  await expect(restore).toBeEnabled();
  await expect(restore).toBeInViewport();
  await restore.click();
  await repository.update(ws => { ws.tabs.find(t => t.id === goalId)!.tree.notes = 'New edit'; });
  await page.getByRole('button', { name: 'Restore goal', exact: true }).click();
  await expect(dialog.getByRole('alert')).toContainText('Refresh');
  expect((await repository.read()).workspace!.tabs.find(t => t.id === goalId)!.tree.notes).toBe('New edit');
  await dialog.getByRole('button', { name: 'Refresh' }).click();
  await expect(dialog).toContainText('New edit');
});
