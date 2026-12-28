// Merging the order of goals and tasks when two sides changed something.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mergeWorkspace } from '../src/shared/merge.ts';

const list = (ids: string, titles: Record<string, string> = {}) => [...ids].map(id => ({ id, title: titles[id] ?? id }));
const order = (items: { id: string }[]) => items.map(item => item.id).join('');

test('a new order stays when the other side only changed what is in the items', () => {
  const merged = mergeWorkspace(list('abc'), list('cab'), list('abc', { a: 'Edited' }));
  assert.equal(order(merged), 'cab');
  assert.equal(merged.find(item => item.id === 'a')!.title, 'Edited');
});

test('a new order stays when the other side also added or deleted an item', () => {
  assert.equal(order(mergeWorkspace(list('abc'), list('cab'), list('abcd'))), 'cabd');
  assert.equal(order(mergeWorkspace(list('abc'), list('cab'), list('ab'))), 'ab');
  assert.equal(order(mergeWorkspace(list('abc'), list('cabx'), list('abcd'))), 'cabxd');
});

test('the other side keeps its order when it moved items too, or when only it did', () => {
  assert.equal(order(mergeWorkspace(list('abc'), list('cab'), list('bac'))), 'bac');
  assert.equal(order(mergeWorkspace(list('abc'), list('abc', { b: 'Edited' }), list('bac'))), 'bac');
  assert.equal(order(mergeWorkspace(list('abc'), list('abcx'), list('abcd'))), 'abcdx');
});
