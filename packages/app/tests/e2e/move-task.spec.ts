// Moving a task: by dragging its wire to another card, or from the list that its dot opens.
import { test, expect } from '@playwright/test';
import type { Page } from '@playwright/test';

// Room for three levels of cards, so that every dot can be reached with the mouse.
test.use({ viewport: { width: 1280, height: 1100 } });

type Added = { added: { id: string; shortId: string } };

async function openGoal(page: Page) {
  await page.goto('/');
  await expect(page.locator('#save-status')).toHaveText('Saved to file');
  const ids = await page.evaluate(async () => {
    await window.GoalOrganogramAgent.execCLI('goaal goal create "Move goal"');
    const add = async (title: string, parentId?: string) => (await window.GoalOrganogramAgent.callTool('add_task', { title, parentId }) as unknown as Added).added.id;
    const house = await add('House');
    const garden = await add('Garden');
    const paint = await add('Paint', garden);
    return { house, garden, paint, blue: await add('Blue', paint) };
  });
  // Where each task is: "House, Garden(Paint(Blue))".
  const map = () => page.evaluate(async () => {
    type Node = { title: string; children: Node[] };
    const show = (nodes: Node[]): string => nodes.map(node => node.title + (node.children.length ? `(${show(node.children)})` : '')).join(', ');
    return show((await window.GoalOrganogramAgent.callTool('get_goal_map') as unknown as { tree: Node }).tree.children);
  });
  const button = (id: string) => page.locator(`[data-node-move="${id}"]`);
  return {
    ...ids, map, button, dialog: page.getByRole('dialog', { name: 'Move task' }),
    async open(id: string) {
      await button(id).click();
      // The dialog moves the focus once more when it has finished opening.
      await expect(page.locator('#move-dialog')).toBeVisible();
      await expect(page.locator('.p-dialog-enter-active')).toHaveCount(0);
      await expect(page.locator('#move-input')).toBeFocused();
    },
  };
}

test('a task moves with its subtasks, one undo takes it back, and it is saved', async ({ page }) => {
  const goal = await openGoal(page);
  await goal.open(goal.paint);
  await expect(goal.dialog).toContainText('Paint');
  // Not under itself or its own subtasks, and its parent is marked.
  await expect(goal.dialog.getByRole('option')).toHaveText([/Move goal/, /House/, /Garden\s*It is here now/]);
  await goal.dialog.getByRole('option', { name: 'House' }).click();
  await expect(goal.dialog).toBeHidden();
  await expect.poll(goal.map).toBe('House(Paint(Blue)), Garden');
  await expect(page.locator('#toast')).toContainText('Task moved');
  await expect(goal.button(goal.paint)).toBeFocused();

  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect.poll(goal.map).toBe('House, Garden(Paint(Blue))');
  await page.getByRole('button', { name: 'Redo', exact: true }).click();
  await expect.poll(goal.map).toBe('House(Paint(Blue)), Garden');
  await expect(page.locator('#save-status')).toHaveText('Saved to file');
  await page.reload();
  await expect(page.locator('#save-status')).toHaveText('Saved to file');
  await expect.poll(goal.map).toBe('House(Paint(Blue)), Garden');
});

test('the keyboard finds the new place, also under a folded task, and Escape changes nothing', async ({ page }) => {
  const goal = await openGoal(page);
  await page.evaluate(id => window.GoalOrganogramAgent.callTool('set_collapsed', { nodeId: id, collapsed: true }), goal.garden);
  await goal.open(goal.house);
  await page.keyboard.press('Escape');
  await expect(goal.dialog).toBeHidden();
  await expect.poll(goal.map).toBe('House, Garden(Paint(Blue))');

  await goal.open(goal.house);
  await page.locator('#move-input').fill('nothing like this');
  await expect(goal.dialog.getByRole('status')).toHaveText('No tasks match.');
  await page.locator('#move-input').fill('blue');
  await expect(goal.dialog.getByRole('option')).toHaveCount(1);
  await page.keyboard.press('Enter');
  await expect.poll(goal.map).toBe('Garden(Paint(Blue(House)))');
  await expect(page.locator(`[data-node-card="${goal.house}"]`)).toBeVisible();
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect.poll(goal.map).toBe('House, Garden(Paint(Blue))');
  await expect(page.locator(`[data-node-card="${goal.paint}"]`)).toHaveCount(0);
});

