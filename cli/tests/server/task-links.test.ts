import { test } from 'node:test';
import type { TestContext } from 'node:test';
import type { AddressInfo } from 'node:net';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { findBacklinks, linksToInternalIds, linksToShortIds, parseTaskLinks, resolveTaskLink, rewriteTaskLinks, taskLinkTarget } from '../../../app/src/task-links.ts';
import type { GoalNode, Workspace } from '../../../app/src/types.ts';
import { createWorkspaceRepository } from '../../server/workspace-repository.ts';
import { callGoalTool } from '../../server/goal-tools.ts';
import { createShares } from '../../server/share-sync.ts';
import { startRelay } from '../../server/relay.ts';
import { decryptGoal, parseCode } from '../../server/share-crypto.ts';

const workspace: Workspace = { tabs: [
  { id: 'tab_home', tree: { id: 'node_home', shortId: 'id_1', title: 'Move home', children: [
    { id: 'node_pack', shortId: 'id_2', title: 'Pack boxes', notes: 'See [passport](#node_trip_pass) and [the movers](#id_12).' },
    { id: 'node_movers', shortId: 'id_12', title: 'Book the movers', notes: 'Back to [me](#node_movers) itself.' },
  ] } },
  { id: 'tab_trip', tree: { id: 'node_trip', shortId: 'id_4', title: 'Trip', children: [
    { id: 'node_trip_pass', shortId: 'id_5', title: 'Renew passport', notes: 'Not links: #id_12, [x](#top), [y](https://x.test/#id_12), [z](#id_12x).\n- [ ] Ask id_2 later' },
    { id: 'node_old', shortId: 'id_6', title: 'Old task', notes: '[](<#ID_12>) and [gone](#node_gone "Title")' },
  ] } },
] };

test('a task link is # and a task ID; other anchors are not task links', () => {
  assert.equal(taskLinkTarget('#node_lx3k_ab12c'), 'node_lx3k_ab12c');
  assert.equal(taskLinkTarget('#id_12'), 'id_12');
  assert.equal(taskLinkTarget('#ID_12'), 'ID_12');
  for (const bad of ['#', '#top', '#id_', '#id_12x', '#node_a b', '#node_"x"', 'id_12', 'goaal:id_12', 'https://x.test/#id_12', 'javascript:alert(1)', null]) {
    assert.equal(taskLinkTarget(bad), null, String(bad));
  }
});

test('links are found only in Markdown links, without repeats', () => {
  assert.deepEqual(parseTaskLinks(workspace.tabs[0].tree.children![0].notes), ['node_trip_pass', 'id_12']);
  assert.deepEqual(parseTaskLinks('[a](#id_1) [b](#id_1) [x](#node_a "Title") [y](<#node_b>)'), ['id_1', 'node_a', 'node_b']);
  // Bare IDs, other anchors and web addresses are not task links.
  assert.deepEqual(parseTaskLinks(workspace.tabs[1].tree.children![0].notes), []);
  assert.deepEqual(parseTaskLinks(undefined), []);
});

test('links are rewritten one target at a time; unknown targets are kept', () => {
  const notes = '[a](#id_1) [b](#node_x "T") [c](#top) `[d](#id_2)` #id_1';
  assert.equal(rewriteTaskLinks(notes, target => (target === 'id_1' ? 'node_one' : null)), '[a](#node_one) [b](#node_x "T") [c](#top) `[d](#id_2)` #id_1');
  // A replacement that is not a task ID is ignored.
  assert.equal(rewriteTaskLinks(notes, () => 'top'), notes);
});

test('links inside code stay as written and are not backlinks', () => {
  const notes = [
    'Real [movers](#id_12), and `[x](#id_3)` in code, and ``a `[y](#id_4)` b``.',
    '```md',
    'Example: [z](#id_5)',
    '```',
    '~~~',
    '[w](#id_6)',
    '~~~',
    'After the block: [pack](#id_2). A lone ` tick and [last](#id_7).',
  ].join('\n');
  assert.deepEqual(parseTaskLinks(notes), ['id_12', 'id_2', 'id_7']);
  const changed = rewriteTaskLinks(notes, target => target.replace('id_', 'node_'));
  assert.equal(changed, notes.replace('(#id_12)', '(#node_12)').replace('(#id_2)', '(#node_2)').replace('(#id_7)', '(#node_7)'));
  assert.deepEqual(parseTaskLinks('```\n[open fence](#id_8)\nnever closed'), []);
  const space: Workspace = { tabs: [{ id: 'tab_a', tree: { id: 'node_a', shortId: 'id_1', title: 'Goal', children: [
    { id: 'node_b', shortId: 'id_2', title: 'Target' },
    { id: 'node_c', shortId: 'id_3', title: 'Code only', notes: 'Write `[t](#id_2)` like this.' },
    { id: 'node_d', shortId: 'id_4', title: 'Real link', notes: 'See [t](#id_2).' },
  ] } }] };
  assert.deepEqual(findBacklinks(space, 'node_b').map(link => link.nodeId), ['node_d']);
});

