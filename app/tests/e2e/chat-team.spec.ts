import { test, expect } from '@playwright/test';
import type { Page } from '@playwright/test';

// Agent profiles, on-call agents and needed skills in the chat panel. GET /api/chats is faked,
// so these tests do not depend on the server sending the new fields yet.
const MAX = 'claude:max:1f9c04ab';
const NOVA = 'codex:nova:77aa0c12';
const minutesAgo = (count: number): string => new Date(Date.now() - count * 60_000).toISOString();

function history({ team = true } = {}) {
  const thread = {
    id: 'chat-1',
    taskId: 'task-1',
    title: 'Read the scans',
    status: 'in_progress',
    updatedAt: minutesAgo(1),
    messages: [
      { id: 'm1', author: { kind: 'user', id: 'sam' }, type: 'request', createdAt: minutesAgo(30), replyTo: null, body: 'Please read the scans.' },
      { id: 'm2', author: { kind: 'agent', id: MAX }, type: 'progress', createdAt: minutesAgo(20), replyTo: 'm1', body: 'Writing the parser.' },
      { id: 'm3', author: { kind: 'agent', id: NOVA }, type: 'handoff', createdAt: minutesAgo(10), replyTo: 'm1', body: 'Someone with vision should take this.' },
    ],
    ...team ? {
      needs: ['vision', 'code'],
      missingSkills: ['vision'],
      agents: [
        { id: MAX, provider: 'claude', name: 'max', skills: ['code', 'research'], tags: [] },
        { id: NOVA, provider: 'codex', name: 'nova', skills: [], tags: [] },
      ],
    } : {},
  };
  return {
    revision: 1,
    threads: [thread],
    ...team ? {
      onCall: [
        { agentId: MAX, provider: 'claude', name: 'max', skills: ['code', 'research'], intervalMinutes: 15, wakeMethod: null, startedAt: minutesAgo(60), lastCheckAt: new Date(Date.now() - 3 * 60_000 - 10_000).toISOString(), endsAt: minutesAgo(-120), stale: false },
        { agentId: NOVA, provider: 'codex', name: 'nova', skills: [], intervalMinutes: 30, wakeMethod: 'loop', startedAt: minutesAgo(300), lastCheckAt: minutesAgo(200), endsAt: minutesAgo(-60), stale: true },
      ],
    } : {},
  };
}

async function openChat(page: Page, body: object) {
  await page.route('**/api/chats?*', route => route.fulfill({ json: body }));
  await page.goto('/');
  // Until the saved goals have loaded, loading them can switch back to another goal.
  await expect(page.locator('#save-status')).toHaveText('Saved to file');
  await page.locator('#btn-chat').click();
  const panel = page.getByRole('dialog', { name: 'Chat' });
  await expect(panel.locator('[data-chat-message]')).toHaveCount(3);
  return panel;
}

test('an agent shows the skills it stated after its handle', async ({ page }) => {
  const panel = await openChat(page, history());
  const max = panel.locator('[data-chat-message="m2"]');
  await expect(max).toContainText('max');
  await expect(max).toContainText('@claude');
  await expect(max.locator('.chat-skills')).toHaveText('Skills: code, research');
  await expect(max.locator('.chat-skills')).toHaveAttribute('title', 'Skills: code, research');
  // No skills, no skill line; people never have one.
  await expect(panel.locator('[data-chat-message="m3"] .chat-skills')).toHaveCount(0);
  await expect(panel.locator('[data-chat-message="m1"] .chat-skills')).toHaveCount(0);
});

test('on a phone the skills get their own line under the name', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  const panel = await openChat(page, history());
  const max = panel.locator('[data-chat-message="m2"]');
  await expect(max.locator('.chat-skills')).toBeHidden();
  await expect(max.locator('.chat-skills-line')).toBeVisible();
  await expect(max.locator('.chat-skills-line')).toHaveText('Skills: code, research');
  // The name, handle, time and tag still share one line.
  const name = (await max.getByText('max', { exact: true }).boundingBox())!;
  const tag = (await max.locator('.chat-tag').boundingBox())!;
  expect(Math.abs(name.y - tag.y)).toBeLessThan(6);
});

test('the on-call line names each agent, its check interval and last check, and marks stale ones', async ({ page }) => {
  const panel = await openChat(page, history());
  const strip = panel.getByRole('region', { name: 'On call' });
  await expect(strip).toContainText('On call: max (every 15 min, checked 3 min ago), nova (stale)');
  const agents = strip.locator('.chat-on-call-agent');
  await expect(agents).toHaveCount(2);
  await expect(agents.nth(0)).not.toHaveAttribute('data-stale');
  await expect(agents.nth(1)).toHaveAttribute('data-stale', 'true');
  await expect(agents.nth(0)).toHaveAttribute('title', /Skills: code, research/);
});

test('a thread shows the skills its task needs and warns when no agent has one', async ({ page }) => {
  const panel = await openChat(page, history());
  // Needs belong to the thread view only.
  await expect(panel.locator('.chat-needs')).toHaveCount(0);
  await panel.locator('[data-chat-message="m1"] .chat-replies').click();
  await expect(panel.getByRole('button', { name: 'Back to chat' })).toBeVisible();
  const top = panel.locator('[data-chat-message="m1"]');
  await expect(top.locator('.chat-needs')).toContainText('Needs: vision, code');
  await expect(top.locator('.chat-missing')).toHaveText('No agent here has vision yet. This task will wait.');
  await expect(panel.locator('[data-chat-message="m2"] .chat-skills')).toHaveText('Skills: code, research');
  // Only the top post carries them.
  await expect(panel.locator('.chat-needs')).toHaveCount(1);
});

test('an older server without profiles or on-call agents still shows the posts', async ({ page }) => {
  const panel = await openChat(page, history({ team: false }));
  await expect(panel.getByRole('region', { name: 'On call' })).toHaveCount(0);
  await expect(panel.locator('.chat-skills')).toHaveCount(0);
  await expect(panel.locator('[data-chat-message="m2"]')).toContainText('Writing the parser.');
  await panel.locator('[data-chat-message="m1"] .chat-replies').click();
  await expect(panel.locator('[data-chat-message]')).toHaveCount(3);
  await expect(panel.locator('.chat-needs')).toHaveCount(0);
});
