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

test('an agent on call turns stale on an open panel, although no news comes', async ({ page }) => {
  let asked = 0;
  const body = history();
  await page.route('**/api/chats?*', route => {
    asked++;
    const { onCall: [max] = [] } = body;
    return route.fulfill({ json: { ...body, revision: asked, onCall: [{ ...max, stale: asked > 1 }], lookAgainMs: asked > 1 ? null : 1000 } });
  });
  await page.goto('/');
  await expect(page.locator('#save-status')).toHaveText('Saved to file');
  await page.locator('#btn-chat').click();
  const agent = page.locator('.chat-on-call-agent').first();
  await expect(agent).toBeVisible();
  await expect(agent).not.toHaveAttribute('data-stale');
  await expect(agent).toHaveAttribute('data-stale', 'true', { timeout: 8000 });
  // Nothing more to wait for, so it is quiet.
  await page.waitForTimeout(4000);
  expect(asked).toBe(2);
});
