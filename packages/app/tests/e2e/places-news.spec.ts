// What came from elsewhere into workspaces: live updates, and playbooks, which are stored as goals but are none.
import { expect, test } from '@playwright/test';
import type { Page, WebSocketRoute } from '@playwright/test';
import { at, fakeGoal, FakeServer, KIM, openOverview, SAM, tabs } from './places-service.ts';
import type { FakePlace } from './places-service.ts';

test.use({ serviceWorkers: 'block' });

let server: FakeServer;
let team: FakePlace;
const sam = () => team.members.find(({ id }) => id === SAM)!;
const playbook = (title: string) => {
  const made = fakeGoal(title);
  Object.assign(made.tree, { playbook: true, children: [{ id: `step_${made.id}`, title: 'Check the scale', children: [], shortId: `${made.tree.shortId}12` }] });
  return made;
};

test.beforeEach(async ({ context, baseURL }, { title }) => {
  server = new FakeServer();
  const first = fakeGoal('Team goal');
  first.tree.children = [{ id: 'node_child', title: 'A task', children: [], shortId: `${first.tree.shortId}12` }];
  team = server.add('w_team', 'Team', [playbook('Export format'), first, fakeGoal('In a folder', 'folder_1')], {
    owner: title.includes('owner') ? SAM : KIM, ownerName: 'Kim', folders: [{ id: 'folder_1', name: 'Work' }],
    members: title.includes('owner') ? [] : [{ id: SAM, name: 'Sam', read: true, write: !title.includes('only read') }],
  });
  await server.open(context, baseURL!);
});
const openPlaybooks = async (page: Page) => {
  await page.locator('#workspace-menu summary').click();
  await page.locator('#btn-playbooks').click();
};

test('the page hears about its own workspace, and follows at once when its access changes', async ({ page }) => {
  const open: WebSocketRoute[] = [];
  const say = (type: string) => JSON.stringify({ type, pingSeconds: 60, checkSeconds: 300, hiddenSeconds: 300, goals: team.revision, chats: {}, sharing: '' });
  await page.routeWebSocket(/\/api\/news$/, socket => { open.push(socket); socket.send(say('hello')); });
  await page.goto(at('w_team'));
  await expect(tabs(page)).toHaveText(['Team goal']);
  await expect.poll(() => open.length).toBe(1);
  // Who asks, and about what. None of it in the address, which a log would keep.
  expect([open[0]!.url(), ...open[0]!.protocols()]).toEqual(['wss://api.goaal.test/api/news', 'goaal-v1', 'goaal-ticket.ticket-w_team-1']);
  expect(server.asked).toContain('POST /api/news/ticket w_team');

  // Someone else changes a goal.
  const next = structuredClone(team.workspace);
  next.tabs[1]!.tree.title = 'Team goal 2';
  server.change(team, next);
  open.at(-1)!.send(say('news'));
  await expect(tabs(page)).toHaveText(['Team goal 2'], { timeout: 2000 });

  // The owner lets Sam only look. No goal changed, and the server just ends the socket.
  await expect(page.locator('[data-node-add]').first()).toBeVisible();
  sam().write = false;
  open.at(-1)!.send(say('ended'));
  await expect(page.locator('#only-look')).toBeVisible({ timeout: 4000 });
  await expect(page.locator('[data-node-add]')).toHaveCount(0);
  expect(open).toHaveLength(2);
  // A ticket works once.
  expect(open[1]!.protocols()).toEqual(['goaal-v1', 'goaal-ticket.ticket-w_team-2']);
});

