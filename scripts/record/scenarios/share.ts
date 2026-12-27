import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { Computer, Json, Scenario } from '../scenario.ts';
import { freePort } from '../scenario.ts';
import { ODD, PIXEL } from './goals.ts';

// `goaal relay`, run by the program itself. Never the real relay.
async function relay(s: Scenario): Promise<string> {
  const host = await s.computer('Relay');
  const port = await freePort();
  s.mask.hide(String(port), 'relay port');
  mkdirSync(join(host.home, 'relay'), { recursive: true });
  const child = host.spawn(['relay', '--port', String(port), '--relay-dir', join(host.home, 'relay')]);
  s.onEnd(() => child.kill());
  const at = Date.now();
  const text = await new Promise<string>((resolve, reject) => {
    child.stderr!.setEncoding('utf8').once('data', resolve);
    child.once('exit', code => reject(new Error(`goaal relay stopped (${code}).`)));
  });
  s.add({ do: 'command', on: host.name, args: ['relay', '--port', port, '--relay-dir', join(host.home, 'relay')], err: text }, at);
  return `http://127.0.0.1:${port}`;
}

// Member and share IDs are random, and look like any other text.
function hideShares(s: Scenario, c: Computer): void {
  const { shares = [] } = JSON.parse(c.read('data/shares.json') ?? '{}') as Json;
  for (const [index, share] of shares.entries()) {
    for (const [field, name] of [['shareId', 'share'], ['memberId', `${c.name}'s member ID`], ['key', 'key'], ['code', 'share code'], ['hostToken', 'host token'], ['token', 'token']]) if (typeof share[field] === 'string') s.mask.hide(share[field], index ? `${name} ${index + 1}` : name);
  }
}

// Two computers and one goal, from the command. The background app would sync at any moment, so it
// is stopped and each sync is asked for.
export async function shareCommands(s: Scenario): Promise<void> {
  const url = await relay(s);
  const [ada, ben] = [await s.computer('Ada'), await s.computer('Ben')];
  for (const c of [ada, ben]) c.env.GOAAL_RELAY_URL = url;
  await ada.cli('share', 'status');
  await ada.cli('share', 'relay');
  await ada.cli('share', 'relay', 'not a url');
  await ada.cli('config', 'set', 'name', 'Ada L');
  const goal = await ada.cli('goal', 'create', 'Launch together');
  await ada.cli('goal', 'create', 'Private goal');
  const plan = (await ada.cli('task', 'add', 'Write the plan', '--tab', goal.tabId, '--notes', ODD.replace('\u0000', ''), '--rule', 'Ask Ada first')).added.id;
  await ada.cli('attachment', 'add', plan, ada.file('pixel.png', Buffer.from(PIXEL, 'base64')));
  await ada.cli('chat', 'create', plan, '--request', 'Plan it', '--accept', 'Planned');
  await ada.cli('share', 'create');
  await ada.cli('share', 'create', 'tab_missing');

  const share = await ada.quiet('share', 'create', goal.tabId);
  await ada.quiet('stop');
  hideShares(s, ada);
  s.mask.hide(share.json.code, 'share code');
  s.add({ do: 'command', on: ada.name, args: ['share', 'create', goal.tabId], exit: share.code, answer: share.json });
  await ben.cli('share', 'join', 'GOAAL-nonsense');
  const joined = await ben.quiet('share', 'join', share.json.code, '--name', 'Ben');
  await ben.quiet('stop');
  hideShares(s, ben);
  s.add({ do: 'command', on: ben.name, args: ['share', 'join', share.json.code, '--name', 'Ben'], exit: joined.code, answer: joined.json });
  await ben.cli('list');
  await ben.cli('tree');
  await ben.cli('share', 'join', share.json.code);

  s.note('Both change the goal, then sync');
  const task = (await ben.cli('task', 'add', 'Ben’s task', '--parent', plan)).added.id;
  await ada.cli('task', 'add', 'Ada’s task', '--parent', plan);
  await ada.cli('task', 'rename', plan, 'Write the big plan');
  await ben.cli('task', 'note', 'add', plan, 'From Ben', '--check');
  await ben.cli('task', 'rule', 'add', task, 'A rule from Ben');
  await ben.cli('chat', 'send', plan, '--text', 'Hello Ada');
  const agent = await ben.cli('task', 'start', task, '--provider', 'codex', '--name', 'neon');
  const agreed = await ben.cli('task', 'start', task, '--provider', 'codex', '--name', 'neon', '--user-agreed');
  s.add({ do: 'note', text: `Claimed without asking the user: ${Boolean(agent)}. With their yes: ${Boolean(agreed)}.` });
  for (const c of [ada, ben, ada, ben]) await c.quiet('share', 'sync');
  await ada.cli('share', 'sync');
  await ada.cli('tree', goal.tabId);
  await ben.cli('tree');
  await ada.cli('chat', 'show', plan);
  await ada.cli('task', 'work', task);
  const rules = (await ada.cli('task', 'rule', 'add', plan, 'Another rule')).rules;
  s.add({ do: 'note', text: `${rules.length} rules on the plan` });
  await ben.cli('attachment', 'list', plan);
  await ben.cli('task', 'delete', task);
  for (const c of [ben, ada]) await c.quiet('share', 'sync');
  await ada.cli('tree', goal.tabId);

  s.note('People, and the end of sharing');
  await ada.cli('share', 'status');
  await ben.cli('share', 'status');
  await ada.cli('share', 'members', goal.tabId);
  await ben.cli('share', 'members');
  await ben.cli('share', 'profile', '--name', 'Max', '--provider', 'codex');
  await ada.cli('share', 'profile', goal.tabId, '--name', 'The host');
  await ada.cli('share', 'members', goal.tabId);
  await ada.cli('share', 'chats', 'off', goal.tabId);
  await ada.cli('share', 'chats', 'maybe', goal.tabId);
  await ada.cli('share', 'chats', 'on', goal.tabId);
  const [member] = JSON.parse(ben.read('data/shares.json')!).shares;
  // After `--`, because 1 in 64 member IDs starts with a dash and would be read as an option.
  await ada.cli('share', 'remove', 'nobody', goal.tabId);
  await ada.cli('share', 'remove', '--', member.memberId, goal.tabId);
  await ben.cli('share', 'sync');
  await ben.cli('share', 'status');
  const again = await ben.quiet('share', 'join', share.json.code, '--name', 'Ben');
  await ben.quiet('stop');
  hideShares(s, ben);
  s.add({ do: 'command', on: ben.name, args: ['share', 'join', share.json.code, '--name', 'Ben'], note: 'again, after being removed', exit: again.code, answer: again.json ?? again.err });
  const cy = await s.computer('Cy');
  cy.env.GOAAL_RELAY_URL = url;
  await cy.quiet('share', 'join', share.json.code, '--name', 'Neo', '--provider', 'claude');
  await cy.quiet('stop');
  hideShares(s, cy);
  await cy.cli('share', 'status');
  await cy.cli('share', 'leave');
  await cy.cli('share', 'leave');
  await cy.cli('list');
  await ada.cli('share', 'stop', goal.tabId);
  await ada.cli('share', 'stop', goal.tabId);
  await ada.cli('share', 'relay', url);
  await ada.cli('share', 'relay', '--reset');
  await ada.cli('share', 'status');
  ada.saveData();
  ben.saveData();
}

