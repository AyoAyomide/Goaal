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
  await expect(page.getByRole('dialog').getByRole('heading', { name: 'Members', exact: true })).toBeVisible();
  await expect(people.locator('li').first()).toContainText('Host');
  await expect(page.locator('[data-last-synced]')).toHaveText('Last synced just now');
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

test('a relay that cannot be reached shows a quiet line and a way to try again', async ({ page }) => {
  let offline = true;
  await hostSharedGoal(page, () => offline
    ? { status: 400, json: { error: 'The relay cannot be reached. Check your connection and try again.' } }
    : listed()());
  const people = page.locator('[data-share-people]');
  await expect(people.locator('[data-connection-problem]')).toHaveText('Not connected. Goaal keeps trying.');
  await expect(page.getByRole('dialog').getByRole('alert')).toHaveCount(0);
  offline = false;
  await people.getByRole('button', { name: 'Try again' }).click();
  // No name set: the short member ID stands in, shown once.
  await expect(people.locator('[data-member] [data-member-name]')).toHaveText('Member abcdefgh');
  await expect(people.locator('[data-member-id]')).toHaveCount(0);
  await expect(people.getByRole('button', { name: 'Remove Member abcdefgh' })).toBeVisible();
  await expect(people.locator('[data-connection-problem]')).toHaveCount(0);
});

test('a slow answer keeps the shared goal on screen, and shows the broken connection icon', async ({ page }) => {
  // The app gives up after 15 and 30 seconds; here that is 1 second.
  await page.addInitScript(() => {
    const timeout = AbortSignal.timeout.bind(AbortSignal);
    AbortSignal.timeout = ms => timeout(ms >= 15000 ? 1000 : ms);
  });
  await hostSharedGoal(page, listed('Sam Rivera'));
  const people = page.locator('[data-share-people]');
  await expect(people.locator('[data-member] [data-member-name]')).toHaveText('Sam Rivera · abcdefgh');
  let asked = 0;
  await page.route('**/api/shares', () => { asked += 1; });
  // Two checks started, so the first one has timed out.
  await expect.poll(() => asked, { timeout: 15000 }).toBeGreaterThanOrEqual(2);
  await expect(people.locator('[data-member] [data-member-name]')).toHaveText('Sam Rivera · abcdefgh');
  await people.getByRole('button', { name: 'Remove Sam Rivera' }).click();
  await people.getByRole('button', { name: 'Yes, remove' }).click();
  await expect(people.locator('[data-connection-problem]')).toHaveText('This took too long. Your connection may be slow. Try again.');
  await expect(page.locator('[data-sync-problem]')).toHaveText('Not connected');
  await expect(page.getByRole('dialog').getByRole('alert')).toHaveCount(0);
  await expect(page.locator('#sync-icon')).toHaveAttribute('data-sync', 'offline');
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
  // Each is only in the tab of what they identify as.
  await expect(agent).toHaveCount(0);
  await page.getByRole('tab', { name: 'Agents 1' }).click();
  await expect(person).toHaveCount(0);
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
  await dialog.getByLabel('Invite link or code').fill('https://goaal.app/#join=GOAAL-test');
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
  await dialog.getByRole('button', { name: 'Create invite link' }).click();
  await expect(dialog.getByLabel('Invite link', { exact: true })).toHaveValue('https://goaal.app/#join=GOAAL-test');
  // Share chats, then the invite, with its buttons in one row.
  await expect(dialog.locator('[data-share-permissions]').getByRole('heading', { name: 'Permissions' })).toBeVisible();
  await expect(dialog.locator('[data-share-permissions]').getByRole('checkbox', { name: 'Share chats' })).toBeVisible();
  const top = async (name: string) => (await dialog.getByRole('button', { name, exact: true }).boundingBox())!.y;
  expect(await top('Copy link')).toBe(await top('Stop sharing'));
  expect((await box.boundingBox())!.y).toBeLessThan((await dialog.locator('[data-share-invite]').boundingBox())!.y);
  await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (text: string) => { (window as unknown as { copied: string }).copied = text; } } }));
  await dialog.getByRole('button', { name: 'Copy code' }).click();
  expect(await page.evaluate(() => (window as unknown as { copied: string }).copied)).toBe('GOAAL-test');
  await expect(box).not.toBeChecked();
  await box.click();
  await expect(box).toBeChecked();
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

