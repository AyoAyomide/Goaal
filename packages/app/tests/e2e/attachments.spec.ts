import { test, expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import type { Workspace } from '../../../server/src/shared/types.ts';

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a9XcAAAAASUVORK5CYII=', 'base64');
async function editor(page: Page, title: string) {
  const card = page.locator('[data-node-card]', { has: page.locator('[data-node-title]', { hasText: title }) });
  const id = await card.getAttribute('data-node-card');
  await card.locator('[data-node-title]').click();
  return page.locator(`[data-node-details="${id}"]`);
}

test('task attachments render Markdown and highlighted scripts, preview images, download, and persist', async ({ page }) => {
  await page.goto('/');
  // Until the saved goals have loaded, loading them can switch back to another goal.
  await expect(page.locator('#save-status')).toHaveText('Saved to file');
  await page.evaluate(() => window.GoalOrganogramAgent.execCLI('goaal goal create "Files goal"'));
  await page.evaluate(() => window.GoalOrganogramAgent.execCLI('goaal task add "Files task"'));
  const card = page.locator('[data-node-card]', { has: page.locator('[data-node-title]', { hasText: 'Files task' }) });
  const chooserEvent = page.waitForEvent('filechooser');
  await card.locator('[data-node-attach]').click();
  const chooser = await chooserEvent;
  expect(chooser.isMultiple()).toBe(true);
  let details = card.locator('[data-node-details]');
  // The paperclip opens the Attachments tab.
  await expect(details.getByRole('tab', { name: 'Attachments' })).toHaveAttribute('aria-selected', 'true');
  const code = 'const message = "<script>window.executed = true</script>";\n\tconsole.log(message);\n';
  const markdown = '# Project plan\n\n**Important** and _clear_.\n\n- [x] Done\n- Next\n\n| Task | State |\n| --- | --- |\n| Build | Ready |\n\n```js\nconst result = 42;\n```\n\n<script>window.executed = true</script>\n\n[Bad](javascript:alert(1))\n\n![Remote](https://untrusted.example/track.png)';
  const external: string[] = [];
  page.on('request', request => { if (request.url().startsWith('https://untrusted.example')) external.push(request.url()); });
  await chooser.setFiles([
    { name: 'script.js', mimeType: 'text/javascript', buffer: Buffer.from(code) },
    { name: 'plan.md', mimeType: 'text/markdown', buffer: Buffer.from(markdown) },
    { name: 'pixel.png', mimeType: 'image/png', buffer: png },
  ]);
  await expect(details.locator('[data-attachment-id]')).toHaveCount(3);
  await details.getByRole('button', { name: 'Preview script.js', exact: true }).click();
  let dialog = page.getByRole('dialog', { name: 'Preview script.js', exact: true });
  await expect(dialog.locator('pre code')).toHaveText(code);
  await expect(dialog.locator('.hljs-keyword').first()).toHaveText('const');
  await expect(dialog.locator('pre')).toHaveCSS('white-space', 'pre');
  const downloadEvent = page.waitForEvent('download');
  await dialog.getByRole('button', { name: 'Download', exact: true }).click();
  const download = await downloadEvent;
  expect(download.suggestedFilename()).toBe('script.js');
  const stream = await download.createReadStream();
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(chunk);
  expect(Buffer.concat(chunks).toString()).toBe(code);
  await dialog.getByRole('button', { name: 'Close preview' }).click();
  await details.getByRole('button', { name: 'Preview plan.md', exact: true }).click();
  dialog = page.getByRole('dialog', { name: 'Preview plan.md', exact: true });
  await expect(dialog.getByRole('heading', { name: 'Project plan' })).toBeVisible();
  await expect(dialog.locator('strong')).toHaveText('Important');
  await expect(dialog.locator('table td').first()).toHaveText('Build');
  await expect(dialog.locator('input[type=checkbox]')).toBeChecked();
  await expect(dialog.locator('input[type=checkbox]')).toBeDisabled();
  await expect(dialog.locator('a[href^="javascript:"]')).toHaveCount(0);
  await expect(dialog.locator('img')).toHaveCount(0);
  expect(await page.evaluate(() => window.executed)).toBeUndefined();
  expect(external).toEqual([]);
  await page.evaluate(() => document.documentElement.classList.add('dark'));
  await expect(dialog).toHaveCSS('background-color', 'rgb(23, 23, 23)');
  await page.keyboard.press('Escape');
  await details.getByRole('button', { name: 'Preview pixel.png', exact: true }).click();
  dialog = page.getByRole('dialog', { name: 'Preview pixel.png', exact: true });
  await expect.poll(() => dialog.locator('img').evaluate(image => (image as HTMLImageElement).naturalWidth)).toBe(1);
  await dialog.getByRole('button', { name: 'Close preview' }).click();
  await page.reload();
  details = await editor(page, 'Files task');
  await expect(details.locator('[data-attachment-id]')).toHaveCount(3);
  // Notes come first; the attachments are in their own tab, with a count.
  await expect(details.locator('[data-attachment-id]').first()).toBeHidden();
  await expect(details.getByRole('tab', { name: 'Attachments' })).toHaveText('Attachments3');
  await details.getByRole('tab', { name: 'Attachments' }).click();
  // Pan the map so the list is clear of the toolbar; the card stays open.
  await page.mouse.move(20, 600);
  await page.mouse.down();
  await page.mouse.move(20, 350, { steps: 4 });
  await page.mouse.up();
  await details.getByRole('button', { name: 'Remove plan.md', exact: true }).click();
  await expect(details.locator('[data-attachment-id]')).toHaveCount(2);
});

test('goal attachments work and unsupported files leave attachments unchanged', async ({ page }) => {
  await page.goto('/');
  // Until the saved goals have loaded, loading them can switch back to another goal.
  await expect(page.locator('#save-status')).toHaveText('Saved to file');
  await page.evaluate(() => window.GoalOrganogramAgent.execCLI('goaal goal create "Goal documents"'));
  const details = await editor(page, 'Goal documents');
  await details.getByRole('tab', { name: 'Attachments' }).click();
  await details.locator('input[type=file]').setInputFiles({ name: 'README.md', mimeType: 'text/markdown', buffer: Buffer.from('# Goal notes') });
  await expect(details.locator('[data-attachment-id]')).toHaveCount(1);
  await details.locator('input[type=file]').setInputFiles({ name: 'unsafe.svg', mimeType: 'image/svg+xml', buffer: Buffer.from('<svg/>') });
  await expect(page.getByText('Unsupported file.', { exact: false })).toBeVisible();
  await expect(details.locator('[data-attachment-id]')).toHaveCount(1);
});

test('images are saved as their own files, served back, and included in exports', async ({ page, request }) => {
  await page.goto('/');
  // Until the saved goals have loaded, loading them can switch back to another goal.
  await expect(page.locator('#save-status')).toHaveText('Saved to file');
  await expect(page.locator('#save-status')).toHaveText('Saved to file');
  const title = `Image goal ${Date.now()}`;
  await page.evaluate(title => window.GoalOrganogramAgent.execCLI(`goaal goal create "${title}"`), title);
  const details = await editor(page, title);
  await details.getByRole('tab', { name: 'Attachments' }).click();
  await details.locator('input[type=file]').setInputFiles({ name: 'pixel.png', mimeType: 'image/png', buffer: png });
  await expect(details.locator('[data-attachment-id]')).toHaveCount(1);
  await expect(page.locator('#save-status')).toHaveText('Saved to file');

  const { workspace }: { workspace: Workspace } = await (await request.get('/api/workspace')).json();
  const [image] = workspace.tabs.find(tab => tab.tree.title === title)!.tree.attachments!;
  expect(image.content).toBeUndefined();
  expect(image.sha256).toMatch(/^[a-f0-9]{64}$/);
  const served = await request.get(`/api/attachments/${image.sha256}`);
  expect(served.headers()['content-type']).toBe('image/png');
  expect(Buffer.from(await served.body())).toEqual(png);

  const downloadEvent = page.waitForEvent('download');
  await details.getByRole('button', { name: 'Download pixel.png', exact: true }).click();
  const download = await downloadEvent;
  expect(download.suggestedFilename()).toBe('pixel.png');
  const chunks: Buffer[] = [];
  for await (const chunk of await download.createReadStream()) chunks.push(chunk);
  expect(Buffer.concat(chunks)).toEqual(png);

  await page.keyboard.press('Escape');
  await page.locator('#workspace-menu summary').click();
  const exportEvent = page.waitForEvent('download');
  await page.locator('#btn-export').click();
  const exported: Buffer[] = [];
  for await (const chunk of await (await exportEvent).createReadStream()) exported.push(chunk);
  const backup: { workspace: Workspace } = JSON.parse(Buffer.concat(exported).toString());
  const [inline] = backup.workspace.tabs.find(tab => tab.tree.title === title)!.tree.attachments!;
  expect(inline.sha256).toBeUndefined();
  expect(inline.content).toBe(png.toString('base64'));

  const upload = (data: Buffer) => ({ headers: { 'Content-Type': 'application/octet-stream' }, data });
  expect((await request.post('/api/attachments', upload(Buffer.from('<svg/>')))).status()).toBe(400);
  expect((await request.post('/api/attachments', { ...upload(png), headers: { 'Content-Type': 'application/octet-stream', Origin: 'https://example.com' } })).status()).toBe(403);
  expect((await request.get(`/api/attachments/${'0'.repeat(64)}`)).status()).toBe(404);
  expect((await request.get('/api/attachments/..%2Fworkspace.json')).status()).toBe(404);
});

test('the viewer goes through all attachments with its arrows and the arrow keys', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('#save-status')).toHaveText('Saved to file');
  await page.evaluate(() => window.GoalOrganogramAgent.execCLI('goaal goal create "Gallery goal"'));
  const details = await editor(page, 'Gallery goal');
  await details.getByRole('tab', { name: 'Attachments' }).click();
  await expect(details.getByRole('button', { name: 'Attach files' })).toContainText('Drop files here');
  const input = details.locator('input[type=file]');
  await input.setInputFiles({ name: 'one.png', mimeType: 'image/png', buffer: png });
  const tile = details.locator('[data-attachment-id]');
  await expect.poll(() => tile.first().locator('img').evaluate(image => (image as HTMLImageElement).naturalWidth)).toBe(1);

  // Alone, there is nowhere to go.
  await details.getByRole('button', { name: 'Preview one.png' }).click();
  await expect(page.getByRole('dialog', { name: 'Preview one.png' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Next attachment' })).toHaveCount(0);
  await page.keyboard.press('ArrowRight');
  await expect(page.getByRole('dialog', { name: 'Preview one.png' })).toBeVisible();
  await page.keyboard.press('Escape');

  await input.setInputFiles([
    { name: 'two.md', mimeType: 'text/markdown', buffer: Buffer.from('# Second') },
    { name: 'three.js', mimeType: 'text/javascript', buffer: Buffer.from('const third = 3;') },
  ]);
  await expect(tile).toHaveCount(3);
  await expect(tile.nth(2)).toContainText('const third = 3;');
  await details.getByRole('button', { name: 'Preview one.png' }).click();
  const viewer = (name: string) => page.getByRole('dialog', { name: `Preview ${name}` });
  await expect(viewer('one.png')).toContainText('1 of 3');
  // Its layout size, which the opening animation does not change.
  const size = (name: string) => viewer(name).evaluate(element => [(element as HTMLElement).offsetWidth, (element as HTMLElement).offsetHeight]);
  const before = await size('one.png');
  await page.getByRole('button', { name: 'Next attachment' }).click();
  await expect(viewer('two.md').getByRole('heading', { name: 'Second' })).toBeVisible();
  await expect(viewer('two.md')).toContainText('2 of 3');
  expect(await size('two.md')).toEqual(before);
  await page.keyboard.press('ArrowRight');
  await expect(viewer('three.js')).toContainText('3 of 3');
  // Round to the first, and back.
  await page.keyboard.press('ArrowRight');
  await expect(viewer('one.png')).toBeVisible();
  await page.getByRole('button', { name: 'Previous attachment' }).click();
  await expect(viewer('three.js')).toBeVisible();
  // The keys also work after a click in the file, and Escape closes only the viewer.
  await viewer('three.js').locator('.attachment-stage').click({ position: { x: 300, y: 300 } });
  await page.keyboard.press('ArrowLeft');
  await expect(viewer('two.md')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(viewer('two.md')).toBeHidden();
  await expect(details).toBeVisible();
});
