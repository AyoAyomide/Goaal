import { expect, test, type Page } from '@playwright/test';

async function camera(page: Page) {
  return page.locator('#world').evaluate(el => {
    const matrix = new DOMMatrix(getComputedStyle(el).transform);
    return { x: matrix.e, y: matrix.f, scale: matrix.a };
  });
}

const pointer = { clientX: 180, clientY: 420 };

async function wheel(page: Page, options: WheelEventInit) {
  await page.locator('#viewport').dispatchEvent('wheel', { ...pointer, ...options });
}

test.beforeEach(async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('#save-status')).toHaveText('Saved to file');
  await page.evaluate(() => window.GoalOrganogramAgent.execCLI('goaal goal create "Navigation test"'));
  await expect(page.locator('[data-node-title]')).toHaveText('Navigation test');
  await expect(page.locator('#zoom-label')).toHaveText('100%');
});

test('scroll and two-finger swipes move the map, including Shift shortcuts', async ({ page }) => {
  const { x, y, scale } = await camera(page);
  await page.mouse.move(pointer.clientX, pointer.clientY);
  await page.mouse.wheel(0, 44);
  await expect.poll(() => camera(page)).toEqual({ x, y: y - 44, scale });
  await wheel(page, { deltaX: 20, deltaY: -8 });
  expect(await camera(page)).toEqual({ x: x - 20, y: y - 36, scale });
  await wheel(page, { shiftKey: true, deltaY: 3, deltaMode: 1 });
  expect(await camera(page)).toEqual({ x: x - 68, y: y - 36, scale });
  await wheel(page, { shiftKey: true, metaKey: true, deltaX: -16 });
  expect(await camera(page)).toEqual({ x: x - 68, y: y - 20, scale });
  await page.reload();
  await expect(page.locator('[data-node-title]')).toHaveText('Navigation test');
  expect(await camera(page)).toEqual({ x: x - 68, y: y - 20, scale });
});

test('pinch and Ctrl/Cmd wheel zoom around the pointer, even for tiny changes', async ({ page }) => {
  const before = await camera(page);
  await wheel(page, { ctrlKey: true, deltaY: -0.25 });
  const after = await camera(page);
  expect(after.scale).toBeGreaterThan(1);
  expect(after.scale).toBeLessThan(1.01);
  expect((pointer.clientX - after.x) / after.scale).toBeCloseTo(pointer.clientX - before.x);
  expect((pointer.clientY - after.y) / after.scale).toBeCloseTo(pointer.clientY - before.y);
  await wheel(page, { metaKey: true, deltaY: 0.25 });
  expect(await camera(page)).toEqual(before);
  await wheel(page, { ctrlKey: true, deltaY: 120 });
  expect((await camera(page)).scale).toBeLessThan(1);
});

test('Safari pinch uses cumulative scale and ends cleanly', async ({ page }) => {
  const before = await camera(page);
  await page.locator('#viewport').evaluate((el, position) => {
    for (const [type, scale] of [['gesturestart', 1], ['gesturechange', 1.1], ['gesturechange', 1.3], ['gestureend', 1.3]] as const) {
      el.dispatchEvent(Object.assign(new MouseEvent(type, { ...position, cancelable: true }), { scale }));
    }
  }, pointer);
  const after = await camera(page);
  expect(after.scale).toBeCloseTo(1.3, 5);
  expect((pointer.clientX - after.x) / after.scale).toBeCloseTo(pointer.clientX - before.x);
  await wheel(page, { deltaY: 12 });
  expect((await camera(page)).y).toBeCloseTo(after.y - 12);
});

test('Zoom with wheel is optional and saved on this device', async ({ page }) => {
  const menu = page.getByLabel('More options', { exact: true });
  const option = page.getByRole('checkbox', { name: 'Zoom with wheel' });
  const settings = page.getByRole('button', { name: 'Settings' });
  await menu.click();
  await settings.click();
  await expect(option).not.toBeChecked();
  await option.check();
  await page.reload();
  await menu.click();
  await settings.click();
  await expect(option).toBeChecked();
  await page.keyboard.press('Escape');
  await expect(option).toBeHidden();
  await page.mouse.move(pointer.clientX, pointer.clientY);
  await page.mouse.wheel(0, -100);
  await expect.poll(async () => (await camera(page)).scale).toBeGreaterThan(1);
  const zoomed = await camera(page);
  await wheel(page, { deltaX: 15 });
  expect((await camera(page)).x).toBeCloseTo(zoomed.x - 15);
  await wheel(page, { shiftKey: true, deltaY: 5 });
  expect((await camera(page)).scale).toBe(zoomed.scale);
});

test('Space and middle drag over a card without triggering its actions', async ({ page }) => {
  const plus = page.locator('[data-node-add]');
  const before = await camera(page);
  const box = (await plus.boundingBox())!;
  const x = Math.floor(box.x + box.width / 2);
  const y = Math.floor(box.y + box.height / 2);
  await page.mouse.move(x, y);
  await page.keyboard.down('Space');
  await page.mouse.down();
  await page.mouse.move(x + 40, y + 30);
  await page.keyboard.up('Space');
  await page.mouse.up();
  expect(await camera(page)).toEqual({ ...before, x: before.x + 40, y: before.y + 30 });
  await page.mouse.down({ button: 'middle' });
  await page.mouse.move(x + 60, y + 60);
  await page.mouse.up({ button: 'middle' });
  const after = await camera(page);
  expect(after.x - before.x).toBe(60);
  expect(after.y - before.y).toBe(60);
  await expect(page.locator('[data-node-card]')).toHaveCount(1);
  await expect(page.locator('[data-node-details]')).toHaveCount(0);
  await page.locator('[data-node-title]').click();
  await expect(page.locator('[data-node-details]')).toBeVisible();
});

test('rolling the middle button during a drag keeps the grabbed point in place', async ({ page }) => {
  await page.mouse.move(pointer.clientX, pointer.clientY);
  await page.mouse.down({ button: 'middle' });
  await wheel(page, { buttons: 4, deltaY: -90 });
  const zoomed = await camera(page);
  expect(zoomed.scale).toBeGreaterThan(1);
  await page.mouse.move(pointer.clientX + 25, pointer.clientY + 30);
  await page.mouse.up({ button: 'middle' });
  const after = await camera(page);
  expect(after.x - zoomed.x).toBeCloseTo(25);
  expect(after.y - zoomed.y).toBeCloseTo(30);
});

test('the notes field keeps spaces and scrolls without moving the map', async ({ page }) => {
  await page.locator('[data-node-title]').click();
  const field = page.locator('[data-notes-input]');
  await field.click();
  await page.keyboard.type('a b');
  await expect(field).toHaveValue('a b');
  await field.fill('a line\n'.repeat(80));
  const scroller = page.locator('[data-node-details] > .overflow-y-auto');
  await scroller.evaluate(el => { el.scrollTop = 0; });
  await scroller.hover();
  const before = await camera(page);
  await page.mouse.wheel(0, 60);
  await expect.poll(() => scroller.evaluate(el => el.scrollTop)).toBeGreaterThan(0);
  expect(await camera(page)).toEqual(before);
});
