import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Workspace } from '../src/shared/types.ts';
import { assignShortIds, movedIdNotes, resolveIdArgs } from '../src/shared/short-ids.ts';

test('goals get letters, tasks count from 1 in each goal, and old IDs still work', () => {
  const workspace: Workspace = { tabs: [
    { id: 'tab_a', tree: { id: 'a', title: 'A', shortId: 'id_3', children: [
      { id: 'b', title: 'B', children: [{ id: 'e', title: 'E', shortId: 'id_9' }] },
      { id: 'c', title: 'C', shortId: 'id_4' },
    ] } },
    { id: 'tab_b', tree: { id: 'd', title: 'D', shortId: 'nonsense', children: [{ id: 'f', title: 'F' }] } },
  ] };
  assert.equal(assignShortIds(workspace), true);
  const [a, d] = workspace.tabs.map(tab => tab.tree);
  assert.match(a.code!, /^[bcdfghjkmnpqrstvwxyz]{3}$/);
  assert.notEqual(a.code, d.code);
  const A = `gl_${a.code}`;
  assert.deepEqual([a, a.children![0], a.children![0].children![0], a.children![1], d.children![0]].map(node => node.shortId), [A, `${A}1`, `${A}2`, `${A}3`, `gl_${d.code}1`]);
  assert.equal(assignShortIds(workspace), false, 'IDs stay as they are');
  assert.deepEqual(resolveIdArgs(workspace, { nodeId: `${A}3`.toUpperCase(), tabId: d.shortId }), { nodeId: 'c', tabId: 'tab_b' });
  assert.equal(resolveIdArgs(workspace, { nodeId: 'ID_4' }).nodeId, 'c');
  assert.deepEqual(movedIdNotes(workspace, ['id_4', `${A}3`, 'words', 4]), [`id_4 is now ${A}3.`]);
  assert.throws(() => resolveIdArgs(workspace, { nodeId: 'id_99' }), /Task not found: id_99/);
  // A new task gets the next number, and a copy of a number gets another.
  a.children!.push({ id: 'g', title: 'G' }, { id: 'h', title: 'H', number: 2 });
  assignShortIds(workspace);
  assert.deepEqual(a.children!.slice(2).map(node => node.shortId), [`${A}4`, `${A}5`]);
  // A deleted task's number is not used again, so an old message never names another task.
  a.children!.pop();
  a.children!.push({ id: 'i', title: 'I' });
  assignShortIds(workspace);
  assert.equal(a.children!.at(-1)!.shortId, `${A}6`);
  assert.throws(() => resolveIdArgs(workspace, { nodeId: `${A}5` }), /Task not found/);
});