test('Members lists you and the agents on the goal before it is shared, with the invite below', async ({ page }) => {
  await page.route('**/api/shares', route => route.fulfill({ json: { relay: 'https://relay.example', shares: [], notices: [], defaultName: 'Ada' } }));
  await page.goto('/');
  await expect(page.locator('#save-status')).toHaveText('Saved to file');
  const run = (command: string) => page.evaluate(text => window.GoalOrganogramAgent.execCLI(text), command);
  await run('goaal goal create "Members before sharing"');
  await page.evaluate(() => window.GoalOrganogramAgent.callTool('add_task', { title: 'Draft', assignee: 'agent:claude:max' }));
  await page.locator('#workspace-menu summary').click();
  await page.getByRole('button', { name: 'Members', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.locator('[data-you]')).toContainText('Ada');
  await expect(dialog.locator('[data-goal-agent]')).toHaveCount(0);
  await dialog.getByRole('tab', { name: 'People 1' }).press('ArrowRight');
  await expect(dialog.getByRole('tab', { name: 'Agents 1' })).toBeFocused();
  await expect(dialog.locator('[data-goal-agent]')).toHaveCount(1);
  await expect(dialog.locator('[data-goal-agent]')).toContainText('max');
  await expect(dialog.locator('[data-you]')).toHaveCount(0);
  const people = (await dialog.locator('[data-share-people]').boundingBox())!;
  const invite = (await dialog.locator('[data-share-invite]').boundingBox())!;
  expect(invite.y).toBeGreaterThanOrEqual(people.y + people.height);
  await expect(dialog.getByRole('button', { name: 'Create invite link' })).toBeVisible();
});

test('an invite link opens the join dialog, filled in, and leaves the address', async ({ page }) => {
  await page.route('**/api/shares', route => route.fulfill({ json: { shares: [], notices: [] } }));
  await page.goto('/#join=GOAAL-one');
  const code = page.getByRole('dialog').getByLabel('Invite link or code');
  await expect(code).toHaveValue('GOAAL-one');
  expect(new URL(page.url()).hash).toBe('');
  // Another link, in a tab that already shows the app.
  await page.evaluate(() => { location.hash = '#join=GOAAL-two'; });
  await expect(code).toHaveValue('GOAAL-two');
});

const share = (role: 'host' | 'member', more: object = {}) => ({ role, relay: 'https://relay.example', code: 'GOAAL-test', lastSyncAt: new Date().toISOString(), error: null, ...more });

// A goal with one agent task, shared as `entry` says. Opens Members.
async function openMembers(page: Page, entry: object, assignee: string, members?: () => Promise<unknown>) {
  let tabId = '';
  await page.route('**/api/shares', async route => {
    if (route.request().method() === 'GET') return route.fulfill({ json: { shares: tabId ? [{ tabId, title: 'Team', ...entry }] : [], notices: [] } });
    return route.fulfill({ json: await members?.() ?? {} });
  });
  await page.goto('/');
  await expect(page.locator('#save-status')).toHaveText('Saved to file');
  await page.evaluate(() => window.GoalOrganogramAgent.execCLI('goaal goal create "Team"'));
  await page.evaluate(ref => window.GoalOrganogramAgent.callTool('add_task', { title: 'Draft', assignee: ref }), assignee);
  const list = await page.evaluate(() => window.GoalOrganogramAgent.execCLI('goaal list')) as string;
  tabId = /^\* .*\[tab: ([^\]]+)\]$/m.exec(list)![1];
  await page.locator('#workspace-menu summary').click();
  await page.getByRole('button', { name: 'Members', exact: true }).click();
  return page.getByRole('dialog');
}

test('someone who joined sees the agents of other members', async ({ page }) => {
  const dialog = await openMembers(page, share('member', { memberId: 'me345678', profile: { kind: 'person', name: 'Sam' } }), `member/${MEMBER}/agent:claude:max`);
  await dialog.getByRole('tab', { name: 'Agents 1' }).click();
  await expect(dialog.locator('[data-goal-agent]')).toContainText('on another computer');
  await expect(dialog.locator('[data-agents-empty]')).toHaveCount(0);
});

test('someone who joined as an agent is listed once', async ({ page }) => {
  const dialog = await openMembers(page, share('member', { memberId: 'me345678', profile: { kind: 'agent', name: 'Max', providerHandle: 'codex' } }), 'agent:codex:Max');
  await expect(dialog.getByRole('tab', { name: 'Agents 1' })).toHaveAttribute('aria-selected', 'true');
  await expect(dialog.locator('[data-you]')).toContainText('Max');
  await expect(dialog.locator('[data-goal-agent]')).toHaveCount(0);
});

test('a relay slower than the status checks still gives the member list', async ({ page }) => {
  test.setTimeout(60_000);
  let asked = 0;
  const dialog = await openMembers(page, share('host'), 'agent:claude:max', async () => {
    asked += 1;
    if (asked === 1) return { members: null, joined: 1 };
    await new Promise(resolve => setTimeout(resolve, 8000));
    return listed('Sam Rivera')().json;
  });
  await expect(dialog.locator('[data-member] [data-member-name]')).toContainText('Sam Rivera', { timeout: 25_000 });
});