test('the goal itself cannot be moved, and the console moves a task too', async ({ page }) => {
  const goal = await openGoal(page);
  await expect(page.locator('[data-node-move]')).toHaveCount(4);
  const say = (line: string) => page.evaluate(text => window.GoalOrganogramAgent.execCLI(text), line);
  await expect(say(`goaal task move ${goal.garden} ${goal.blue}`)).rejects.toThrow('cannot go under itself');
  expect(await say(`goaal task move ${goal.blue} ${goal.garden} --position 1`)).toMatch(/^Moved "Blue"/);
  await expect.poll(goal.map).toBe('House, Garden(Blue, Paint)');
});

// The middle of a dot or card on the screen, or a point on the wire above a task.
async function middle(page: Page, selector: string) {
  const box = (await page.locator(selector).boundingBox())!;
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}
const dot = (id: string) => `[data-node-move="${id}"]`;
const card = (id: string) => `[data-node-card="${id}"]`;
const onWire = (page: Page, id: string) => page.locator(`[data-wire="${id}"]`).evaluate(element => {
  const path = element as SVGPathElement;
  const point = path.getPointAtLength(path.getTotalLength() / 2).matrixTransform(path.getScreenCTM()!);
  return { x: point.x, y: point.y };
});

async function grab(page: Page, from: { x: number; y: number }, to: { x: number; y: number }) {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 8 });
  await expect(page.locator('[data-loose-wire]')).toHaveCount(1);
}

test('a task is dragged to another card by its dot, and the new parent stays in place on the screen', async ({ page }) => {
  const goal = await openGoal(page);
  const before = await middle(page, card(goal.house));
  await grab(page, await middle(page, dot(goal.paint)), before);
  await expect(page.locator(card(goal.house))).toHaveClass(/wire-target/);
  await expect(page.locator(card(goal.house))).toHaveCSS('box-shadow', /rgb\(16, 185, 129\) 0px 0px 0px 3px/);
  // Not to its own subtasks, or to the parent it has.
  await expect(page.locator(card(goal.blue))).toHaveClass(/wire-blocked/);
  await expect(page.locator(card(goal.garden))).toHaveClass(/wire-blocked/);
  await page.mouse.up();
  await expect.poll(goal.map).toBe('House(Paint(Blue)), Garden');
  await expect(page.locator('[data-loose-wire]')).toHaveCount(0);
  const after = await middle(page, card(goal.house));
  expect(Math.abs(after.x - before.x) + Math.abs(after.y - before.y)).toBeLessThan(3);
  await expect(page.locator('[data-node-details]')).toHaveCount(0);

  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect.poll(goal.map).toBe('House, Garden(Paint(Blue))');
});

test('a task is dragged by its wire, also to the top level', async ({ page }) => {
  const goal = await openGoal(page);
  // One dot for each task, on top. None below a card, and none on the goal.
  await expect(page.locator('.wire-dot')).toHaveCount(4);
  const root = page.locator('[data-node-card]', { hasText: 'Move goal' });
  const box = (await root.boundingBox())!;
  await grab(page, await onWire(page, goal.paint), { x: box.x + box.width / 2, y: box.y + box.height / 2 });
  await page.mouse.up();
  await expect.poll(goal.map).toBe('House, Garden, Paint(Blue)');
});

test('Escape, empty space and its own subtask leave a dragged task where it was', async ({ page }) => {
  const goal = await openGoal(page);
  const start = await middle(page, dot(goal.paint));
  const house = await middle(page, card(goal.house));
  await grab(page, start, house);
  await page.keyboard.press('Escape');
  await expect(page.locator('[data-loose-wire]')).toHaveCount(0);
  await page.mouse.up();
  await expect.poll(goal.map).toBe('House, Garden(Paint(Blue))');
  await grab(page, start, { x: house.x, y: house.y + 260 });
  await page.mouse.up();
  await grab(page, start, await middle(page, card(goal.blue)));
  await page.mouse.up();
  await expect.poll(goal.map).toBe('House, Garden(Paint(Blue))');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.locator('[data-node-details]')).toHaveCount(0);
});

