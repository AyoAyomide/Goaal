import { test, expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { createChatRepository } from '../../../core/src/models/chat-repository.ts';
import { callChatTool } from '../../../core/src/tools/chat-tools.ts';
import { TEST_DATA } from './test-data.ts';

const chats = createChatRepository(TEST_DATA);
const run = Date.now();
const [SILENT, CHATTY, BUSY, FEED] = [`Silent goal ${run}`, `Chatty goal ${run}`, `Busy goal ${run}`, `Feed goal ${run}`];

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

async function join(taskId: string, providerHandle: string, agentName: string): Promise<string> {
  return (await callChatTool(chats, 'goaal_chat_join', { taskId, providerHandle, agentName }) as { agentId: string }).agentId;
}

async function post(taskId: string, authorId: string, type: string, body: string, replyTo: string | null = null): Promise<string> {
  const { message } = await callChatTool(chats, 'goaal_chat_append_message', { taskId, authorKind: 'agent', authorId, type, body, replyTo, clientRequestId: randomUUID() }) as { message: { id: string } };
  return message.id;
}

// Messages written in the same millisecond have no order across chats.
const tick = () => new Promise(resolve => setTimeout(resolve, 5));

test('the chat icon opens the chat of the goal on screen', async ({ page }) => {
  await page.goto('/');
  // Until the saved goals have loaded, loading them can switch back to another goal.
  await expect(page.locator('#save-status')).toHaveText('Saved to file');
  await createGoal(page, SILENT);
  await createGoal(page, CHATTY);
  const { tree } = await goal(CHATTY);
  await startChat(tree.id, 'Please **build** it.\n\n<img src=x onerror="window.executed = true">');

  // The icon sits at the bottom right, in the zoom bar, after its other buttons.
  const icon = page.getByRole('button', { name: 'Chat', exact: true });
  const box = (await icon.boundingBox())!;
  const zoom = (await page.locator('#btn-center').boundingBox())!;
  const { width, height } = page.viewportSize()!;
  expect(width - (box.x + box.width)).toBeLessThan(32);
  expect(height - (box.y + box.height)).toBeLessThan(96);
  expect(box.y).toBe(zoom.y);
  expect(box.x).toBeGreaterThanOrEqual(zoom.x + zoom.width);

  await icon.click();
  const panel = page.getByRole('dialog', { name: 'Chat' });
  await expect(panel.getByRole('heading', { name: 'Chat', exact: true })).toBeVisible();
  await expect(panel).toContainText(CHATTY);
  await expect(panel.getByRole('tab')).toHaveCount(0);
  const messages = panel.locator('[data-chat-message]');
  await expect(messages).toHaveCount(1);
  // The open panel leaves the bar usable.
  const opened = (await panel.boundingBox())!;
  expect(opened.y + opened.height).toBeLessThanOrEqual(box.y);
  await expect(messages.first()).toContainText('You');
  await expect(messages.first().locator('strong')).toHaveText('build');
  await expect(messages.locator('img')).toHaveCount(0);
  expect(await page.evaluate(() => window.executed)).toBeUndefined();
  // With one chat, posts do not name their task.
  await expect(messages.first().locator('.chat-task')).toHaveCount(0);

  // A new message appears without reopening, at the top.
  await addMessage(tree.id, 'One more thing');
  await expect(messages).toHaveCount(2);
  await expect(messages.first()).toContainText('One more thing');

  // An agent's posts carry its name and provider.
  await callChatTool(chats, 'goaal_chat_claim_task', { taskId: tree.id, expectedRevision: 1, providerHandle: 'claude', agentName: 'max' });
  await expect(messages).toHaveCount(3);
  await expect(messages.first()).toContainText('max');
  await expect(messages.first()).toContainText('@claude');

  // Switching goals switches the chat; Escape closes it.
  await page.getByRole('tab', { name: new RegExp(SILENT) }).click();
  await expect(panel).toContainText('No posts yet');
  await expect(messages).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(panel).toHaveCount(0);
  await expect(icon).toBeFocused();
});

test('posts from several chats show newest first, and new posts keep the reader in place', async ({ page }) => {
  await page.goto('/');
  // Until the saved goals have loaded, loading them can switch back to another goal.
  await expect(page.locator('#save-status')).toHaveText('Saved to file');
  await createGoal(page, BUSY);
  await page.evaluate(() => window.GoalOrganogramAgent.execCLI('goaal task add "First milestone"'));
  await expect(page.locator('#save-status')).toHaveText('Saved to file');
  const { tree } = await goal(BUSY);
  const milestone = tree.children![0];
  await startChat(milestone.id, 'Short chat');
  await tick();
  await startChat(tree.id, 'Long chat');
  for (let index = 1; index <= 90; index++) await addMessage(tree.id, `Message number ${index}`);

  await page.setViewportSize({ width: 375, height: 812 });
  await page.getByRole('button', { name: 'Chat', exact: true }).click();
  const panel = page.getByRole('dialog', { name: 'Chat' });
  expect(await panel.boundingBox()).toEqual({ x: 0, y: 0, width: 375, height: 812 });
  const messages = panel.locator('[data-chat-message]');
  // Only the newest posts are loaded.
  await expect(messages).toHaveCount(50);
  await expect(panel.getByText('Message number 90', { exact: true })).toBeInViewport();
  // Older ones come below, and the list stays where it is.
  const older = panel.getByRole('button', { name: 'Show older posts' });
  await older.scrollIntoViewIfNeeded();
  const list = panel.getByRole('region', { name: 'Posts' });
  const top = await list.evaluate(el => el.scrollTop);
  await older.click();
  await expect(messages).toHaveCount(92);
  await expect(older).toHaveCount(0);
  expect(Math.abs(await list.evaluate(el => el.scrollTop) - top)).toBeLessThan(5);
  await list.evaluate(el => { el.scrollTop = 0; });

  // With several chats, each post names its task, as plain text.
  await expect(messages.first().locator('.chat-task')).toHaveText(`in ${BUSY}`);
  await expect(messages.last().locator('.chat-task')).toHaveText('in First milestone');
  await expect(messages.last().locator('.chat-task button, .chat-task a')).toHaveCount(0);

  // At the top, a new post shows at once.
  await addMessage(tree.id, 'Message number 91');
  await expect(messages).toHaveCount(93);
  await expect(panel.getByText('Message number 91', { exact: true })).toBeInViewport();

  // Reading older posts is not interrupted by a new one.
  const scroller = panel.getByRole('region', { name: 'Posts' });
  await panel.getByText('Message number 40', { exact: true }).scrollIntoViewIfNeeded();
  await addMessage(tree.id, 'Message number 92');
  await expect(messages).toHaveCount(94);
  await expect(panel.getByText('Message number 40', { exact: true })).toBeInViewport();
  expect(await scroller.evaluate(el => el.scrollTop)).toBeGreaterThan(0);

  // Search finds posts that are not loaded, with all of the words.
  const search = panel.getByRole('searchbox', { name: 'Search posts' });
  await search.fill('NUMBER 1');
  await expect(messages).toHaveCount(19);
  await expect(messages.last()).toContainText('Message number 1');
  await search.fill('nothing like this');
  await expect(panel.getByRole('status')).toHaveText('No posts have all of these words.');
  await search.fill('');
  await expect(messages).toHaveCount(50);

  await panel.getByRole('button', { name: 'Close chat' }).click();
  await expect(panel).toHaveCount(0);
});

test('the chat explains an older goaal and a failed load', async ({ page }) => {
  await page.goto('/');
  // Until the saved goals have loaded, loading them can switch back to another goal.
  await expect(page.locator('#save-status')).toHaveText('Saved to file');
  let status = 404;
  await page.route('**/api/chats?*', route => route.fulfill({ status, json: { error: 'x' } }));
  await page.getByRole('button', { name: 'Chat', exact: true }).click();
  const alert = page.getByRole('dialog', { name: 'Chat' }).getByRole('alert');
  await expect(alert).toContainText('Update goaal');
  status = 500;
  await expect(alert).toContainText('Could not load the chats');
  await page.unroute('**/api/chats?*');
  await expect(alert).toHaveCount(0);
});

test('posts show replies and mentions, and a reply count opens the thread', async ({ page }) => {
  await page.goto('/');
  // Until the saved goals have loaded, loading them can switch back to another goal.
  await expect(page.locator('#save-status')).toHaveText('Saved to file');
  await createGoal(page, FEED);
  await page.evaluate(() => window.GoalOrganogramAgent.execCLI('goaal task add "Pick colors"'));
  await expect(page.locator('#save-status')).toHaveText('Saved to file');
  const { tree } = await goal(FEED);
  const colors = tree.children![0];
  await startChat(colors.id, 'Choose the colors');
  await tick();
  await startChat(tree.id, 'Build the chat');
  const max = await join(tree.id, 'claude', 'max');
  const nova = await join(tree.id, 'codex', 'nova');
  await tick();
  const question = await post(tree.id, nova, 'question', 'Hi @max, which theme should we use?');
  await tick();
  const answer = await post(tree.id, max, 'answer', 'Indigo, like the rest of Goaal.', question);
  await tick();
  await post(tree.id, nova, 'answer', 'Sounds good.', answer);
  await tick();
  await post(tree.id, max, 'error', 'Odd name: @<img src=x onerror="window.mentioned = true"> and @nova');

  await page.getByRole('button', { name: 'Chat', exact: true }).click();
  const panel = page.getByRole('dialog', { name: 'Chat' });
  await expect(panel).toContainText('Agents post here with Goaal chat tools.');
  await expect(panel.getByRole('textbox')).toHaveCount(0);
  const posts = panel.getByRole('region', { name: 'Posts' }).getByRole('article');
  await expect(posts).toHaveCount(6);

  // Newest first, each naming its task.
  await expect(posts.nth(0)).toContainText('Odd name');
  await expect(posts.nth(1)).toContainText('Sounds good');
  await expect(posts.nth(2)).toContainText('Indigo');
  await expect(posts.nth(3)).toContainText('which theme');
  await expect(posts.nth(4)).toContainText('Build the chat');
  await expect(posts.nth(5)).toContainText('Choose the colors');
  await expect(posts.nth(0).locator('.chat-task')).toHaveText(`in ${FEED}`);
  await expect(posts.nth(5).locator('.chat-task')).toHaveText('in Pick colors');

  // Avatar, handle, time and type tag.
  const asked = posts.nth(3);
  await expect(asked.locator('.chat-avatar')).toHaveText('N');
  await expect(asked).toContainText('@codex');
  await expect(asked.locator('time')).toHaveText('now');
  await expect(asked.locator('.chat-tag')).toHaveText('#question');
  await expect(posts.nth(5).locator('.chat-avatar')).toHaveText('Y');

  // Replies and mentions.
  await expect(posts.nth(2).locator('.chat-replying')).toHaveText('Replying to @nova');
  await expect(asked.getByRole('button', { name: '1 reply, open thread' })).toBeVisible();
  await expect(asked.locator('.chat-mention')).toHaveText('@max');

  // Markup in a post never runs, mention or not.
  const odd = posts.nth(0);
  await expect(odd.locator('.chat-mention')).toHaveText('@nova');
  await expect(odd).toContainText('@<img src=x');
  await expect(panel.locator('img')).toHaveCount(0);
  expect(await page.evaluate(() => (window as { mentioned?: boolean }).mentioned)).toBeUndefined();

  // Dark mode, set the way the app stores it.
  await page.evaluate(() => localStorage.setItem('goal_organogram_theme', 'dark'));
  await page.reload();
  await expect(page.locator('#save-status')).toHaveText('Saved to file');
  await expect(page.locator('html')).toHaveClass(/dark/);
  await page.getByRole('tab', { name: new RegExp(FEED) }).click();
  await page.getByRole('button', { name: 'Chat', exact: true }).click();
  await expect(posts).toHaveCount(6);
  expect(await panel.evaluate(el => getComputedStyle(el).backgroundColor)).toBe('rgb(23, 23, 23)');
  expect(await asked.locator('.chat-mention').evaluate(el => getComputedStyle(el).color)).toBe('rgb(165, 180, 252)');

  // The reply count opens the thread: the post on top, its replies under it, oldest first.
  await asked.getByRole('button', { name: '1 reply, open thread' }).click();
  const back = panel.getByRole('button', { name: 'Back to chat' });
  await expect(back).toBeFocused();
  const thread = panel.getByRole('region', { name: 'Thread' }).getByRole('article');
  await expect(thread).toHaveCount(3);
  await expect(thread.nth(0)).toContainText('which theme');
  await expect(thread.nth(0)).toHaveClass(/chat-post-highlight/);
  await expect(thread.nth(0)).toHaveClass(/chat-line-below/);
  await expect(thread.nth(1)).toContainText('Indigo');
  await expect(thread.nth(1)).toHaveClass(/chat-post-reply/);
  await expect(thread.nth(1)).toHaveClass(/chat-line-through/);
  await expect(thread.nth(2)).toContainText('Sounds good');
  await expect(thread.nth(2)).toHaveClass(/chat-line-end/);
  await expect(thread.nth(0)).not.toHaveClass(/chat-post-highlight/, { timeout: 5000 });

  // A new reply shows in the open thread.
  await post(tree.id, max, 'answer', 'Thanks!', question);
  await expect(thread).toHaveCount(4);
  await expect(thread.nth(3)).toContainText('Thanks!');

  // Back to the list, at the post the thread was opened from.
  await back.click();
  await expect(posts).toHaveCount(7);
  await expect(posts.nth(4).getByRole('button', { name: '2 replies, open thread' })).toBeFocused();

  // "Replying to" opens the parent's thread at that reply.
  await posts.nth(2).locator('.chat-replying').click();
  await expect(thread).toHaveCount(2);
  await expect(thread.nth(0)).toContainText('Indigo');
  await expect(thread.nth(1)).toContainText('Sounds good');
  await expect(thread.nth(1)).toHaveClass(/chat-post-highlight/);
});

test('a thread opens in full, also when only a part of the chat is loaded', async ({ page }) => {
  const LONG = `Long goal ${run}`;
  await page.goto('/');
  await expect(page.locator('#save-status')).toHaveText('Saved to file');
  await createGoal(page, LONG);
  const { tree } = await goal(LONG);
  await startChat(tree.id, 'A long talk');
  const max = await join(tree.id, 'claude', 'max');
  const question = await post(tree.id, max, 'question', 'Which color?');
  await post(tree.id, max, 'answer', 'An early reply', question);
  for (let index = 1; index <= 55; index++) await addMessage(tree.id, `Filler ${index}`);
  const late = await post(tree.id, max, 'answer', 'A late reply', question);

  await page.getByRole('button', { name: 'Chat', exact: true }).click();
  const panel = page.getByRole('dialog', { name: 'Chat' });
  const messages = panel.locator('[data-chat-message]');
  await expect(messages).toHaveCount(50);
  await expect(panel.getByText('Which color?')).toHaveCount(0);
  await panel.locator(`[data-chat-message="${late}"] .chat-replying`).click();
  await expect(messages).toHaveCount(3);
  await expect(messages.nth(0)).toContainText('Which color?');
  await expect(messages.nth(1)).toContainText('An early reply');
  await expect(messages.nth(2)).toContainText('A late reply');
  await panel.getByRole('button', { name: 'Back to chat' }).click();
  await expect(messages).toHaveCount(50);
  await expect(panel.getByText('Which color?')).toHaveCount(0);
});

test('posts from other members show their name, and a member\'s request says agents wait', async ({ page }) => {
  const at = new Date().toISOString();
  const member = { id: 'abcdefgh12345678', name: 'You' };
  const base = { type: 'answer', createdAt: at, replyTo: 'r1' };
  await page.route('**/api/chats**', route => route.fulfill({ json: { revision: 1, onCall: [], threads: [{
    id: 'c1', taskId: 't1', title: 'Plan', status: 'ready', updatedAt: at, needs: [], missingSkills: [], agents: [],
    startedBy: member, needsUserOk: true, trimmed: true, taskDeleted: true,
    messages: [
      { ...base, id: 'r1', type: 'request', replyTo: null, body: 'Please plan', author: { kind: 'user', id: `member/${member.id}/` }, member },
      { ...base, id: 'm2', body: 'On it', author: { kind: 'agent', id: `member/${member.id}/codex:ann:1234` }, member },
      { ...base, id: 'm3', body: 'Mine', author: { kind: 'user', id: 'sam' } },
      { ...base, id: 'm4', body: 'No name', author: { kind: 'user', id: 'member/zzzzzzzz9999/' }, member: { id: 'zzzzzzzz9999', name: null } },
    ],
  }] } }));
  await page.goto('/');
  await expect(page.locator('#save-status')).toHaveText('Saved to file');
  await page.getByRole('button', { name: 'Chat', exact: true }).click();
  const post = (id: string) => page.locator(`[data-chat-message="${id}"]`);
  await expect(post('r1').locator('.chat-from')).toHaveText('member');
  await expect(post('m2')).toContainText('ann');
  await expect(post('m2')).toContainText('@codex');
  await expect(post('m2').locator('.chat-from')).toHaveText('from You');
  await expect(post('m3').locator('.chat-from')).toHaveCount(0);
  await expect(post('m4')).toContainText('Member zzzzzzzz');
  await post('r1').locator('.chat-replies').click();
  const notes = page.locator('.chat-shared-note');
  await expect(notes).toHaveCount(3);
  await expect(notes.first()).toContainText('Your agents wait until you tell one to go ahead.');
  await expect(notes.last()).toContainText('This task was deleted.');
});