test('a link resolves by internal ID or short ID in this workspace, in any goal', () => {
  assert.deepEqual(resolveTaskLink(workspace, 'node_trip_pass'), { tabId: 'tab_trip', goal: 'Trip', nodeId: 'node_trip_pass', shortId: 'id_5', title: 'Renew passport' });
  assert.equal(resolveTaskLink(workspace, 'ID_12')?.nodeId, 'node_movers');
  assert.equal(resolveTaskLink(workspace, 'node_gone'), null);
  assert.equal(resolveTaskLink(workspace, 'id_99'), null);
  assert.equal(resolveTaskLink(null, 'node_pack'), null);
});

test('backlinks list the tasks that link here by ID or current short ID, not the task itself', () => {
  const names = (nodeId: string) => findBacklinks(workspace, nodeId).map(item => `${item.goal} / ${item.title}`);
  assert.deepEqual(names('node_movers'), ['Move home / Pack boxes', 'Trip / Old task']);
  assert.deepEqual(names('node_trip_pass'), ['Move home / Pack boxes']);
  assert.deepEqual(names('node_pack'), []);
  assert.deepEqual(names('node_gone'), []);
  // After a renumber, a short-ID link follows whichever task holds that number now.
  const renumbered = structuredClone(workspace);
  renumbered.tabs[0].tree.children![1].shortId = 'id_13';
  renumbered.tabs[1].tree.children![0].shortId = 'id_12';
  assert.deepEqual(findBacklinks(renumbered, 'node_movers').map(item => item.title), []);
  assert.deepEqual(findBacklinks(renumbered, 'node_trip_pass').map(item => item.title), ['Pack boxes', 'Old task']);
});

test('links in a shared tree switch between short IDs and internal IDs, and back', () => {
  const tree: GoalNode = { id: 'node_home', title: 'Move home', children: [
    { id: 'node_pack', title: 'Pack', notes: '[a](#id_5) [b](#ID_12) [c](#id_99) [d](#node_gone) [e](#top)' },
  ] };
  const sent = linksToInternalIds(structuredClone(tree), workspace);
  assert.equal(sent.children![0].notes, '[a](#node_trip_pass) [b](#node_movers) [c](#id_99) [d](#node_gone) [e](#top)');
  // Another computer numbers the same tasks differently.
  const other: Workspace = { tabs: [{ id: 'tab_x', tree: { id: 'node_trip_pass', shortId: 'id_40', title: 'Renew passport', children: [{ id: 'node_movers', shortId: 'id_41', title: 'Book the movers' }] } }] };
  const received = linksToShortIds(structuredClone(sent), other);
  assert.equal(received.children![0].notes, '[a](#id_40) [b](#id_41) [c](#id_99) [d](#node_gone) [e](#top)');
  // Sending it again gives exactly what was received, so nothing looks changed.
  assert.deepEqual(linksToInternalIds(structuredClone(received), other), sent);
});

async function computer(t: TestContext, name: string) {
  const directory = await mkdtemp(join(tmpdir(), `goaal-links-${name}-`));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const repository = createWorkspaceRepository(directory);
  return { repository, shares: createShares(repository, { defaultRelay: '' }), call: (tool: string, args: Record<string, unknown> = {}) => callGoalTool(repository, tool, args) as Promise<Record<string, any>> };
}

