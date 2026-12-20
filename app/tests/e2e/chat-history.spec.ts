import { test, expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { createChatRepository } from '../../../cli/server/chat-repository.ts';
import { callChatTool } from '../../../cli/server/chat-tools.ts';

const chats = createChatRepository('.test-data');
// .test-data is kept between runs, so goal names must differ each time.
const run = Date.now();
const [SILENT, CHATTY, BUSY] = [`Silent goal ${run}`, `Chatty goal ${run}`, `Busy goal ${run}`];

// Goals are made in the app and reach the file a moment later.
async function createGoal(page: Page, title: string): Promise<void> {
  await page.evaluate(name => window.GoalOrganogramAgent.execCLI(`goaal goal create "${name}"`), title);
  await expect.poll(async () => (await chats.workspace.read()).workspace?.tabs.some(tab => tab.tree.title === title)).toBe(true);
}

async function goal(title: string) {
  const found = (await chats.workspace.read()).workspace!.tabs.find(tab => tab.tree.title === title);
  return found!;
}

async function startChat(taskId: string, request: string): Promise<void> {
  await callChatTool(chats, 'goaal_chat_create_thread', { taskId, userId: 'sam', request, acceptanceCriteria: ['Done'] });
}

async function addMessage(taskId: string, body: string): Promise<void> {
  await callChatTool(chats, 'goaal_chat_append_message', { taskId, authorKind: 'user', authorId: 'sam', type: 'answer', body, clientRequestId: randomUUID() });
}

test('the chat icon opens the history of the goal on screen', async ({ page }) => {
  await page.goto('/');
  await createGoal(page, SILENT);
  await createGoal(page, CHATTY);
  const { tree } = await goal(CHATTY);
  await startChat(tree.id, 'Please **build** it.\n\n<img src=x onerror="window.executed = true">');

  // The icon sits at the bottom right, in the zoom bar, after its other buttons.
  const icon = page.getByRole('button', { name: 'Chat history', exact: true });
  const box = (await icon.boundingBox())!;
  const zoom = (await page.locator('#btn-center').boundingBox())!;
  const { width, height } = page.viewportSize()!;
  expect(width - (box.x + box.width)).toBeLessThan(32);
  expect(height - (box.y + box.height)).toBeLessThan(96);
  expect(box.y).toBe(zoom.y);
  expect(box.x).toBeGreaterThanOrEqual(zoom.x + zoom.width);

  await icon.click();
  const panel = page.getByRole('dialog', { name: 'Chat history' });
  const messages = panel.locator('[data-chat-message]');
  await expect(messages).toHaveCount(1);
  // The open panel leaves the bar usable.
  const opened = (await panel.boundingBox())!;
  expect(opened.y + opened.height).toBeLessThanOrEqual(box.y);
  await expect(messages.first()).toContainText('You');
  await expect(messages.first().locator('strong')).toHaveText('build');
  await expect(messages.locator('img')).toHaveCount(0);
  expect(await page.evaluate(() => window.executed)).toBeUndefined();

  // A new message appears without reopening.
  await addMessage(tree.id, 'One more thing');
  await expect(messages).toHaveCount(2);
  await expect(messages.last()).toContainText('One more thing');

  // An agent's messages carry its name and provider.
  await callChatTool(chats, 'goaal_chat_claim_task', { taskId: tree.id, expectedRevision: 1, providerHandle: 'claude', agentName: 'max' });
  await expect(messages).toHaveCount(3);
  await expect(messages.last()).toContainText('max');
  await expect(messages.last()).toContainText('@claude');

  // Switching goals switches the history; Escape closes it.
  await page.getByRole('tab', { name: new RegExp(SILENT) }).click();
  await expect(panel).toContainText('No chats for this goal yet');
  await expect(messages).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(panel).toHaveCount(0);
  await expect(icon).toBeFocused();
});

test('several chats are listed first, and a long one opens at its latest message', async ({ page }) => {
  await page.goto('/');
  await createGoal(page, BUSY);
  await page.evaluate(() => window.GoalOrganogramAgent.execCLI('goaal task add "First milestone"'));
  await expect(page.locator('#save-status')).toHaveText('Saved to file');
  const { tree } = await goal(BUSY);
  const milestone = tree.children![0];
  await startChat(milestone.id, 'Short chat');
  await startChat(tree.id, 'Long chat');
  for (let index = 1; index <= 90; index++) await addMessage(tree.id, `Message number ${index}`);

  await page.setViewportSize({ width: 375, height: 812 });
  await page.getByRole('button', { name: 'Chat history', exact: true }).click();
  const panel = page.getByRole('dialog', { name: 'Chat history' });
  expect(await panel.boundingBox()).toEqual({ x: 0, y: 0, width: 375, height: 812 });
  await expect(panel.getByRole('listitem')).toHaveCount(2);
  await panel.getByRole('button', { name: new RegExp(BUSY) }).click();
  await expect(panel.locator('[data-chat-message]')).toHaveCount(91);
  await expect(panel.getByText('Message number 90', { exact: true })).toBeInViewport();

  // Reading older messages is not interrupted by a new one.
  const scroller = panel.getByRole('region', { name: 'Messages' });
  await scroller.evaluate(el => { el.scrollTop = 0; });
  await addMessage(tree.id, 'Message number 91');
  await expect(panel.locator('[data-chat-message]')).toHaveCount(92);
  expect(await scroller.evaluate(el => el.scrollTop)).toBe(0);

  await panel.getByRole('button', { name: 'Back to all chats' }).click();
  await panel.getByRole('button', { name: new RegExp(milestone.title) }).click();
  await expect(panel.locator('[data-chat-message]')).toHaveCount(1);
  await panel.getByRole('button', { name: 'Close chat history' }).click();
  await expect(panel).toHaveCount(0);
});

test('chat history explains an older goaal and a failed load', async ({ page }) => {
  await page.goto('/');
  let status = 404;
  await page.route('**/api/chats?*', route => route.fulfill({ status, json: { error: 'x' } }));
  await page.getByRole('button', { name: 'Chat history', exact: true }).click();
  const alert = page.getByRole('dialog', { name: 'Chat history' }).getByRole('alert');
  await expect(alert).toContainText('Update goaal');
  status = 500;
  await expect(alert).toContainText('Could not load the chats');
  await page.unroute('**/api/chats?*');
  await expect(alert).toHaveCount(0);
});