test('with only read a playbook opens, but nothing about it can be changed', async ({ page }) => {
  await page.goto(at('w_team'));
  await expect(tabs(page)).toHaveText(['Team goal']);
  const before = JSON.stringify(team.workspace);
  await expect(page.locator('[data-node-card]')).toHaveCount(2);
  for (const selector of ['[data-node-move]', '[data-wire]']) await expect(page.locator(selector)).toHaveCount(0);
  await page.locator('[data-node-title="node_child"]').click();
  await page.locator('[data-task-tab="playbooks"]').click();
  for (const selector of ['[data-playbook-add-box]', '[data-save-as-playbook]']) await expect(page.locator(selector)).toHaveCount(0);
  await page.keyboard.press('Escape');

  await openPlaybooks(page);
  await expect(page.locator('[data-pick-playbook]')).toHaveText(/Export format/);
  for (const selector of ['#btn-new-playbook', '[data-edit-playbook]', '[data-delete-playbook]']) await expect(page.locator(selector)).toHaveCount(0);
  await page.locator('[data-pick-playbook]').click();
  await expect(page.getByRole('heading', { name: 'Playbook', exact: true })).toBeVisible();
  await expect(page.locator('[data-node-card]')).toHaveCount(2);
  await expect(page.locator('[data-node-add]')).toHaveCount(0);
  // A goal is one click away.
  await tabs(page).first().click();
  await expect(page.getByRole('heading', { name: 'Goaal', exact: true })).toBeVisible();
  expect(JSON.stringify(team.workspace)).toBe(before);
  expect(server.asked.filter(line => line.startsWith('PUT'))).toEqual([]);
});

test('a member with write changes playbooks, and only the one who owns the workspace deletes them', async ({ page }) => {
  await page.goto(at('w_team'));
  await expect(tabs(page)).toHaveText(['Team goal']);
  await openPlaybooks(page);
  await expect(page.locator('[data-edit-playbook]')).toHaveCount(1);
  await expect(page.locator('[data-delete-playbook]')).toHaveCount(0);
  await page.locator('#btn-new-playbook').click();
  await expect(page.getByRole('heading', { name: 'Playbook', exact: true })).toBeVisible();
  await expect.poll(() => server.titles(team)).toContain('New Playbook');
});

test('the owner makes a playbook before there is a goal, and it is no goal in the overview', async ({ page }) => {
  server.change(team, { tabs: [], folders: [{ id: 'folder_1', name: 'Work' }] });
  await page.goto(at('w_team'));
  await expect(page.locator('#overview')).toBeVisible();
  await openPlaybooks(page);
  await page.locator('#btn-new-playbook').click();
  // On the map, not behind the overview.
  await expect(page.locator('#overview')).toHaveCount(0);
  await expect(page.locator('[data-node-card]')).toContainText('PLAYBOOK');
  await expect.poll(() => server.titles(team)).toEqual(['New Playbook']);
  await page.locator('#btn-playbook-done').click();
  await expect(page.locator('#overview')).toBeVisible();
  await expect(page.locator('[data-open-goal]')).toHaveCount(0);
  await openPlaybooks(page);
  await page.locator('[data-library-playbook]').hover();
  await page.locator('[data-delete-playbook]').click();
  await page.getByRole('button', { name: 'Delete', exact: true }).click();
  await expect.poll(() => server.titles(team)).toEqual([]);
});

test('the overview of the owner counts goals, and not playbooks', async ({ page }) => {
  await page.goto(at('w_team'));
  await openOverview(page);
  await expect(page.locator('[data-open-folder], [data-open-goal]')).toHaveText([/Work/, /Team goal/]);
});

test('on a phone the buttons of a playbook are next to each other', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 640 });
  await page.goto(at('w_team'));
  await page.locator('[data-node-title="node_child"]').click();
  await page.locator('[data-task-tab="playbooks"]').click();
  await page.locator('[data-playbook-add-box]').click();
  await page.locator('[data-library-playbook]').hover();
  await page.locator('[data-edit-playbook]').click();
  await expect(page.locator('#btn-playbook-done-attach')).toBeVisible();
  const ends = await page.locator('.header-row').evaluate(row => [...row.querySelectorAll('button, summary')].filter(one => (one as HTMLElement).offsetParent && !one.closest('.workspace-menu-panel')).map(one => one.getBoundingClientRect()).map(({ left, right }) => [left, right]));
  expect(ends.length).toBeGreaterThan(4);
  for (const [index, [left]] of ends.entries()) expect(left!).toBeGreaterThanOrEqual(index ? ends[index - 1]![1]! : 0);
  expect(ends.at(-1)![1]).toBeLessThanOrEqual(360);
});