test('a shared goal sends task links with internal IDs, and both members use the same short IDs', async t => {
  const relayDirectory = await mkdtemp(join(tmpdir(), 'goaal-links-relay-'));
  const server = await startRelay({ port: 0, directory: relayDirectory });
  t.after(async () => { server.close(); await rm(relayDirectory, { recursive: true, force: true }); });
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const ada = await computer(t, 'ada');
  const ben = await computer(t, 'ben');

  const secretTitle = 'Secret salary review';
  const privateGoal = await ada.call('create_goal', { title: 'Private goal' });
  const secret = (await ada.call('add_task', { tabId: privateGoal.tabId, title: secretTitle })).added;
  assert.match(secret.shortId, /^id_\d+$/);
  const sharedGoal = await ada.call('create_goal', { title: 'Team goal' });
  const budget = (await ada.call('add_task', { tabId: sharedGoal.tabId, title: 'Set budget' })).added;
  const notes = `Needs [the budget](#${budget.shortId}), [salary](#${secret.shortId}), [gone](#id_999) and [top](#top).`;
  const linking = (await ada.call('add_task', { tabId: sharedGoal.tabId, title: 'Plan budget', notes })).added;

  const { code } = await ada.shares.share(sharedGoal.tabId, url);
  const { shareId, key } = parseCode(code);
  const [file] = await readdir(join(relayDirectory, 'shares'));
  const stored = JSON.parse(await readFile(join(relayDirectory, 'shares', file), 'utf8'));
  const payload = JSON.stringify(await decryptGoal(key, shareId, stored.payload));
  const sentNotes = `Needs [the budget](#${budget.id}), [salary](#${secret.id}), [gone](#id_999) and [top](#top).`;
  assert.ok(payload.includes(JSON.stringify(sentNotes).slice(1, -1)), 'links travel with internal IDs');
  assert.ok(!payload.includes(secretTitle), 'the linked task title is not sent');
  assert.ok(!payload.includes('shortId'), 'short IDs are not sent');
  const adaNotes = async () => (await ada.repository.read()).workspace!.tabs.find(tab => tab.id === sharedGoal.tabId)!.tree.children!.find(node => node.id === linking.id)!.notes;
  assert.equal(await adaNotes(), notes, 'Ada keeps her notes as written');

  // Ben numbers tasks differently: he already has a goal of his own.
  const own = await ben.call('create_goal', { title: 'Ben goal' });
  for (const title of ['One', 'Two', 'Three', 'Four', 'Five']) await ben.call('add_task', { tabId: own.tabId, title });
  const joined = await ben.shares.join(code);
  const benTab = async () => (await ben.repository.read()).workspace!.tabs.find(tab => tab.id === joined.tabId)!.tree;
  const benBudget = (await benTab()).children!.find(node => node.id === budget.id)!;
  const adaWorkspace = (await ada.repository.read()).workspace!;
  const shared = resolveTaskLink(adaWorkspace, budget.shortId)!;
  assert.match(shared.shortId!, /^G[A-Z0-9]{3}-[A-Z0-9]{10}$/);
  assert.equal(benBudget.shortId, shared.shortId);
  assert.equal(benBudget.localId, undefined);
  assert.equal(resolveTaskLink(adaWorkspace, secret.shortId)?.nodeId, secret.id);
  assert.equal(resolveTaskLink(adaWorkspace, shared.shortId!.toLowerCase())?.nodeId, budget.id);
  assert.equal(findBacklinks(adaWorkspace, budget.id)[0].nodeId, linking.id);
  for (const query of [budget.shortId, shared.shortId!.toLowerCase()]) {
    const [hit] = (await ada.call('search_tasks', { query })).results;
    assert.equal(hit.nodeId, budget.id);
    assert.equal(hit.shortId, shared.shortId);
    assert.equal(hit.match, 'id');
  }
  const benNotes = (await benTab()).children!.find(node => node.id === linking.id)!.notes;
  // A link to a task in the goal uses the shared ID; a link to Ada's private task keeps its opaque ID.
  assert.equal(benNotes, `Needs [the budget](#${benBudget.shortId}), [salary](#${secret.id}), [gone](#id_999) and [top](#top).`);
  const benWorkspace = (await ben.repository.read()).workspace!;
  assert.equal(resolveTaskLink(benWorkspace, benBudget.shortId!)?.title, 'Set budget');
  assert.equal(resolveTaskLink(benWorkspace, secret.id), null);
  assert.ok(!JSON.stringify(benWorkspace).includes(secretTitle));

  // Syncing with no edits sends nothing, however often it runs.
  let updates = 0;
  const counting: typeof fetch = (input, init) => { if (String(input).endsWith('/update')) updates++; return fetch(input, init); };
  const adaCounted = createShares(ada.repository, { fetch: counting, defaultRelay: '' });
  const benCounted = createShares(ben.repository, { fetch: counting, defaultRelay: '' });
  for (let round = 0; round < 2; round++) { await adaCounted.sync(); await benCounted.sync(); }
  assert.equal(updates, 0);

  // Ben can address the task and its goal with the same public ID.
  const back = `Back to [the plan](#${(await benTab()).children!.find(node => node.id === linking.id)!.shortId}).`;
  await ben.call('set_notes', { tabId: benBudget.shortId, nodeId: benBudget.shortId, notes: back });
  await benCounted.sync();
  await adaCounted.sync();
  assert.equal(updates, 1);
  const adaBudget = (await ada.repository.read()).workspace!.tabs.find(tab => tab.id === sharedGoal.tabId)!.tree.children!.find(node => node.id === budget.id)!;
  assert.equal(adaBudget.notes, back);
  assert.equal(adaBudget.localId, budget.shortId);
  assert.equal(await adaNotes(), notes.replace(budget.shortId, benBudget.shortId!));
  const refreshed = (await ada.repository.read()).workspace!;
  assert.equal(resolveTaskLink(refreshed, budget.shortId)?.nodeId, budget.id);
  assert.equal(findBacklinks(refreshed, linking.id)[0].nodeId, budget.id);
  for (let round = 0; round < 2; round++) { await adaCounted.sync(); await benCounted.sync(); }
  assert.equal(updates, 1, 'the round trip settles');
});
