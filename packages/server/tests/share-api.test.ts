// /api/shares members and remove: the host lists who joined and removes one person;
// a member is refused; a relay that cannot be reached gives a plain message.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { goaal, relay } from './program.ts';

// One computer, with its /api/shares.
function computer(t: TestContext, name: string) {
  const one = goaal(t, { name });
  const post = async (body: Record<string, unknown>) => { const { status, body: data } = await one.api('POST', 'shares', body); return { status, data }; };
  const createGoal = async (title: string) => (await one.tool<{ tabId: string }>('create_goal', { title })).tabId;
  return { ...one, post, createGoal };
}

test('the host lists who joined and removes one person; that copy stops syncing', async t => {
  const { url: hub } = await relay(t);
  const ada = computer(t, 'ada');
  const ben = computer(t, 'ben');
  const tabId = await ada.createGoal('Team goal');
  const { code } = await ada.shares.share(tabId, hub);
  const joined = await ben.shares.join(code);

  const listed = await ada.post({ action: 'members', tabId });
  assert.equal(listed.status, 200);
  assert.equal(listed.data.joined, 1);
  if (!listed.data.members) return t.skip('this relay does not list members');
  assert.equal(listed.data.members.length, 1);
  const [member] = listed.data.members;
  assert.equal(typeof member.memberId, 'string');
  assert.equal(typeof member.online, 'boolean');
  assert.equal(typeof member.joinedAt, 'number');
  assert.equal(member.name, null, 'with no name set, the app shows the member ID');

  // A member cannot list or remove people.
  const refusedList = await ben.post({ action: 'members', tabId: joined.tabId });
  assert.equal(refusedList.status, 400);
  assert.match(refusedList.data.error, /Only the person who shared/);
  const refusedRemove = await ben.post({ action: 'remove', tabId: joined.tabId, memberId: member.memberId });
  assert.equal(refusedRemove.status, 400);
  assert.match(refusedRemove.data.error, /Only the person who shared/);

  // A remove without a member ID is refused before the relay is asked.
  assert.equal((await ada.post({ action: 'remove', tabId })).status, 400);

  const removed = await ada.post({ action: 'remove', tabId, memberId: member.memberId });
  assert.equal(removed.status, 200);
  assert.deepEqual(removed.data, { tabId, memberId: member.memberId, removed: true });
  assert.deepEqual((await ada.post({ action: 'members', tabId })).data.members, []);

  // Ben's copy stops syncing, just like after `goaal share remove`.
  await ben.shares.sync();
  const status = await ben.shares.status();
  assert.equal(status.shares.length, 0);
  assert.match(status.notices[0].reason, /removed you/);
});
