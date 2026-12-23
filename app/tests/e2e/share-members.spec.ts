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

test('duplicate names show member type, provider and separate IDs, including live profile updates', async ({ page }) => {
  let provider = 'codex';
  const second = 'zzzzzzzz12345678ijklmnop';
  const base = { joinedAt: Date.now(), online: true, name: 'Sam' };
  await hostSharedGoal(page, () => ({ status: 200, json: { members: [
    { ...base, kind: 'person', memberId: MEMBER },
    { ...base, kind: 'agent', providerHandle: provider, memberId: second },
  ] } }));
  const person = page.locator(`[data-member="${MEMBER}"]`);
  const agent = page.locator(`[data-member="${second}"]`);
  await expect(person).toContainText('Person');
  await expect(person.locator('[data-member-id]')).toContainText('abcdefgh');
  await expect(agent).toContainText('AI agent');
  await expect(agent).toContainText('@codex');
  await expect(agent.locator('[data-member-id]')).toContainText('zzzzzzzz');
  await expect(agent.locator('[data-member-name]')).toContainText('Sam');
  provider = 'claude';
  await expect(agent).toContainText('@claude', { timeout: 8500 });
  await agent.getByRole('button', { name: 'Remove Sam' }).click();
  await expect(agent.getByRole('group')).toContainText('Member zzzzzzzz');
});

test('join as an agent, validate the provider, then change to a person on the same goal', async ({ page }) => {
  let tabId = '';
  let profile: { name: string; kind: string; providerHandle?: string } | undefined;
  const requests: unknown[] = [];
  await page.route('**/api/shares', async route => {
    const request = route.request();
    const member = { tabId, role: 'member', memberId: MEMBER, title: 'Profile test' };
    if (request.method() === 'GET') return route.fulfill({ json: {
      shares: profile ? [{ ...member, profile }] : [], notices: [], defaultName: 'Local Sam',
    } });
    const body = request.postDataJSON();
    requests.push(body);
    profile = body.profile;
    return route.fulfill({ json: { ...member, profile } });
  });
  await page.goto('/');
  await expect(page.locator('#save-status')).toHaveText('Saved to file');
  tabId = (await page.getByRole('tab', { selected: true }).getAttribute('data-select-tab'))!;
  await page.locator('#workspace-menu summary').click();
  await page.locator('#btn-join-share').click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Share code').fill('GOAAL-test');
  await expect(dialog.getByRole('radio', { name: 'Person' })).toBeChecked();
  await expect(dialog.getByLabel('Display name')).toHaveValue('Local Sam');
  await dialog.getByText('AI agent', { exact: true }).click();
  await dialog.getByLabel('Display name').fill('Max');
  await dialog.getByRole('button', { name: 'Join', exact: true }).click();
  await expect(dialog.getByRole('alert')).toContainText('provider handle');
  expect(requests).toHaveLength(0);
  await dialog.getByLabel('Provider handle').fill('@Codex');
  await dialog.getByRole('button', { name: 'Join', exact: true }).click();
  await expect(dialog).toBeHidden();
  expect(requests[0]).toEqual({ action: 'join', code: 'GOAAL-test', profile: { name: 'Max', kind: 'agent', providerHandle: 'codex' } });
  await page.locator('#workspace-menu summary').click();
  await page.locator('#btn-share').click();
  await expect(dialog).toContainText('@codex');
  await dialog.getByText('Edit profile').click();
  await expect(dialog.getByLabel('Provider handle')).toHaveValue('codex');
  await dialog.getByText('Person', { exact: true }).click();
  await expect(dialog.getByLabel('Provider handle')).toHaveCount(0);
  await dialog.getByLabel('Display name').fill('Sam Rivera');
  await dialog.getByText('Save profile').click();
  await expect(dialog).toContainText('Sam Rivera');
  await expect(dialog).toContainText('abcdefgh');
  await expect(dialog).not.toContainText('@codex');
  expect(requests[1]).toEqual({ action: 'profile', tabId, profile: { kind: 'person', name: 'Sam Rivera' } });
});

test('the host picks whether chats are shared, and can change it later', async ({ page }) => {
  let share: { chats: boolean } | null = null;
  let tabId = '';
  let fail = false;
  const requests: unknown[] = [];
  await page.route('**/api/shares', async route => {
    const request = route.request();
    if (request.method() === 'GET') return route.fulfill({ json: {
      relay: 'https://relay.example', canShareChats: true, notices: [],
      shares: share ? [{ tabId, title: 'Chats', role: 'host', relay: 'https://relay.example', code: 'GOAAL-test', lastSyncAt: null, error: null, ...share }] : [],
    } });
    const body = request.postDataJSON();
    if (body.action === 'members') return route.fulfill({ json: { tabId, joined: 0, online: 0, members: [] } });
    requests.push(body);
    if (fail) return route.fulfill({ status: 400, json: { error: 'Could not change that.' } });
    share = { chats: body.action === 'create' ? body.chats : body.on };
    return route.fulfill({ json: { tabId, ...share } });
  });
  await page.goto('/');
  await expect(page.locator('#save-status')).toHaveText('Saved to file');
  tabId = (await page.getByRole('tab', { selected: true }).getAttribute('data-select-tab'))!;
  await page.locator('#workspace-menu summary').click();
  await page.locator('#btn-share').click();
  const dialog = page.getByRole('dialog');
  const box = dialog.getByRole('checkbox', { name: 'Share chats' });
  await expect(box).toBeChecked();
  await box.uncheck();
  await dialog.getByRole('button', { name: 'Create share code' }).click();
  await expect(dialog).toContainText('Chats stay on this computer.');
  await expect(box).not.toBeChecked();
  await box.click();
  await expect(box).toBeChecked();
  await expect(dialog).toContainText('they keep the messages they already have');
  await expect(dialog.locator('[data-host-no-name]')).toContainText('goaal config set name');
  // The box goes back when the change did not work.
  fail = true;
  await box.click();
  await expect(dialog.getByRole('alert')).toContainText('Could not change that.');
  await expect(box).toBeChecked();
  expect(requests).toEqual([
    { action: 'create', tabId, relay: 'https://relay.example', chats: false }, { action: 'chats', tabId, on: true }, { action: 'chats', tabId, on: false },
  ]);
});
