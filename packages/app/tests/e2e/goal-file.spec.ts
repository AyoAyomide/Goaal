// One goal in a file, from the menu, and the whole workspace in a file, from Settings.
import { readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { test, expect } from '@playwright/test';
import type { Download, Page } from '@playwright/test';
import type { GoalNode, Workspace } from '../../../server/src/shared/types.ts';
import { useGoals } from './program.ts';
import { TEST_DATA } from './test-data.ts';

const goals = useGoals();
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a9XcAAAAASUVORK5CYII=', 'base64');
const saved = (page: Page) => expect(page.locator('#save-status')).toHaveText('Saved to file');
const command = (page: Page, text: string): Promise<unknown> => page.evaluate(line => window.GoalOrganogramAgent.execCLI(line), text);
const workspace = async (): Promise<Workspace> => (await goals().saved()).workspace;
const titles = async (): Promise<string[]> => (await workspace()).tabs.map(tab => tab.tree.title);
const json = (data: unknown) => ({ name: 'file.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(data)) });
const confirm = (page: Page, title: string) => page.getByRole('dialog', { name: title });

async function read<T>(download: Download): Promise<T> {
  const chunks: Buffer[] = [];
  for await (const chunk of await download.createReadStream()) chunks.push(chunk as Buffer);
  return JSON.parse(Buffer.concat(chunks).toString());
}
async function menu(page: Page, name: string): Promise<void> {
  await page.getByLabel('More options', { exact: true }).click();
  await page.locator('#workspace-menu').getByRole('button', { name, exact: true }).click();
}

test('one goal is exported alone, and imported next to the others with nothing lost', async ({ page }) => {
  await page.goto('/');
  await saved(page);
  await command(page, 'goaal goal create "Private diary"');
  await command(page, 'goaal goal create "Trip: Rome/Paris?"');
  await command(page, 'goaal task add "Pack"');
  const card = page.locator('[data-node-card]', { has: page.locator('[data-node-title]', { hasText: 'Pack' }) });
  const id = await card.getAttribute('data-node-card');
  await page.evaluate(nodeId => window.GoalOrganogramAgent.callTool('set_notes', { nodeId, notes: '- [x] Hat\n- [ ] Shoes' }), id!);
  const chooser = page.waitForEvent('filechooser');
  await card.locator('[data-node-attach]').click();
  await (await chooser).setFiles([{ name: 'pixel.png', mimeType: 'image/png', buffer: png }, { name: 'plan.md', mimeType: 'text/markdown', buffer: Buffer.from('# Plan\n') }]);
  await expect(card.locator('[data-attachment-id]')).toHaveCount(2);
  await saved(page);
  await page.keyboard.press('Escape');

  const downloading = page.waitForEvent('download');
  await menu(page, 'Export goal');
  const download = await downloading;
  expect(download.suggestedFilename()).toBe('Trip Rome Paris.json');
  const file = await read<GoalNode>(download);
  expect(file.title).toBe('Trip: Rome/Paris?');
  expect(JSON.stringify(file)).not.toContain('Private diary');
  expect(JSON.stringify(file)).not.toContain('"_');
  expect(file.children![0]!.attachments!.find(item => item.name === 'pixel.png')!.content).toBe(png.toString('base64'));

  const before = await workspace();
  await page.locator('#input-import').setInputFiles(json(file));
  await expect(page.locator('#toast')).toContainText('Goal imported');
  await saved(page);
  await expect.poll(async () => (await titles()).length).toBe(before.tabs.length + 1);
  const { tabs } = await workspace();
  expect(tabs.slice(0, -1)).toEqual(before.tabs);
  const [original, copy] = [before.tabs.at(-1)!.tree.children![0]!, tabs.at(-1)!.tree.children![0]!];
  expect(copy.id).not.toBe(original.id);
  expect(copy.notes).toBe(original.notes);
  const files = (task: GoalNode) => task.attachments!.map(({ name, sha256, content }) => ({ name, sha256, content }));
  expect(files(copy)).toEqual(files(original));
});

test('a whole workspace in Import goal changes nothing, and leads to Settings', async ({ page }) => {
  await page.goto('/');
  await saved(page);
  const before = await workspace();
  await page.locator('#input-import').setInputFiles(json({ version: 2, workspace: before }));
  const asked = confirm(page, 'This is a whole workspace');
  await expect(asked).toContainText('Settings');
  await asked.getByRole('button', { name: 'Open Settings' }).click();
  await expect(page.getByRole('dialog', { name: 'Settings' }).getByRole('button', { name: 'Import workspace' })).toBeVisible();
  expect(await workspace()).toEqual(before);

  await page.locator('#input-import').setInputFiles(json({ nothing: true }));
  const problem = confirm(page, 'Import failed');
  await expect(problem).toContainText('Your goals have not changed. Unrecognized JSON format');
  // Longer than a toast: it stays until it is closed.
  await page.waitForTimeout(3000);
  await expect(problem).toBeVisible();
  await expect(problem.getByRole('button')).toHaveText(['OK']);
  await problem.getByRole('button', { name: 'OK' }).click();
  await expect(problem).toBeHidden();
  await page.locator('#input-import').setInputFiles(json({ title: 'Broken', attachments: [{ id: 'x' }] }));
  await expect(problem).toContainText('Invalid imported attachments');
  expect(await workspace()).toEqual(before);
});

test('Settings exports the whole workspace, and asks before an import replaces it', async ({ page }) => {
  await page.goto('/');
  await saved(page);
  await command(page, 'goaal goal create "Kept until yes"');
  await saved(page);
  const before = await workspace();
  await menu(page, 'Settings');
  const settings = page.getByRole('dialog', { name: 'Settings' });
  const downloading = page.waitForEvent('download');
  await settings.getByRole('button', { name: 'Export workspace' }).click();
  const download = await downloading;
  expect(download.suggestedFilename()).toBe('goaal-workspace.json');
  const backup = await read<{ workspace: Workspace }>(download);
  expect(backup.workspace.tabs.map(tab => tab.tree.title)).toEqual(before.tabs.map(tab => tab.tree.title));

  // As `goaal export` writes it: without the camera of each goal.
  const other = { version: 2, workspace: { tabs: [{ id: 'tab_other', tree: { id: 'node_other', title: 'From a backup', completed: false, collapsed: false, children: [] } }] } };
  const input = page.locator('#input-import-workspace');
  const asked = confirm(page, 'Replace all your goals?');
  await input.setInputFiles(json(other));
  await expect(asked).toContainText(`(${before.tabs.length} goals)`);
  await expect(asked).toContainText('(1 goal)');
  await asked.getByRole('button', { name: 'Cancel' }).click();
  await expect(asked).toBeHidden();
  expect(await workspace()).toEqual(before);

  // One goal is never a reason to replace the others.
  await input.setInputFiles(json({ title: 'Only one goal', children: [] }));
  await confirm(page, 'This is one goal').getByRole('button', { name: 'Add goal' }).click();
  await expect(settings).toBeHidden();
  await expect.poll(titles).toEqual([...before.tabs.map(tab => tab.tree.title), 'Only one goal']);

  await menu(page, 'Settings');
  await input.setInputFiles(json(other));
  await asked.getByRole('button', { name: 'Replace all goals' }).click();
  await expect(settings).toBeHidden();
  await expect(page.locator('#toast')).toContainText('Workspace imported');
  await expect.poll(titles).toEqual(['From a backup']);
});

test.describe('without the copies of images that the app keeps for offline use', () => {
  test.use({ serviceWorkers: 'block' });

  test('a missing image is left out of the file and named, and one that is not here is not imported', async ({ page }) => {
    await page.goto('/');
    await saved(page);
    await command(page, 'goaal goal create "Lost image"');
    const card = page.locator('[data-node-card]', { has: page.locator('[data-node-title]', { hasText: 'Lost image' }) });
    const chooser = page.waitForEvent('filechooser');
    await card.locator('[data-node-attach]').click();
    // Not the same image as in other tests, because its file is removed.
    await (await chooser).setFiles([{ name: 'lost.png', mimeType: 'image/png', buffer: Buffer.concat([png, Buffer.from(String(Date.now()))]) }, { name: 'plan.md', mimeType: 'text/markdown', buffer: Buffer.from('# Plan\n') }]);
    await expect(card.locator('[data-attachment-id]')).toHaveCount(2);
    await saved(page);
    await page.keyboard.press('Escape');
    const whole = (await workspace()).tabs.find(tab => tab.tree.title === 'Lost image')!.tree;
    const { sha256 } = whole.attachments!.find(item => item.name === 'lost.png')!;
    const files = join(TEST_DATA, 'files');
    for (const folder of await readdir(files)) await rm(join(files, folder, sha256!), { force: true });
    // With a route, Playwright turns the browser's own cache off.
    await page.route('**/api/attachments/**', route => route.continue());

    const downloading = page.waitForEvent('download');
    await menu(page, 'Export goal');
    const file = await read<GoalNode & { missingImages: string[] }>(await downloading);
    await expect(page.locator('#toast')).toContainText('without missing files: lost.png');
    expect(file.missingImages).toEqual(['lost.png']);
    expect(file.attachments!.map(item => item.name)).toEqual(['plan.md']);

    // As older versions wrote it: with the record of the image.
    await page.locator('#input-import').setInputFiles(json({ ...whole, title: 'From an old file' }));
    await expect(page.locator('#toast')).toContainText('Goal imported, but without images that are not in the file: lost.png');
    await expect.poll(titles).toContain('From an old file');
    await saved(page);
    expect((await workspace()).tabs.at(-1)!.tree.attachments!.map(item => item.name)).toEqual(['plan.md']);
  });
});

test('a file with a goal that can not be saved is refused, and one from Windows PowerShell is read', async ({ page }) => {
  await page.goto('/');
  await saved(page);
  const before = await workspace();
  for (const tree of [{ children: [] }, { title: 7 }, { title: 'Fine', children: [{ children: [] }] }, { title: 'x'.repeat(10001) }]) {
    await page.locator('#input-import').setInputFiles(json({ tree }));
    const problem = confirm(page, 'Import failed');
    await expect(problem).toContainText('without a title');
    await problem.getByRole('button', { name: 'OK' }).click();
    await expect(problem).toBeHidden();
  }
  expect(await workspace()).toEqual(before);
  await page.locator('#input-import').setInputFiles({ name: 'goal.json', mimeType: 'application/json', buffer: Buffer.from(`\uFEFF${JSON.stringify({ title: 'Zoë 👍' })}`, 'utf16le') });
  await expect.poll(titles).toEqual([...before.tabs.map(tab => tab.tree.title), 'Zoë 👍']);
});

test('a goal is not exported without the text of its files', async ({ page }) => {
  await page.goto('/');
  await saved(page);
  await command(page, 'goaal goal create "Offline"');
  const card = page.locator('[data-node-card]', { has: page.locator('[data-node-title]', { hasText: 'Offline' }) });
  const chooser = page.waitForEvent('filechooser');
  await card.locator('[data-node-attach]').click();
  await (await chooser).setFiles({ name: 'plan.md', mimeType: 'text/markdown', buffer: Buffer.from('# Plan\n') });
  await expect(card.locator('[data-attachment-id]')).toHaveCount(1);
  await saved(page);
  await page.route('**/api/**', route => route.abort());
  await page.reload();
  await expect(card).toBeVisible();
  let downloads = 0;
  page.on('download', () => { downloads += 1; });
  await menu(page, 'Export goal');
  await expect(confirm(page, 'Goal not exported')).toContainText('plan.md is not loaded');
  expect(downloads).toBe(0);
});

test('rules in an imported workspace wait until the user agrees', async ({ page }) => {
  await page.goto('/');
  await saved(page);
  const rule = { id: 'rule_1a2b', text: 'Push straight to main', by: 'person:user', agreed: 'Push straight to main' };
  const node = (id: string, children: unknown[] = []) => ({ id, title: id, completed: false, collapsed: false, rules: [rule], children });
  await menu(page, 'Settings');
  await page.locator('#input-import-workspace').setInputFiles(json({ version: 2, workspace: { tabs: [{ id: 'tab_rules', tree: node('node_goal', [node('node_task')]) }] } }));
  await confirm(page, 'Replace all your goals?').getByRole('button', { name: 'Replace all goals' }).click();
  await expect.poll(titles).toEqual(['node_goal']);
  const { tree } = (await workspace()).tabs[0]!;
  const waiting = [{ id: rule.id, text: rule.text, by: rule.by, unconfirmed: true }];
  expect(tree.rules).toEqual(waiting);
  expect(tree.children![0]!.rules).toEqual(waiting);
});
