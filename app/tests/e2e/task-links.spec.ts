import { test, expect } from '@playwright/test';
import type { Page } from '@playwright/test';

const saved = (page: Page) => expect(page.locator('#save-status')).toHaveText('Saved to file');
const cli = (page: Page, command: string) => page.evaluate(command => window.GoalOrganogramAgent.execCLI(command), command);
const card = (page: Page, title: string) => page.locator('[data-node-card]', { hasText: title });
const shortIdOf = (page: Page, title: string) => card(page, title).locator('button[data-copy-text^="gl_"]').getAttribute('data-copy-text');
const tab = (page: Page, title: string) => page.locator('#tabs-container [data-select-tab]', { hasText: title });

test('a task link in notes is a README-style link that shows the task, even in another goal', async ({ page, context }) => {
  await page.goto('/');
  await saved(page);
  const stamp = Date.now();
  const [targetGoal, sourceGoal] = [`Link target goal ${stamp}`, `Link source goal ${stamp}`];
  const [target, source, doomed] = [`Target task ${stamp}`, `Source task ${stamp}`, `Doomed task ${stamp}`];

  await cli(page, `goaal goal create "${targetGoal}"`);
  await cli(page, `goaal task add "${target}"`);
  const targetId = await card(page, target).getAttribute('data-node-card');
  const targetShortId = await shortIdOf(page, target);
  expect(targetShortId).toMatch(/^gl_[a-z]{3}\d*$/);
  // The card has a button to copy its ID, and no separate link button.
  await expect(card(page, target).locator('[data-copy-link]')).toHaveCount(0);
  await expect(card(page, target).getByRole('button', { name: /Copy task link/ })).toHaveCount(0);
  await expect(card(page, target).getByRole('button', { name: `Copy task ID ${targetShortId}` })).toBeVisible();

  // In another goal: a task whose notes link to it by short ID, by internal ID and with no text,
  // to a task that is then deleted, and to a normal #anchor. A bare ID and code stay text.
  await cli(page, `goaal goal create "${sourceGoal}"`);
  await cli(page, `goaal task add "${doomed}"`);
  const doomedShortId = await shortIdOf(page, doomed);
  await cli(page, `goaal task add "${source}"`);
  const sourceId = await card(page, source).getAttribute('data-node-card');
  const notes = [
    `[See design](#${targetShortId})`, `[By ID](#${targetId})`, `[](#${targetShortId})`,
    `[Old plan](#${doomedShortId})`, '[Top](#top)', `Bare #${targetShortId}`, `\`[Code](#${targetShortId})\``,
  ].join('\n\n');
  await page.evaluate(([nodeId, notes]) => window.GoalOrganogramAgent.callTool('set_notes', { nodeId, notes }), [sourceId!, notes] as const);
  await cli(page, `goaal task delete ${doomedShortId}`);
  await expect(card(page, doomed)).toHaveCount(0);
  await saved(page);

  await card(page, source).locator(`[data-node-title="${sourceId}"]`).click();
  const preview = page.locator(`[data-node-details="${sourceId}"] [data-notes-preview]`);
  const links = preview.locator('button[data-task-link]');
  await expect(links).toHaveCount(3);
  // The writer's text is shown as written; empty text shows the task's title. No icon.
  await expect(links.nth(0)).toHaveText('See design');
  await expect(links.nth(1)).toHaveText('By ID');
  await expect(links.nth(2)).toHaveText(target);
  for (const index of [0, 1, 2]) await expect(links.nth(index)).toHaveAttribute('data-task-node', targetId!);
  await expect(preview.locator('svg')).toHaveCount(0);
  await expect(links.first()).not.toHaveAttribute('href');
  // A deleted task keeps the text, marked as missing.
  const missing = preview.locator('.task-link-missing');
  await expect(missing).toHaveText('Old plan');
  await expect(missing).toHaveAttribute('title', 'This task was deleted, or it is not shared with you.');
  // Other anchors stay normal links; a bare ID and code stay text.
  await expect(preview.locator('a[href="#top"]')).toHaveText('Top');
  await expect(preview).toContainText(`Bare #${targetShortId}`);
  await expect(preview.locator('code')).toHaveText(`[Code](#${targetShortId})`);

  // The keyboard opens a link: its goal opens and the task is highlighted, with no new tab.
  const pages = context.pages().length;
  const url = page.url();
  await links.nth(0).focus();
  await page.keyboard.press('Enter');
  await expect(tab(page, targetGoal)).toHaveAttribute('aria-selected', 'true');
  await expect(card(page, target)).toHaveAttribute('data-highlighted', 'true');
  await expect(card(page, target)).toBeInViewport();
  expect(context.pages().length).toBe(pages);
  expect(page.url()).toBe(url);

  // The linked task lists the task that links to it, with its goal; clicking goes back.
  await card(page, target).locator(`[data-node-title="${targetId}"]`).click();
  const backlinks = page.locator(`[data-node-details="${targetId}"] [data-backlinks]`);
  await expect(backlinks).toContainText('Linked from');
  await expect(backlinks.locator('[data-backlink]')).toHaveCount(1);
  await expect(backlinks.locator('[data-backlink]')).toContainText(source);
  await expect(backlinks.locator('[data-backlink]')).toContainText(sourceGoal);
  await backlinks.locator(`[data-backlink="${sourceId}"]`).click();
  await expect(tab(page, sourceGoal)).toHaveAttribute('aria-selected', 'true');
  await expect(card(page, source)).toHaveAttribute('data-highlighted', 'true');

  // A link with no text shows the task's new title after a rename; written text stays.
  // A task's short ID also names its goal.
  await page.evaluate(([nodeId, tabId, title]) => window.GoalOrganogramAgent.callTool('rename_node', { nodeId, tabId, title }), [targetId!, targetShortId!, `Renamed ${stamp}`] as const);
  // Its editor is still open from before.
  const sourceLinks = page.locator(`[data-node-details="${sourceId}"] button[data-task-link]`);
  await expect(sourceLinks.nth(2)).toHaveText(`Renamed ${stamp}`);
  await expect(sourceLinks.nth(0)).toHaveText('See design');
  await saved(page);
});