test('the map moves along when a wire is dragged to its edge', async ({ page }) => {
  const goal = await openGoal(page);
  const before = await middle(page, card(goal.house));
  await grab(page, await middle(page, dot(goal.paint)), { x: 4, y: 500 });
  await expect.poll(async () => (await middle(page, card(goal.house))).x - before.x).toBeGreaterThan(80);
  await page.keyboard.press('Escape');
  await page.mouse.up();
});

test('a finger drags a wire too, and the map stays still', async ({ browser, baseURL }) => {
  const context = await browser.newContext({ baseURL, hasTouch: true, viewport: { width: 1000, height: 900 } });
  const page = await context.newPage();
  const goal = await openGoal(page);
  const [from, to] = [await middle(page, dot(goal.paint)), await middle(page, card(goal.house))];
  const client = await context.newCDPSession(page);
  const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', points: { x: number; y: number }[]) => client.send('Input.dispatchTouchEvent', { type, touchPoints: points });
  await touch('touchStart', [from]);
  for (let step = 1; step <= 8; step++) await touch('touchMove', [{ x: from.x + (to.x - from.x) * step / 8, y: from.y + (to.y - from.y) * step / 8 }]);
  await expect(page.locator(card(goal.house))).toHaveClass(/wire-target/);
  const now = await middle(page, card(goal.house));
  expect(Math.abs(now.x - to.x) + Math.abs(now.y - to.y)).toBeLessThan(1);
  await touch('touchEnd', []);
  await expect.poll(goal.map).toBe('House(Paint(Blue)), Garden');
  await context.close();
});

test('a pinch that starts on a dot zooms the map, and moves no task', async ({ browser, baseURL }) => {
  const context = await browser.newContext({ baseURL, hasTouch: true, viewport: { width: 1000, height: 900 } });
  const page = await context.newPage();
  const goal = await openGoal(page);
  const from = await middle(page, dot(goal.paint));
  const client = await context.newCDPSession(page);
  const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', points: { x: number; y: number; id: number }[]) => client.send('Input.dispatchTouchEvent', { type, touchPoints: points });
  const size = async () => (await page.locator(card(goal.house)).boundingBox())!.width;
  const before = await size();
  // On the empty map: a card or a button there would not zoom.
  const other = { x: 100, y: 700, id: 1 };
  expect(await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.closest('[data-node-card], [data-wire], [data-map-controls]') ?? null, other)).toBeNull();
  await touch('touchStart', [{ ...from, id: 0 }]);
  await touch('touchStart', [{ ...from, id: 0 }, other]);
  // The first finger ends on another card, wherever the zoom puts it.
  for (let step = 1, at = from; step <= 10; step++) {
    const to = await middle(page, card(goal.house));
    at = { x: at.x + (to.x - at.x) * step / 10, y: at.y + (to.y - at.y) * step / 10 };
    await touch('touchMove', [{ ...at, id: 0 }, other]);
  }
  await expect(page.locator('#viewport')).not.toHaveClass(/is-wiring/);
  await touch('touchEnd', []);
  expect(Math.abs(await size() - before)).toBeGreaterThan(5);
  await page.waitForTimeout(300);
  expect(await goal.map()).toBe('House, Garden(Paint(Blue))');
  await context.close();
});

test('a finished task keeps its progress when a task is connected to it, or added', async ({ page }) => {
  const goal = await openGoal(page);
  await page.evaluate(nodeId => window.GoalOrganogramAgent.callTool('toggle_task', { nodeId, completed: true }), goal.house);
  const progress = (id: string) => page.locator(card(id));
  await expect(progress(goal.house)).toContainText('100%');
  await grab(page, await middle(page, dot(goal.paint)), await middle(page, card(goal.house)));
  await page.mouse.up();
  await expect.poll(goal.map).toBe('House(Paint(Blue)), Garden');
  await expect(progress(goal.house)).toContainText('50%');
  // Also after it was saved and loaded.
  await expect(page.locator('#save-status')).toHaveText('Saved to file');
  await page.reload();
  await expect(progress(goal.house)).toContainText('50%');
  await grab(page, await middle(page, dot(goal.paint)), await middle(page, card(goal.garden)));
  await page.mouse.up();
  await expect(progress(goal.house)).toContainText('100%');
  await page.locator(`[data-node-add="${goal.house}"]`).click();
  await expect(progress(goal.house)).toContainText('50%');
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(progress(goal.house)).toContainText('100%');
});

