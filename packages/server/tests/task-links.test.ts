import { test } from 'node:test';
import assert from 'node:assert/strict';
import { counting, goaal, onRelay, relay } from './program.ts';
import { findBacklinks, resolveTaskLink } from '../src/shared/task-links.ts';
import { decryptGoal } from '../src/models/share-crypto.ts';
import { parseCode } from '../src/shared/share-code.ts';


test('a shared goal sends task links with internal IDs, and both members use the same short IDs', async t => {
  const hub = await relay(t);
  const { url, updates } = await counting(t, hub.url);
  const [ada, ben] = ['ada', 'ben'].map(name => goaal(t, { name }));
  const sync = async () => { await ada.shares.sync(); await ben.shares.sync(); };

  const secretTitle = 'Secret salary review';
  const privateGoal = await ada.tool('create_goal', { title: 'Private goal' });
  const secret = (await ada.tool('add_task', { tabId: privateGoal.tabId, title: secretTitle })).added;
  assert.match(secret.shortId, /^gl_[a-z]{3}1$/);
  const sharedGoal = await ada.tool('create_goal', { title: 'Team goal' });
  const budget = (await ada.tool('add_task', { tabId: sharedGoal.tabId, title: 'Set budget' })).added;
  const notes = `Needs [the budget](#${budget.shortId}), [salary](#${secret.shortId}), [gone](#id_999) and [top](#top).`;
  const linking = (await ada.tool('add_task', { tabId: sharedGoal.tabId, title: 'Plan budget', notes })).added;

  const { code } = await ada.shares.share(sharedGoal.tabId, url);
  const { shareId, key } = parseCode(code);
  const stored = await onRelay(ada, code);
  const payload = JSON.stringify(await decryptGoal(key, shareId, stored.payload));
  const sentNotes = `Needs [the budget](#${budget.id}), [salary](#${secret.id}), [gone](#id_999) and [top](#top).`;
  assert.ok(payload.includes(JSON.stringify(sentNotes).slice(1, -1)), 'links travel with internal IDs');
  assert.ok(!payload.includes(secretTitle), 'the linked task title is not sent');
  assert.ok(!payload.includes('shortId'), 'short IDs are not sent');
  const adaNotes = async () => (await ada.read()).workspace!.tabs.find(tab => tab.id === sharedGoal.tabId)!.tree.children!.find(node => node.id === linking.id)!.notes;
  assert.equal(await adaNotes(), notes, 'Ada keeps her notes as written');

  // Ben already has a goal of his own, with other letters.
  const own = await ben.tool('create_goal', { title: 'Ben goal' });
  for (const title of ['One', 'Two', 'Three', 'Four', 'Five']) await ben.tool('add_task', { tabId: own.tabId, title });
  const joined = await ben.shares.join(code);
  const benTab = async () => (await ben.read()).workspace!.tabs.find(tab => tab.id === joined.tabId)!.tree;
  const benBudget = (await benTab()).children!.find(node => node.id === budget.id)!;
  const adaWorkspace = (await ada.read()).workspace!;
  const shared = resolveTaskLink(adaWorkspace, budget.shortId)!;
  assert.equal(shared.shortId, budget.shortId, 'sharing keeps the number');
  assert.equal(benBudget.shortId, shared.shortId);
  assert.equal(resolveTaskLink(adaWorkspace, secret.shortId)?.nodeId, secret.id);
  assert.equal(resolveTaskLink(adaWorkspace, shared.shortId!.toLowerCase())?.nodeId, budget.id);
  assert.equal(findBacklinks(adaWorkspace, budget.id)[0].nodeId, linking.id);
  for (const query of [budget.shortId, shared.shortId!.toLowerCase()]) {
    const [hit] = (await ada.tool('search_tasks', { query })).results;
    assert.equal(hit.nodeId, budget.id);
    assert.equal(hit.shortId, shared.shortId);
    assert.equal(hit.match, 'id');
  }
  const benNotes = (await benTab()).children!.find(node => node.id === linking.id)!.notes;
  // A link to a task in the goal uses the shared ID; a link to Ada's private task keeps its opaque ID.
  assert.equal(benNotes, `Needs [the budget](#${benBudget.shortId}), [salary](#${secret.id}), [gone](#id_999) and [top](#top).`);
  const benWorkspace = (await ben.read()).workspace!;
  assert.equal(resolveTaskLink(benWorkspace, benBudget.shortId!, benWorkspace.tabs.find(tab => tab.id === joined.tabId)!.tree.id)?.title, 'Set budget');
  assert.equal(resolveTaskLink(benWorkspace, secret.id), null);
  assert.ok(!JSON.stringify(benWorkspace).includes(secretTitle));

  // Syncing with no edits sends nothing, however often it runs.
  const before = updates();
  for (let round = 0; round < 2; round++) await sync();
  assert.equal(updates(), before);

  // Ben can address the task and its goal with the same public ID.
  const back = `Back to [the plan](#${(await benTab()).children!.find(node => node.id === linking.id)!.shortId}).`;
  await ben.tool('set_notes', { tabId: joined.tabId, nodeId: benBudget.shortId, notes: back });
  await ben.shares.sync();
  await ada.shares.sync();
  assert.equal(updates(), before + 1);
  const adaBudget = (await ada.read()).workspace!.tabs.find(tab => tab.id === sharedGoal.tabId)!.tree.children!.find(node => node.id === budget.id)!;
  assert.equal(adaBudget.notes, back);
  assert.equal(adaBudget.shortId, budget.shortId);
  assert.equal(await adaNotes(), notes);
  const refreshed = (await ada.read()).workspace!;
  assert.equal(resolveTaskLink(refreshed, budget.shortId)?.nodeId, budget.id);
  assert.equal(findBacklinks(refreshed, linking.id)[0].nodeId, budget.id);
  for (let round = 0; round < 2; round++) await sync();
  assert.equal(updates(), before + 1, 'the round trip settles');
});
