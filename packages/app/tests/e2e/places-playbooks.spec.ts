// Where playbooks, folders, permissions and changes of others meet.
import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { at, fakeGoal, FakeServer, KIM, openOverview, SAM, tabs, tool } from './places-service.ts';
import type { FakeGoal } from './places-service.ts';
import { SAMPLE_TAB_PREFIX, TEMPLATES } from '../../../server/src/shared/templates.ts';

test.use({ serviceWorkers: 'block' });

let server: FakeServer;
test.beforeEach(() => { server = new FakeServer(); });

const comeBack = (page: Page) => page.evaluate(() => { window.dispatchEvent(new Event('focus')); });
const withTasks = (title: string, children: unknown[], folderId?: string): FakeGoal => {
  const made = fakeGoal(title, folderId);
  Object.assign(made.tree, { children });
  return made;
};
const playbook = (title: string, steps: unknown[] = [{ id: 'step_1', title: 'Check the scale', children: [] }]): FakeGoal => {
  const made = withTasks(title, steps);
  made.tree.playbook = true;
  return made;
};
const openPlaybooks = async (page: Page) => {
  await page.locator('#workspace-menu summary').click();
  await page.locator('#btn-playbooks').click();
};
const sam = (write: boolean) => ({ owner: KIM, ownerName: 'Kim', members: [{ id: SAM, name: 'Sam', read: true, write }] });

test('someone who may only read is never told that changes were not saved, and keeps nothing once they may not read', async ({ context, page, baseURL }) => {
  // As an agent leaves it: the only task is done, and nobody worked out yet that the goal is too.
  const goal = withTasks('Team goal', [{ id: 'child', title: 'A task', notes: 'Secret', completed: true, collapsed: false, children: [] }]);
  const team = server.add('w_team', 'Team', [goal], sam(false));
  await server.open(context, baseURL!);
  await page.goto(at('w_team'));
  await expect(tabs(page)).toHaveText(['Team goal']);
  // Someone else changes something, and then nothing more comes.
  const next = structuredClone(team.workspace);
  next.tabs[0]!.tree.title = 'Renamed goal';
  server.change(team, next);
  await comeBack(page);
  await expect(tabs(page)).toHaveText(['Renamed goal']);
  await comeBack(page);
  await page.waitForTimeout(700);
  await expect(page.locator('#refused-dialog')).toHaveCount(0);

  Object.assign(team.members.find(({ id }) => id === SAM)!, { read: false, write: false });
  await comeBack(page);
  await expect(tabs(page)).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => Object.entries({ ...localStorage }).filter(([, value]) => String(value).includes('Secret')).map(([key]) => key))).toEqual([]);
  await expect(page.locator('#refused-dialog')).toHaveCount(0);
});

test('a playbook from a file is in no folder, opens at once, and stays when the folder is deleted', async ({ context, page, baseURL }) => {
  const team = server.add('w_team', 'Team', [fakeGoal('In folder', 'folder_1'), fakeGoal('Outside')], { owner: SAM, folders: [{ id: 'folder_1', name: 'Work' }] });
  await server.open(context, baseURL!);
  await page.goto(at('w_team'));
  await expect(tabs(page)).toHaveText(['In folder']);
  await page.locator('#input-import').setInputFiles({ name: 'playbook.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(
    { version: 2, id: 'pbroot', title: 'My playbook', completed: false, playbook: true, children: [{ id: 's1', title: 'A step', completed: false, children: [] }] })) });
  await expect(page.getByRole('heading', { name: 'Playbook', exact: true })).toBeVisible();
  await expect(page.locator('[data-node-title]')).toHaveText(['My playbook', 'A step']);
  await expect.poll(() => team.workspace.tabs.map(({ tree, folderId }) => [tree.title, folderId ?? null])).toEqual([['In folder', 'folder_1'], ['Outside', null], ['My playbook', null]]);
  await openOverview(page);
  await page.locator('[data-folder-menu]').first().click();
  await page.getByRole('menuitem', { name: /Delete/ }).click();
  await expect(page.locator('#modal-message')).toContainText('Goals in this folder: 1.');
  await page.locator('#modal-confirm').click();
  await expect.poll(() => server.titles(team)).toEqual(['Outside', 'My playbook']);
});

test('a task is not moved between the steps of an attached playbook', async ({ context, page, baseURL }) => {
  const library = playbook('Export');
  const team = server.add('w_team', 'Team', [withTasks('Goal', [
    { id: 'host', title: 'Host', children: [{ id: 'copy', title: 'Export', playbookCopy: { sourceId: library.id, version: 'v_old' }, children: [{ id: 'copy_1', title: 'Check the scale', playbookStep: 'step_1', children: [] }] }] },
    { id: 'work', title: 'Important work', children: [] },
  ]), library], { owner: SAM });
  await server.open(context, baseURL!);
  await page.goto(at('w_team'));
  await page.locator('[data-node-move="work"]').click();
  await expect(page.locator('[data-move-place="host"]')).toBeVisible();
  expect(await page.locator('[data-move-place]').evaluateAll(places => places.map(place => place.getAttribute('data-move-place')))).toEqual([team.workspace.tabs[0]!.tree.id, 'host']);
});

test('a task is deleted, also when changes of someone else come while the question is open', async ({ context, page, baseURL }) => {
  const team = server.add('w_team', 'Team', [withTasks('Team goal', [{ id: 'branch', title: 'Branch', children: [{ id: 'leaf', title: 'Leaf', children: [] }] }]), fakeGoal('Other')], { owner: SAM });
  await server.open(context, baseURL!);
  await page.goto(at('w_team'));
  await page.locator('[data-node-delete="branch"]').click();
  await expect(page.locator('#modal-confirm')).toBeVisible();
  const next = structuredClone(team.workspace);
  next.tabs[0]!.tree.title = 'Renamed goal';
  server.change(team, next);
  await comeBack(page);
  await expect(tabs(page)).toHaveText(['Renamed goal', 'Other']);
  await page.locator('#modal-confirm').click();
  await expect(page.locator('[data-node-title="branch"]')).toHaveCount(0);
  await expect.poll(() => team.workspace.tabs[0]!.tree.children).toEqual([]);
});