const scrollMap = (page: Page, deltaY: number) => page.locator('#viewport').dispatchEvent('wheel', { deltaY, clientX: 5, clientY: 700 });

test('a drop on the header or an open editor does not go to the card behind it', async ({ page }) => {
  const goal = await openGoal(page);
  await scrollMap(page, (await middle(page, card(goal.house))).y - 70);
  await expect.poll(async () => Math.round((await middle(page, card(goal.house))).y)).toBe(70);
  await grab(page, await middle(page, dot(goal.blue)), await middle(page, card(goal.house)));
  await expect(page.locator('.wire-target')).toHaveCount(0);
  await page.mouse.up();
  await expect.poll(goal.map).toBe('House, Garden(Paint(Blue))');

  // The editor of Garden is over Paint and Blue.
  await scrollMap(page, -200);
  await page.locator(`${card(goal.garden)} [data-node-title]`).click();
  await expect(page.locator('[data-node-details]')).toBeVisible();
  await grab(page, await middle(page, dot(goal.house)), await middle(page, card(goal.paint)));
  await expect(page.locator('.wire-target')).toHaveCount(0);
  await page.mouse.up();
  await expect.poll(goal.map).toBe('House, Garden(Paint(Blue))');
});

test('a drop goes to what is under the pointer after the map was scrolled', async ({ page }) => {
  const goal = await openGoal(page);
  await grab(page, await middle(page, dot(goal.paint)), await middle(page, card(goal.house)));
  await expect(page.locator(card(goal.house))).toHaveClass(/wire-target/);
  await page.mouse.wheel(0, 600);
  await expect(page.locator('.wire-target')).toHaveCount(0);
  await page.mouse.up();
  await expect.poll(goal.map).toBe('House, Garden(Paint(Blue))');
});

test('a wire lets go when the release of the button got lost', async ({ page }) => {
  const goal = await openGoal(page);
  const to = await middle(page, card(goal.house));
  await grab(page, await middle(page, dot(goal.paint)), to);
  await page.evaluate(({ x, y }) => window.dispatchEvent(new PointerEvent('pointermove', { isPrimary: true, buttons: 0, clientX: x, clientY: y })), to);
  await expect(page.locator('[data-loose-wire]')).toHaveCount(0);
  await page.mouse.up();
  await expect.poll(goal.map).toBe('House, Garden(Paint(Blue))');
});

test('a tap on the dot opens the list, and it stays open', async ({ browser, baseURL }) => {
  const context = await browser.newContext({ baseURL, hasTouch: true, isMobile: true, viewport: { width: 800, height: 900 } });
  const page = await context.newPage();
  const goal = await openGoal(page);
  const { x, y } = await middle(page, dot(goal.house));
  await page.touchscreen.tap(x, y);
  await expect(page.locator('#move-input')).toBeFocused();
  await expect(goal.dialog).toBeVisible();
  await context.close();
});

test('an open task is open again after a done task was put under it and taken away', async ({ page }) => {
  const goal = await openGoal(page);
  await page.evaluate(id => window.GoalOrganogramAgent.callTool('toggle_task', { nodeId: id, completed: true }), goal.paint);
  const done = page.locator(`[data-node-toggle="${goal.house}"]`);
  for (const [place, state] of [['House', 'complete'], ['Garden', 'open']]) {
    await goal.open(goal.paint);
    await goal.dialog.getByRole('option', { name: place }).click();
    await expect(goal.dialog).toBeHidden();
    await expect(done).toHaveAttribute('data-node-state', state);
  }
});
