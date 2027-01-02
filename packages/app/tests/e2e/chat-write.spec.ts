// People write in the chat of a goal: messages to everyone, and comments under a post.
import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { useGoals } from './program.ts';
import { at, fakeGoal, FakeServer, KIM, SAM } from './places-service.ts';

const goals = useGoals();

async function openGoal(page: Page, title: string) {
  await page.goto('/');
  // Until the saved goals have loaded, loading them can switch back to another goal.
  await expect(page.locator('#save-status')).toHaveText('Saved to file');
  await page.evaluate(name => window.GoalOrganogramAgent.execCLI(`goaal goal create "${name}"`), title);
  await expect.poll(async () => (await goals().saved()).workspace?.tabs.some(tab => tab.tree.title === title)).toBe(true);
  return (await goals().saved()).workspace.tabs.find(tab => tab.tree.title === title)!;
}
async function openChat(page: Page) {
  await page.getByRole('button', { name: 'Chat', exact: true }).click();
  return page.getByRole('dialog', { name: 'Chat' });
}
const saved = async (goalId: string): Promise<any[]> => (await goals().api<{ threads: any[] }>('GET', `chats?goalId=${goalId}`)).body.threads.flatMap(thread => thread.messages);
const isWrite = (url: URL) => url.pathname === '/api/chats' && !url.search;

test('a person writes to the whole goal and comments under a post, and others see it at once', async ({ page, browser, baseURL }) => {
  const title = `Write goal ${Date.now()}`;
  const { id, tree } = await openGoal(page, title);
  const panel = await openChat(page);
  await expect(panel).toContainText('Write the first message.');
  const box = panel.getByRole('textbox', { name: 'Message to everyone in this goal' });
  await expect(panel.getByRole('button', { name: 'Send' })).toBeDisabled();
  await box.fill('First line');
  await box.press('Shift+Enter');
  await box.pressSequentially('**Second** line');
  await box.press('Enter');
  await expect(box).toHaveValue('');
  await expect(box).toBeFocused();
  const posts = panel.getByRole('article');
  await expect(posts).toHaveCount(1);
  await expect(posts.first().locator('strong')).toHaveText('Second');
  await expect(posts.first().locator('.chat-tag')).toHaveCount(0);
  await expect.poll(async () => (await saved(id)).map(({ body, author }) => [body, author.kind])).toEqual([['First line\n**Second** line', 'user']]);

  // Someone else has the chat open.
  const context = await browser.newContext({ baseURL });
  const other = await context.newPage();
  await other.goto('/');
  await expect(other.locator('#save-status')).toHaveText('Saved to file');
  await other.locator('#tabs-container').getByText(title).click();
  const theirs = await openChat(other);
  await expect(theirs.getByRole('article')).toHaveCount(1);

  await posts.first().getByRole('button', { name: 'Comment' }).click();
  const comment = panel.getByRole('textbox', { name: 'Comment under your post' });
  await expect(comment).toBeFocused();
  await comment.fill('A comment');
  await panel.getByRole('button', { name: 'Send' }).click();
  await expect(posts).toHaveCount(2);
  await expect(theirs.getByRole('button', { name: '1 reply, open thread' })).toBeVisible();

  // An agent answers in the same thread, and is counted too.
  const { agentId } = await goals().tool('goaal_chat_join', { taskId: tree.id, providerHandle: 'claude', agentName: 'max' });
  await goals().tool('goaal_chat_append_message', { taskId: tree.id, authorKind: 'agent', authorId: agentId, type: 'answer', body: 'From an agent', replyTo: (await saved(id))[0].id, clientRequestId: randomUUID() });
  await expect(posts).toHaveCount(3);
  await expect(theirs.getByRole('button', { name: '2 replies, open thread' })).toBeVisible();
  await posts.last().getByRole('button', { name: 'Comment' }).click();
  await expect(panel.getByRole('textbox', { name: 'Comment under the post of max' })).toBeFocused();
  await context.close();
});

test('a message that was not sent stays, and is saved once after trying again', async ({ page }) => {
  const { id } = await openGoal(page, `Offline goal ${Date.now()}`);
  const panel = await openChat(page);
  const box = panel.getByRole('textbox');
  const failed = panel.getByRole('alert').filter({ hasText: 'Not sent.' });
  const posts = panel.getByRole('article');
  await page.route(isWrite, route => route.abort());
  await box.fill('Only once');
  await box.press('Enter');
  await expect(failed).toContainText('No connection.');
  await page.unroute(isWrite);
  const sent = page.waitForResponse(response => isWrite(new URL(response.url())));
  await failed.getByRole('button', { name: 'Try again' }).click();
  expect((await sent).status()).toBe(200);
  await expect(posts.filter({ hasText: 'Sending…' })).toHaveCount(0);
  await expect(failed).toHaveCount(0);
  await expect(posts).toHaveCount(1);

  // It arrives, and only the answer gets lost: then it is not shown as not sent.
  let lost = false;
  await page.route(isWrite, async route => { await route.fetch(); await route.abort(); lost = true; });
  await box.fill('Arrived');
  await box.press('Enter');
  await expect.poll(() => lost).toBe(true);
  await expect(failed).toHaveCount(0);
  await expect(posts).toHaveCount(2);
  await expect(posts.first()).toHaveText(/Arrived/);
  await expect(posts.first()).not.toContainText('Sending…');
  await page.unroute(isWrite);
  expect((await saved(id)).map(({ body }) => body).sort()).toEqual(['Arrived', 'Only once']);

  // Or it goes back into the box.
  await page.route(isWrite, route => route.fulfill({ status: 429, json: { error: 'Too many messages. Wait a minute.' } }));
  await box.fill('Later');
  await box.press('Enter');
  await expect(failed).toContainText('Too many messages.');
  await failed.getByRole('button', { name: 'Edit' }).click();
  await expect(box).toHaveValue('Later');
  await expect(box).toBeFocused();
  await expect(posts).toHaveCount(2);
});

