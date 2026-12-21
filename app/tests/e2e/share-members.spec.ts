import { test, expect, type Page } from '@playwright/test';

// The preview server has no /api/shares, so these tests answer it here. The active goal is
// shared, with this page as the host.
const MEMBER = 'abcdefgh12345678ijklmnop';

type MembersAnswer = { status: number; json: unknown };

async function hostSharedGoal(page: Page, members: () => MembersAnswer) {
  const state = { tabId: '', removed: [] as string[] };
  await page.route('**/api/shares', async route => {
    const request = route.request();
    if (request.method() === 'GET') {
      const shares = state.tabId ? [{
        tabId: state.tabId, title: 'Shared team goal', role: 'host', relay: 'https://relay.example', code: 'GOAAL-test',
        lastSyncAt: new Date().toISOString(), error: null, members: { joined: 1 - state.removed.length, online: 1 - state.removed.length },
      }] : [];
      return route.fulfill({ json: { relay: 'https://relay.example', shares, notices: [] } });
    }
    const body = request.postDataJSON() as { action: string; tabId?: string; memberId?: string };
    if (body.action === 'members') {
      const answer = members();
      if (answer.status === 200 && state.removed.length) return route.fulfill({ json: { tabId: state.tabId, joined: 0, online: 0, members: [] } });
      return route.fulfill(answer);
    }
    if (body.action === 'remove') {
      expect(body).toEqual({ action: 'remove', tabId: state.tabId, memberId: MEMBER });
      state.removed.push(body.memberId!);
      return route.fulfill({ json: { tabId: state.tabId, memberId: body.memberId, removed: true } });
    }
    return route.fulfill({ status: 400, json: { error: 'Unknown action.' } });
  });

  await page.goto('/');
  await expect(page.locator('#save-status')).toHaveText('Saved to file');
  await page.evaluate(() => window.GoalOrganogramAgent.execCLI('goaal goal create "Shared team goal"'));
  const list = await page.evaluate(() => window.GoalOrganogramAgent.execCLI('goaal list')) as string;
  state.tabId = /^\* .*\[tab: ([^\]]+)\]$/m.exec(list)![1];

  await page.locator('#workspace-menu summary').click();
  await page.locator('#btn-share').click();
  return state;
}

// The server decrypts names; the app gets them as plain text (null: no name set).
const listed = (name: string | null = null) => (): MembersAnswer => ({ status: 200, json: { tabId: '', joined: 1, online: 1, members: [{ memberId: MEMBER, joinedAt: Date.now() - 5 * 60_000, online: true, name }] } });

test('the host sees who joined by name and removes one person after confirming', async ({ page }) => {
  const state = await hostSharedGoal(page, listed('  Sam Rivera '));
  const people = page.locator('[data-share-people]');
  await expect(people.getByRole('heading', { name: 'People who joined' })).toBeVisible();
  const person = people.locator(`[data-member="${MEMBER}"]`);
  await expect(person.locator('[data-member-name]')).toHaveText('Sam Rivera · abcdefgh');
  await expect(person.locator('[data-member-name]')).toHaveAttribute('title', `Member ID: ${MEMBER}`);
  await expect(person).not.toContainText('Member abcdefgh');
  await expect(person).toContainText('Online now');
  await expect(person).toContainText('joined 5 min ago');

  // Cancel first: nothing is removed and focus returns to the Remove button.
  await person.getByRole('button', { name: 'Remove Sam Rivera' }).click();
  await expect(person).toContainText('Remove Sam Rivera? Their copy stops syncing');
  await expect(person.getByRole('button', { name: 'Yes, remove' })).toBeFocused();
  await person.getByRole('button', { name: 'Cancel' }).click();
  await expect(person.getByRole('button', { name: 'Remove Sam Rivera' })).toBeFocused();
  expect(state.removed).toEqual([]);

  // Now remove for real, using the keyboard.
  await person.getByRole('button', { name: 'Remove Sam Rivera' }).click();
  await page.keyboard.press('Enter');
  await expect(page.locator('#toast')).toContainText('Sam Rivera was removed');
  expect(state.removed).toEqual([MEMBER]);
  await expect(people).toContainText('No one has joined yet.');
});

test('a relay that cannot be reached shows an error and a way to try again', async ({ page }) => {
  let offline = true;
  await hostSharedGoal(page, () => offline
    ? { status: 400, json: { error: 'The relay cannot be reached. Check your connection and try again.' } }
    : listed()());
  const people = page.locator('[data-share-people]');
  await expect(people.getByRole('alert')).toHaveText('The relay cannot be reached. Check your connection and try again.');
  offline = false;
  await people.getByRole('button', { name: 'Try again' }).click();
  // No name set: the short member ID stands in, shown once.
  await expect(people.locator('[data-member-name]')).toHaveText('Member abcdefgh');
  await expect(people.locator('[data-member-id]')).toHaveCount(0);
  await expect(people.getByRole('button', { name: 'Remove Member abcdefgh' })).toBeVisible();
  await expect(people.getByRole('alert')).toHaveCount(0);
});

test('names show as plain text, cut to 60 characters', async ({ page }) => {
  const markup = '<img src=x onerror="window.injected=1"><b>Bold</b>';
  await hostSharedGoal(page, listed(markup + 'x'.repeat(80)));
  const name = page.locator(`[data-member="${MEMBER}"] [data-member-name]`);
  await expect(name).toHaveText(`${[...(markup + 'x'.repeat(80))].slice(0, 60).join('')} · abcdefgh`);
  await expect(name.locator('img, b')).toHaveCount(0);
  expect(await page.evaluate(() => (window as unknown as { injected?: number }).injected)).toBeUndefined();
});

test('a relay that only counts people says so', async ({ page }) => {
  await hostSharedGoal(page, () => ({ status: 200, json: { tabId: '', joined: 2, online: 0, members: null } }));
  await expect(page.locator('[data-share-people]')).toContainText('This relay shows how many people joined, but not who they are.');
  await expect(page.locator('[data-remove-member]')).toHaveCount(0);
});