test('an invite opened before the saved name is known still gets it', async ({ page }) => {
  await page.route('**/api/shares', async route => {
    await new Promise(resolve => setTimeout(resolve, 1500));
    await route.fulfill({ json: { shares: [], notices: [], defaultName: 'Sam' } });
  });
  await page.goto('/#join=GOAAL-one');
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByLabel('Invite link or code')).toHaveValue('GOAAL-one');
  await expect(dialog.getByLabel('Display name')).toHaveValue('');
  await expect(dialog.getByLabel('Display name')).toHaveValue('Sam');
});

test('a failed action says what went wrong', async ({ page }) => {
  await page.route('**/api/shares', route => route.request().method() === 'GET'
    ? route.fulfill({ json: { shares: [], notices: [] } })
    : route.fulfill({ status: 400, json: { error: 'The relay cannot be reached. Check your connection and try again.' } }));
  await page.goto('/');
  await expect(page.locator('#save-status')).toHaveText('Saved to file');
  await page.locator('#workspace-menu summary').click();
  await page.getByRole('button', { name: 'Members', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Relay address').fill('https://wrong.example');
  await dialog.getByRole('button', { name: 'Create invite link' }).click();
  await expect(dialog.locator('[data-connection-problem]')).toHaveText('The relay cannot be reached. Check your connection and try again.');
});

test('without a relay, the dialog asks for one and says how to start it', async ({ page }) => {
  await page.route('**/api/shares', route => route.fulfill({ json: { relay: null, shares: [], notices: [], canShareChats: true } }));
  await page.goto('/');
  await expect(page.locator('#save-status')).toHaveText('Saved to file');
  await page.evaluate(() => window.GoalOrganogramAgent.execCLI('goaal goal create "Goal without a relay"'));
  await page.locator('#workspace-menu summary').click();
  await page.locator('#btn-share').click();
  const dialog = page.getByRole('dialog', { name: 'Members' });
  await expect(dialog.getByLabel('Relay address')).toBeVisible();
  await expect(dialog.getByLabel('Relay address')).toHaveValue('');
  await expect(dialog.getByRole('link', { name: 'How to start a relay' })).toHaveAttribute('href', /self-hosting-relay\.md$/);
});

test('the relay from the .env of the web app is used without asking', async ({ page }) => {
  // As if it was built with GOAAL_RELAY_URL.
  await page.route('/', async route => {
    const response = await route.fetch();
    await route.fulfill({ response, body: (await response.text()).replace('<meta name="goaal-relay" content="">', '<meta name="goaal-relay" content="https://relay.team.example">') });
  });
  const sent: { action?: string; relay?: string }[] = [];
  await page.route('**/api/shares', route => {
    if (route.request().method() === 'POST') sent.push(route.request().postDataJSON() as { action?: string; relay?: string });
    return route.fulfill({ json: { relay: 'https://older.example', shares: [], notices: [], canShareChats: true } });
  });
  await page.goto('/');
  await expect(page.locator('#save-status')).toHaveText('Saved to file');
  await page.evaluate(() => window.GoalOrganogramAgent.execCLI('goaal goal create "Goal with a set relay"'));
  await page.locator('#workspace-menu summary').click();
  await page.locator('#btn-share').click();
  const dialog = page.getByRole('dialog', { name: 'Members' });
  await expect(dialog.getByText('People with the link get their own copy of this goal, encrypted and kept in sync.')).toBeVisible();
  await expect(dialog.locator('[data-share-invite]')).not.toContainText(/relay/i);
  await dialog.getByRole('button', { name: 'Create invite link' }).click();
  await expect.poll(() => sent.find(call => call.action === 'create')?.relay).toBe('https://relay.team.example');
});

test('when the relay used last does not work, the dialog asks for another', async ({ page }) => {
  const sent: string[] = [];
  await page.route('**/api/shares', route => {
    const call = route.request().method() === 'POST' ? route.request().postDataJSON() as { action?: string; relay?: string } : {};
    if (call.action !== 'create') return route.fulfill({ json: { relay: 'https://older.example', shares: [], notices: [], canShareChats: true } });
    sent.push(call.relay!);
    return route.fulfill({ status: 400, json: { error: 'The relay cannot be reached. Check your connection and try again.' } });
  });
  await page.goto('/');
  await expect(page.locator('#save-status')).toHaveText('Saved to file');
  await page.evaluate(() => window.GoalOrganogramAgent.execCLI('goaal goal create "Goal with an old relay"'));
  await page.locator('#workspace-menu summary').click();
  await page.locator('#btn-share').click();
  const dialog = page.getByRole('dialog', { name: 'Members' });
  await expect(dialog.getByRole('button', { name: 'Create invite link' })).toBeVisible();
  await expect(dialog.getByLabel('Relay address')).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Create invite link' }).click();
  await expect(dialog.getByLabel('Relay address')).toHaveValue('https://older.example');
  await dialog.getByLabel('Relay address').fill('https://new.example');
  await dialog.getByRole('button', { name: 'Create invite link' }).click();
  await expect.poll(() => sent).toEqual(['https://older.example', 'https://new.example']);
});
