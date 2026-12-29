import { test, expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import { mergeWorkspace } from '../../../server/src/shared/merge.ts';
import type { Workspace } from '../../../server/src/shared/types.ts';
import { useGoals } from './program.ts';

const goals = useGoals();

// What the program has saved, not what the page shows.
const readDisk = () => goals().saved();

const saved = (page: Page) => expect(page.locator('#save-status')).toHaveText('Saved to file');
const cli = (page: Page, command: string) => page.evaluate(command => window.GoalOrganogramAgent.execCLI(command), command);

test('saves to the database and syncs goals, edits, and deletions between separate browsers', async ({ page, browser, request }) => {
  await page.goto('/');
  await saved(page);
  const title = `Shared goal ${Date.now()}`;
  await cli(page, `goaal goal create "${title}"`);
  await saved(page);
  const disk = (await readDisk());
  expect(disk.workspace.tabs.some(tab => tab.tree.title === title)).toBe(true);

  const other = await browser.newContext();
  const second = await other.newPage();
  await second.goto(test.info().project.use.baseURL!);
  await saved(second);
  await expect(second.locator('#tabs-container')).toContainText(title);
  const goal = disk.workspace.tabs.find(tab => tab.tree.title === title)!;
  await cli(second, `goaal goal switch ${goal.id}`);

  // Independent clients add children to the same goal before either next poll.
  await Promise.all([
    cli(page, 'goaal task add "Task from first device"'),
    cli(second, 'goaal task add "Task from second device"'),
  ]);
  for (const target of [page, second]) {
    await expect(target.locator('#nodes-layer')).toContainText('Task from first device', { timeout: 12000 });
    await expect(target.locator('#nodes-layer')).toContainText('Task from second device');
  }
  await saved(page);
  await saved(second);

  // Deletion must propagate instead of being resurrected by a stale client.
  const state: { workspace: Workspace } = await (await request.get('/api/workspace')).json();
  const task = state.workspace.tabs.find(tab => tab.id === goal.id)!.tree.children!.find(node => node.title === 'Task from first device')!;
  await cli(page, `goaal task delete ${task.id}`);
  await saved(page);
  await expect(second.locator('#nodes-layer')).not.toContainText('Task from first device', { timeout: 12000 });
  await second.reload();
  await saved(second);
  await expect(second.locator('#tabs-container')).toContainText(title);
  await other.close();
});

test('keeps offline edits through reload and sends them to the file after reconnecting', async ({ page, context, request }) => {
  await page.goto('/');
  await saved(page);
  await page.evaluate(() => navigator.serviceWorker.ready);
  const title = `Queued offline ${Date.now()}`;
  await context.setOffline(true);
  await cli(page, `goaal goal create "${title}"`);
  await expect(page.locator('#save-status')).toContainText('Offline');
  await expect(page.locator('#sync-icon')).toHaveAttribute('data-sync', 'offline');
  await page.reload();
  await expect(page.locator('#tabs-container')).toContainText(title);
  await context.setOffline(false);
  await saved(page);
  await expect(page.locator('#sync-icon')).toHaveCount(0);
  const disk: { workspace: Workspace } = await (await request.get('/api/workspace')).json();
  expect(disk.workspace.tabs.some(tab => tab.tree.title === title)).toBe(true);
});

test('shares saved goals with another tab in the same browser', async ({ page, context }) => {
  await page.goto('/');
  await saved(page);
  const second = await context.newPage();
  await second.goto('/');
  await saved(second);
  const title = `Another tab ${Date.now()}`;
  await cli(page, `goaal goal create "${title}"`);
  await expect(second.locator('#tabs-container')).toContainText(title, { timeout: 12000 });
  await saved(page);
  await second.close();
});

test('rejects stale, invalid, and cross-site writes without changing the file', async ({ request }) => {
  const before = await (await request.get('/api/workspace')).json();
  const stale = await request.put('/api/workspace', { data: { revision: before.revision - 1, workspace: before.workspace } });
  expect(stale.status()).toBe(409);
  const invalid = await request.put('/api/workspace', { data: { revision: before.revision, workspace: { tabs: [] } } });
  expect(invalid.status()).toBe(400);
  const crossSite = await request.put('/api/workspace', {
    headers: { Origin: 'https://example.com' },
    data: before,
  });
  expect(crossSite.status()).toBe(403);
  expect(await (await request.get('/api/workspace')).json()).toEqual(before);
});

test('merges independent changes without reviving deleted tasks', () => {
  const base = { tabs: [{ id: 'a', tree: { id: 'root', title: 'Goal', children: [{ id: 'one', title: 'Old task' }] } }] };
  const local = structuredClone(base);
  const remote = structuredClone(base);
  local.tabs[0].tree.children = [{ id: 'two', title: 'Local task' }];
  remote.tabs[0].tree.title = 'Renamed remotely';
  remote.tabs[0].tree.children.push({ id: 'three', title: 'Remote task' });
  const merged = mergeWorkspace(base, local, remote);
  expect(merged.tabs[0].tree.title).toBe('Renamed remotely');
  expect(merged.tabs[0].tree.children.map(node => node.id).sort()).toEqual(['three', 'two']);
});

test('a save that Goaal refuses is said in words, and goes away once it works', async ({ page }) => {
  await page.goto('/');
  await saved(page);
  let full = true;
  await page.route('**/api/workspace', route => full && route.request().method() === 'PUT' ? route.fulfill({ status: 500, json: { error: 'No space left' } }) : route.continue());
  await cli(page, `goaal goal create "Refused ${Date.now()}"`);
  const status = page.locator('#save-status');
  await expect(status).toContainText('Goaal could not save to your goals file.');
  await expect(status).toHaveAttribute('data-state', 'error');
  await expect(page.locator('#sync-icon')).toHaveCount(0);
  full = false;
  await saved(page);
});
