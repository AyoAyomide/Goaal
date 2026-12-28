import { test, expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import type { GoalNode, Workspace } from '../../../server/src/shared/types.ts';

async function openTask(page: Page, title: string) {
  await page.goto('/');
  await expect(page.locator('#save-status')).toHaveText('Saved to file');
  await page.evaluate(() => window.GoalOrganogramAgent.execCLI('goaal goal create "Editor goal"'));
  await page.evaluate(name => window.GoalOrganogramAgent.execCLI(`goaal task add "${name}"`), title);
  const nodeId = await page.locator('[data-node-card]', { hasText: title }).getAttribute('data-node-card');
  const card = page.locator(`[data-node-card="${nodeId}"]`);
  await card.locator(`[data-node-title="${nodeId}"]`).click();
  return { nodeId, card, details: page.locator(`[data-node-details="${nodeId}"]`) };
}

const savedTask = (page: Page, nodeId: string | null) => page.evaluate(id => {
  const ws: Workspace = JSON.parse(localStorage.getItem('goal_organogram_file_sync_v1')!).local;
  const find = (node: GoalNode): GoalNode | undefined => node.id === id ? node : (node.children || []).map(find).find(Boolean);
  return ws.tabs.map(tab => find(tab.tree)).find(Boolean);
}, nodeId);

test('the task window edits the title and shows notes rendered, with checkboxes that drive progress', async ({ page }) => {
  const { nodeId, card, details } = await openTask(page, 'Plain task');
  const title = details.locator('[data-node-title-input]');
  await title.fill('Renamed in the dropdown');
  await expect(card.locator(`[data-node-title="${nodeId}"]`)).toHaveText('Renamed in the dropdown');

  // Enter in the title moves on to the notes. Empty notes are open to type in.
  const field = details.locator('[data-notes-input]');
  const preview = details.locator('[data-notes-preview]');
  await title.press('Enter');
  await expect(field).toBeFocused();
  const notes = '# Launch\n\nWhy it matters.\nSecond line.\n\n- One\n  - Nested\n- [ ] First step\n- [ ] Second step\n\n| A | B |\n| - | - |\n| 1 | 2 |\n\n```js\nconst a = 1; // - [ ] not a step\n```\n';
  await field.fill(notes);
  await expect(card).toContainText('0/2');

  // Leaving the field shows the notes rendered; they are saved exactly as written.
  await field.press('Escape');
  await expect(field).toHaveCount(0);
  await expect(details).toBeVisible();
  await expect(preview.locator('h1')).toHaveText('Launch');
  await expect(preview.locator('p').first().locator('br')).toHaveCount(1);
  await expect(preview.locator('li li')).toHaveText('Nested');
  await expect(preview.locator('table td')).toHaveText(['1', '2']);
  await expect(preview.locator('pre .hljs-keyword')).toHaveText('const');
  await expect(preview.locator('input')).toHaveCount(2);
  expect((await savedTask(page, nodeId))?.notes).toBe(notes);

  // Ticking a box in the preview changes only that box, and raises the progress.
  await preview.locator('[data-note-check="2"]').check();
  await expect(card).toContainText('1/2');
  await expect(card).toContainText('50%');
  await expect(preview).toBeVisible();
  await expect(preview.locator('[data-note-check="2"]')).toBeFocused();
  expect((await savedTask(page, nodeId))?.notes).toBe(notes.replace('[ ] Second', '[x] Second'));
  await card.locator(`[data-node-toggle="${nodeId}"]`).click();
  await expect(preview.locator('input:checked')).toHaveCount(2);

  // A click on the notes opens them to edit, and Done shows them again.
  await preview.locator('h1').click();
  await expect(field).toBeFocused();
  await details.getByRole('button', { name: 'Done' }).click();
  await expect(preview).toBeVisible();
  await details.getByRole('button', { name: 'Edit' }).click();
  await expect(field).toBeFocused();

  // The arrow keys move between the tabs.
  await details.getByRole('tab', { name: 'Notes' }).press('ArrowRight');
  await expect(details.getByRole('tab', { name: 'Rules' })).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await expect(details.getByRole('tab', { name: 'Attachments' })).toBeFocused();
  await expect(details.getByText('Scripts, images, and Markdown')).toBeVisible();
  await expect(field).toHaveCount(0);
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('ArrowLeft');
  await expect(preview).toBeVisible();
});

test('notes from elsewhere are shown safely', async ({ page }) => {
  const { nodeId, details } = await openTask(page, 'Unsafe task');
  const notes = 'Plain text\n<img src=x onerror="window.executed = true"><script>window.executed = true</script>\n[bad](javascript:alert(1)) ![r](https://untrusted.example/a.png)\n\uE000x1\uE001';
  await page.evaluate(([id, text]) => window.GoalOrganogramAgent.callTool('set_notes', { nodeId: id, notes: text }), [nodeId!, notes] as const);
  const preview = details.locator('[data-notes-preview]');
  await expect(preview).toContainText('<img src=x');
  await expect(preview.locator('img, script, input, a[href^="javascript"]')).toHaveCount(0);
  expect(await page.evaluate(() => window.executed)).toBeUndefined();
});

test('undo and redo cover typing, deleted tasks and closed goals', async ({ page }) => {
  const { nodeId, card, details } = await openTask(page, 'Undo task');
  const undo = page.getByRole('button', { name: 'Undo', exact: true });
  const redo = page.getByRole('button', { name: 'Redo', exact: true });
  await expect(redo).toBeDisabled();

  // A run of typing is one step, also from inside the field.
  const text = details.locator('[data-notes-input]');
  await text.click();
  await page.keyboard.type('Typed in one go');
  await page.keyboard.press('ControlOrMeta+z');
  await expect(text).toHaveValue('');
  await page.keyboard.press('ControlOrMeta+Shift+z');
  await expect(text).toHaveValue('Typed in one go');

  // A deleted task comes back with its notes, after the deletion was saved.
  await card.locator('[data-node-delete]').click();
  await expect(card).toHaveCount(0);
  await expect(page.locator('#save-status')).toHaveText('Saved to file');
  await undo.click();
  await expect(card).toBeVisible();
  await expect(details.locator('[data-notes-preview]')).toHaveText('Typed in one go');
  await redo.click();
  await expect(card).toHaveCount(0);
  await undo.click();

  // A change made elsewhere meanwhile survives the undo.
  await card.locator('[data-node-toggle]').click();
  await expect(card).toContainText('100%');
  await expect(page.locator('#save-status')).toHaveText('Saved to file');
  const saved = await (await page.request.get('/api/workspace')).json();
  const tree = saved.workspace.tabs.find((tab: Workspace['tabs'][number]) => JSON.stringify(tab).includes(nodeId!)).tree;
  tree.children.push({ id: `node_elsewhere_${Date.now()}`, title: 'Added elsewhere', children: [] });
  const put = await page.request.put('/api/workspace', { data: saved });
  expect(put.status()).toBe(200);
  const elsewhere = page.locator('[data-node-card]', { hasText: 'Added elsewhere' });
  await expect(elsewhere).toBeVisible();
  await undo.click();
  await expect(card).toContainText('0%');
  await expect(elsewhere).toBeVisible();

  // A closed goal comes back and is shown.
  const tab = page.locator('.goal-tab.is-active');
  const tabId = await tab.getAttribute('data-tab-id');
  await tab.locator('[data-close-tab]').click();
  await page.getByRole('button', { name: 'Confirm' }).click();
  await expect(page.locator(`[data-tab-id="${tabId}"]`)).toHaveCount(0);
  await undo.click();
  await expect(page.locator(`[data-tab-id="${tabId}"]`)).toHaveClass(/is-active/);
  await expect(card).toBeVisible();
});

test('an open card can be resized, and keeps its size', async ({ page }) => {
  const { nodeId, card, details } = await openTask(page, 'Resize task');
  const handle = details.locator('[data-node-resize="right"]');
  const before = (await details.boundingBox())!;
  const grip = (await handle.boundingBox())!;
  const start = { x: grip.x + grip.width / 2, y: grip.y + grip.height / 2 };
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(start.x + 60, start.y + 80, { steps: 4 });
  await page.mouse.up();
  const after = (await details.boundingBox())!;
  // The corner follows the pointer, whatever the zoom.
  expect(Math.abs(after.x + after.width - (before.x + before.width + 60))).toBeLessThan(3);
  expect(Math.abs(after.height - (before.height + 80))).toBeLessThan(3);

  await page.reload();
  await card.locator(`[data-node-title="${nodeId}"]`).click();
  await expect.poll(async () => Math.abs((await details.boundingBox())!.width - after.width)).toBeLessThan(3);
  // Pan the map so the corner is clear of the toolbar; the card stays open.
  await page.mouse.move(20, 600);
  await page.mouse.down();
  await page.mouse.move(20, 350, { steps: 4 });
  await page.mouse.up();
  await handle.dblclick();
  await expect.poll(async () => Math.abs((await details.boundingBox())!.width - before.width)).toBeLessThan(3);

  // The left corner works too, the other way round.
  const left = (await details.locator('[data-node-resize="left"]').boundingBox())!;
  await page.mouse.move(left.x + left.width / 2, left.y + left.height / 2);
  await page.mouse.down();
  await page.mouse.move(left.x + left.width / 2 - 40, left.y + left.height / 2, { steps: 4 });
  await page.mouse.up();
  expect(Math.abs((await details.boundingBox())!.width - (before.width + 80))).toBeLessThan(3);
});

test('notes cannot smuggle HTML in through a checkbox', async ({ page }) => {
  const { nodeId, details } = await openTask(page, 'Untrusted notes');
  const notes = '[link](https://example.com "a\n[ ] <img src=x onerror=window.smuggled=1><b data-smuggled>b</b>")\n\n- [ ] Real step';
  await page.evaluate(([nodeId, notes]) => window.GoalOrganogramAgent.callTool('set_notes', { nodeId, notes }), [nodeId!, notes] as const);
  const preview = details.locator('[data-notes-preview]');
  await expect(preview.getByRole('link', { name: 'link' })).toBeVisible();
  await expect(preview.locator('[data-note-check]')).toHaveCount(1);
  await expect(preview.locator('img, [data-smuggled]')).toHaveCount(0);
  // Nothing of the broken-out title shows up as text.
  await expect(preview.locator('p').first()).toHaveText('link');
});

test('card buttons name their task, so a screen reader can tell the cards apart', async ({ page }) => {
  const { nodeId, card } = await openTask(page, 'Labelled task');
  const shortId = (await savedTask(page, nodeId))?.shortId;
  expect(shortId).toMatch(/^gl_[a-z]{3}\d*$/);
  await expect(card.locator(`[data-node-toggle="${nodeId}"]`)).toHaveAttribute('aria-label', `Mark ${shortId} complete`);
  await expect(card.locator(`[data-node-add="${nodeId}"]`)).toHaveAttribute('aria-label', `Add sub-task to ${shortId}`);
  await expect(card.locator(`[data-node-attach="${nodeId}"]`)).toHaveAttribute('aria-label', `Attach files to ${shortId}`);
  await expect(card.locator(`[data-node-delete="${nodeId}"]`)).toHaveAttribute('aria-label', `Delete ${shortId}`);
  await card.locator(`[data-node-toggle="${nodeId}"]`).click();
  await expect(card.locator(`[data-node-toggle="${nodeId}"]`)).toHaveAttribute('aria-label', `Mark ${shortId} incomplete`);
});