test('unsent text stays with its goal, and a text that is too long is not cut', async ({ page }) => {
  const first = `Draft one ${Date.now()}`;
  await openGoal(page, first);
  await openGoal(page, `Draft two ${Date.now()}`);
  const panel = await openChat(page);
  const box = panel.getByRole('textbox');
  await box.fill('For the second goal');
  await page.locator('#tabs-container').getByText(first).click();
  await expect(box).toHaveValue('');
  await box.fill('x'.repeat(10_003));
  await expect(panel).toContainText('Too long by 3 characters.');
  await expect(panel.getByRole('button', { name: 'Send' })).toBeDisabled();
  await box.press('Enter');
  await expect(box).toHaveValue('x'.repeat(10_003));
  await page.locator('#tabs-container').getByText('Draft two').last().click();
  await expect(box).toHaveValue('For the second goal');
  await page.keyboard.press('Escape');
  await expect(panel).toHaveCount(0);
  await expect((await openChat(page)).getByRole('textbox')).toHaveValue('For the second goal');
});

test('"@" suggests agents, with the keyboard too', async ({ page }) => {
  const { tree } = await openGoal(page, `Names goal ${Date.now()}`);
  await goals().tool('goaal_chat_create_thread', { taskId: tree.id, userId: 'sam', request: 'Start', acceptanceCriteria: ['Done'] });
  const { agentId } = await goals().tool('goaal_chat_join', { taskId: tree.id, providerHandle: 'claude', agentName: 'maxine' });
  await goals().tool('goaal_chat_append_message', { taskId: tree.id, authorKind: 'agent', authorId: agentId, type: 'progress', body: 'Here', clientRequestId: randomUUID() });
  const panel = await openChat(page);
  const box = panel.getByRole('textbox');
  await box.pressSequentially('Hi @maxi');
  const names = panel.getByRole('listbox', { name: 'People and agents' });
  await expect(names.getByRole('option')).toHaveCount(1);
  await expect(box).toHaveAttribute('aria-activedescendant', (await names.getByRole('option').getAttribute('id'))!);
  // Escape closes the names, and not the chat.
  await box.press('Escape');
  await expect(names).toHaveCount(0);
  await expect(panel).toBeVisible();
  await box.press('Backspace');
  await box.press('Enter');
  await expect(box).toHaveValue('Hi @maxine ');
  await box.pressSequentially('and a@max');
  await expect(names).toHaveCount(0);
  await box.press('Enter');
  await expect(panel.getByRole('article').filter({ hasText: 'and a@max' }).locator('.chat-mention')).toHaveText('@maxine');
});

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  test('Enter starts a new line and the button sends', async ({ page }) => {
    await openGoal(page, `Phone goal ${Date.now()}`);
    const panel = await openChat(page);
    const box = panel.getByRole('textbox');
    await box.fill('One');
    await box.press('Enter');
    await box.pressSequentially('Two');
    await expect(box).toHaveValue('One\nTwo');
    expect(await box.evaluate(field => parseFloat(getComputedStyle(field).fontSize))).toBeGreaterThanOrEqual(16);
    await panel.getByRole('button', { name: 'Send' }).tap();
    await expect(panel.getByRole('article')).toHaveCount(1);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  });
});

test.describe('in a workspace', () => {
  test.use({ serviceWorkers: 'block' });
  for (const write of [true, false]) {
    test(`someone who ${write ? 'can edit has' : 'may only look has no'} box`, async ({ context, page, baseURL }) => {
      const server = new FakeServer();
      const goal = fakeGoal('Team goal');
      const messages = [{ id: 'm1', author: { kind: 'user', id: `member/${KIM}/user` }, fromMember: { id: KIM, name: 'Kim' }, type: 'request', createdAt: new Date().toISOString(), replyTo: null, body: 'Hello all' }];
      server.chats = [{ id: 'c1', taskId: goal.tree.id, title: 'Team goal', status: 'ready', updatedAt: messages[0]!.createdAt, messages }];
      server.add('w_team', 'Team', [goal], { owner: KIM, ownerName: 'Kim', members: [{ id: SAM, name: 'Sam', write }] });
      await server.open(context, baseURL!);
      await page.goto(at('w_team'));
  
      const panel = await openChat(page);
      await expect(panel.getByRole('article')).toHaveCount(1);
      await expect(panel.getByRole('textbox')).toHaveCount(write ? 1 : 0);
      await expect(panel.getByRole('button', { name: 'Comment' })).toHaveCount(write ? 1 : 0);
      await expect(panel.getByText('You can read this chat, but not write in it.')).toHaveCount(write ? 0 : 1);
    });
  }
});
