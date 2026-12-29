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