// The same from the web app, with both background apps running.
export async function shareApi(s: Scenario): Promise<void> {
  const url = await relay(s);
  const [ada, ben, cy] = [await s.computer('Ada'), await s.computer('Ben'), await s.computer('Cy')];
  for (const c of [ada, ben, cy]) { c.env.GOAAL_RELAY_URL = url; await c.quiet('start', '--no-open'); }
  const goal = await ada.cli('goal', 'create', 'Launch together');
  await ada.cli('task', 'add', 'From Ada', '--tab', goal.tabId);
  // What an action answers can hold a random ID that is not known before it. Hide it, then save.
  const act = async (c: Computer, body: Json): Promise<Json> => {
    const { json } = await c.http('POST', '/api/shares', { body });
    hideShares(s, c);
    if (typeof json?.code === 'string') s.mask.hide(json.code, 'share code');
    return json;
  };
  await ada.http('GET', '/api/shares');
  await ada.http('PUT', '/api/shares', { body: {} });
  await act(ada, { action: 'nothing' });
  await act(ada, { action: 'create', tabId: 'tab_missing', relay: url });
  const { code } = await act(ada, { action: 'create', tabId: goal.tabId, relay: url });
  await act(ben, { action: 'join', code: 'GOAAL-nonsense' });
  const joined = await act(ben, { action: 'join', code, profile: { name: 'Ben', kind: 'person' } });
  await ben.cli('task', 'add', 'From Ben', '--tab', joined.tabId);
  // Wait for the task to reach the other computer, and for both to be online.
  const until = async (check: () => Promise<boolean>) => { for (let wait = 0; wait < 200; wait++) { if (await check()) return; await new Promise(resolve => setTimeout(resolve, 100)); } throw new Error('The goal did not sync in 20 seconds.'); };
  await until(async () => (await ada.quiet('tree', goal.tabId)).out.includes('From Ben'));
  await ada.cli('tree', goal.tabId);
  await act(ben, { action: 'profile', tabId: joined.tabId, profile: { name: 'Max', kind: 'agent', providerHandle: 'codex' } });
  await act(ben, { action: 'profile', tabId: joined.tabId, profile: { name: '' } });
  await act(ada, { action: 'members', tabId: goal.tabId });
  await act(ada, { action: 'chats', tabId: goal.tabId, on: false });
  await act(ada, { action: 'chats', tabId: goal.tabId });
  await act(ada, { action: 'remove', tabId: goal.tabId });
  const third = await act(cy, { action: 'join', code });
  await act(cy, { action: 'join', code });
  await act(cy, { action: 'leave', tabId: third.tabId });
  await act(cy, { action: 'leave', tabId: third.tabId });
  const [{ memberId }] = JSON.parse(ben.read('data/shares.json')!).shares;
  await act(ada, { action: 'remove', tabId: goal.tabId, memberId });
  await until(async () => (JSON.parse(ben.read('data/shares.json')!).shares as Json[]).length === 0);
  await ben.http('GET', '/api/shares');
  await act(ben, { action: 'dismiss' });
  await ben.http('GET', '/api/shares');
  await act(ada, { action: 'stop', tabId: goal.tabId });
  await act(ada, { action: 'stop', tabId: goal.tabId });
  await ada.http('GET', '/api/shares');
}