test('the search shows a task of the goal while a playbook is open, and a step of an attached one', async ({ context, page, baseURL }) => {
  const library = playbook('Export format');
  server.add('w_team', 'Team', [withTasks('Team goal', [
    { id: 'node_child', title: 'Findme task', children: [{ id: 'copy', title: 'Export format', playbookCopy: { sourceId: library.id, version: 'v_1' }, children: [{ id: 'copy_1', title: 'Hidden step', playbookStep: 'step_1', children: [] }] }] },
  ]), library], { owner: SAM });
  await server.open(context, baseURL!);
  await page.goto(at('w_team'));
  await expect(page.locator('[data-node-title="node_child"]')).toBeVisible();
  const find = async (words: string) => {
    await expect(page.locator('.p-dialog')).toHaveCount(0);
    await page.keyboard.press('ControlOrMeta+k');
    await page.locator('#search-input').fill(words);
    await expect(page.locator('#search-results [role="option"]')).toHaveCount(1);
    await page.keyboard.press('Enter');
  };
  await openPlaybooks(page);
  await page.locator('[data-pick-playbook]').click();
  await expect(page.locator('[data-node-title="step_1"]')).toBeVisible();
  await find('Findme');
  await expect(page.locator('[data-node-title="node_child"]')).toBeInViewport();
  await expect(page.locator('[data-node-title="step_1"]')).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Playbook', exact: true })).toHaveCount(0);
  await find('Hidden');
  await expect(page.locator('[data-node-title="copy_1"]')).toBeInViewport();
});

test('a playbook fits on the screen and can be exported, also without any goal', async ({ context, page, baseURL }) => {
  server.add('w_team', 'Team', [], { owner: SAM });
  await server.open(context, baseURL!);
  await page.goto(at('w_team'));
  await openPlaybooks(page);
  await page.locator('#btn-new-playbook').click();
  const card = page.locator('[data-node-card]');
  await expect(card).toBeVisible();
  const header = (await page.locator('header').first().boundingBox())!;
  await expect.poll(async () => (await card.boundingBox())!.y).toBeGreaterThan(header.y + header.height);
  await page.locator('#workspace-menu summary').click();
  const download = page.waitForEvent('download');
  await page.locator('#btn-export').click();
  expect((await download).suggestedFilename()).toMatch(/\.json$/);
});

test('the steps of an attached playbook fill the map, also in a wide goal', async ({ context, page, baseURL }) => {
  const tasks = Array.from({ length: 14 }, (_, index) => ({ id: `n${index}`, title: `Task ${index}`, children: [] as unknown[] }));
  tasks[7]!.children = [{ id: 'copy', title: 'Export', playbookCopy: { sourceId: 'gone', version: 'v_1' }, children: [1, 2, 3].map(step => ({ id: `s${step}`, title: `Step ${step}`, children: [] })) }];
  server.add('w_team', 'Team', [withTasks('Wide goal', tasks)], { owner: SAM });
  await server.open(context, baseURL!);
  await page.goto(at('w_team'));
  await page.locator('[data-node-title="n7"]').click();
  await page.locator('[data-task-tab="playbooks"]').click();
  await page.locator('[data-playbook-tile]').click();
  for (const id of ['copy', 's1', 's3']) await expect(page.locator(`[data-node-title="${id}"]`)).toBeInViewport({ ratio: 1 });
  await expect(page.locator('#zoom-label')).toHaveText('100%');
});

test('an agent of someone who may add goals makes one next to the sample goal', async ({ context, page, baseURL }) => {
  const sample: FakeGoal = { id: `${SAMPLE_TAB_PREFIX}1`, tree: structuredClone(TEMPLATES.webapp) };
  const welcome = sample.tree.title as string;
  const team = server.add('w_team', 'Team', [sample], sam(true));
  await server.open(context, baseURL!);
  await page.goto(at('w_team'));
  await expect(tabs(page)).toHaveText([welcome]);
  await tool(page, 'create_goal', { title: 'Mine' });
  await expect.poll(() => server.titles(team)).toEqual([welcome, 'Mine']);
});

test('a playbook that is attached to a task still belongs to its library after an import', async ({ context, page, baseURL }) => {
  const library = playbook('Export');
  const goal = withTasks('Goal', [{ id: 'host', title: 'Host', children: [{ id: 'copy', title: 'Export', playbookCopy: { sourceId: library.id, version: 'v_1' }, children: [{ id: 'copy_1', title: 'Check the scale', playbookStep: 'step_1', children: [] }] }] }]);
  const team = server.add('w_team', 'Team', [fakeGoal('First')], { owner: SAM });
  await server.open(context, baseURL!);
  await page.goto(at('w_team'));
  await expect(tabs(page)).toHaveText(['First']);
  await tool(page, 'import_workspace', { mode: 'append_tab', data: { workspace: { tabs: [goal, library] } } });
  await expect.poll(() => server.titles(team)).toEqual(['First', 'Goal', 'Export']);
  const [, copied, kept] = team.workspace.tabs;
  const copy = copied!.tree.children[0].children[0];
  expect(kept!.id).not.toBe(library.id);
  expect([copy.playbookCopy.sourceId, copy.children[0].playbookStep]).toEqual([kept!.id, kept!.tree.children[0].id]);
});
