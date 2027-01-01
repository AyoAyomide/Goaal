// What two people get who change the same goal at the same time, when one of them moves a task.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validWorkspace } from '../../src/models/goal-rules.ts';
import { mergeWorkspace } from '../../src/shared/merge.ts';
import { moveTask } from '../../src/shared/move-task.ts';
import { markSubtree, measure, settleEmptied, settleMark, setTaskState } from '../../src/shared/task-state.ts';
import type { GoalNode } from '../../src/shared/types.ts';

const task = (id: string, ...children: GoalNode[]): GoalNode => ({ id, title: id, completed: false, collapsed: false, children });
const show = (node: GoalNode): string => node.title + (node.children?.length ? `(${node.children.map(show).join(' ')})` : '');
function find(node: GoalNode, id: string): GoalNode | undefined {
  if (node.id === id) return node;
  for (const child of node.children ?? []) { const found = find(child, id); if (found) return found; }
  return undefined;
}
const move = (id: string, to: string, position?: number) => (root: GoalNode): void => { moveTask(root, find(root, id)!, find(root, to)!, position); };
const remove = (id: string) => (root: GoalNode): void => {
  const cut = (node: GoalNode): void => { node.children = node.children!.filter(child => child.id !== id); node.children.forEach(cut); };
  cut(root);
};
const rename = (id: string, title: string) => (root: GoalNode): void => { find(root, id)!.title = title; };

const start = (): GoalNode => task('goal', task('A', task('a')), task('B'), task('T', task('t')));
// The result when mine is `local` and theirs is `remote`, for a goal inside a workspace and for one alone.
function merged(mine: (root: GoalNode) => void, theirs: (root: GoalNode) => void): string {
  const [base, local, remote] = [start(), start(), start()];
  mine(local);
  theirs(remote);
  const workspace = (tree: GoalNode) => ({ tabs: [{ id: 'tab', tree }] });
  const alone = mergeWorkspace(base, local, remote);
  assert.deepEqual(mergeWorkspace(workspace(base), workspace(local), workspace(remote)), workspace(alone));
  return show(alone);
}

test('a moved task keeps what the other person changed, whoever saves last', () => {
  const [moved, changed] = [move('T', 'A'), (root: GoalNode) => { rename('T', 'New')(root); find(root, 'T')!.children!.push(task('added')); rename('t', 'sub')(root); }];
  assert.equal(merged(moved, changed), 'goal(A(a New(sub added)) B)');
  assert.equal(merged(changed, moved), 'goal(A(a New(sub added)) B)');
});

test('a move keeps its place in the list', () => {
  assert.equal(merged(move('T', 'A', 1), rename('T', 'New')), 'goal(A(New(t) a) B)');
  assert.equal(merged(rename('T', 'New'), move('T', 'A', 1)), 'goal(A(New(t) a) B)');
});

test('moved to two places, a task is in one of them', () => {
  assert.equal(merged(move('T', 'A'), move('T', 'B')), 'goal(A(a T(t)) B)');
  assert.equal(merged(move('T', 'B'), move('T', 'A')), 'goal(A(a) B(T(t)))');
});

test('two tasks moved into each other are both kept', () => {
  assert.equal(merged(move('A', 'B'), move('B', 'A')), 'goal(B(A(a)) T(t))');
  assert.equal(merged(move('B', 'A'), move('A', 'B')), 'goal(A(a B) T(t))');
});

test('a task moved under one that the other person deleted stays', () => {
  assert.equal(merged(move('T', 'A'), remove('A')), 'goal(B T(t))');
  assert.equal(merged(remove('A'), move('T', 'A')), 'goal(B T(t))');
});

test('a task that was deleted stays deleted, also when the other person moved it', () => {
  assert.equal(merged(move('T', 'A'), remove('T')), 'goal(A(a) B)');
  assert.equal(merged(remove('T'), move('T', 'A')), 'goal(A(a) B)');
});

test('a task moved under a new task goes there', () => {
  const intoNew = (root: GoalNode): void => { root.children!.push(task('N')); move('T', 'N')(root); };
  assert.equal(merged(intoNew, rename('T', 'New')), 'goal(A(a) B N(New(t)))');
  assert.equal(merged(rename('T', 'New'), intoNew), 'goal(A(a) B N(New(t)))');
});

test('what cannot be moved is refused, and nothing changes', () => {
  const root = start();
  assert.throws(() => move('goal', 'A')(root), /A goal cannot be moved/);
  assert.throws(() => move('T', 'T')(root), /cannot go under itself/);
  assert.throws(() => move('T', 't')(root), /cannot go under itself/);
  assert.deepEqual(root, start());
});

test('a done task stays done when its last subtask moves away', () => {
  const root = start();
  find(root, 'a')!.completed = true;
  move('a', 'B')(root);
  assert.equal(measure(find(root, 'A')!, false).state, 'complete');
  assert.equal(measure(find(root, 'B')!, false).state, 'complete');
  move('t', 'B')(root);
  assert.equal(measure(find(root, 'B')!, false).state, 'open');
  assert.equal(measure(find(root, 'T')!, false).state, 'open');
});

const percent = (root: GoalNode, id: string): number => measure(find(root, id)!, root.reviewStep === true).progress;

test('a finished task keeps its own work when tasks move under it, and is done again when they leave', () => {
  const root = start();
  find(root, 'B')!.completed = true;
  move('T', 'B')(root);
  assert.deepEqual([percent(root, 'B'), percent(root, 'T')], [50, 0]);
  move('a', 'B')(root);
  assert.equal(percent(root, 'B'), 33);
  find(root, 't')!.completed = true;
  assert.equal(percent(root, 'B'), 67);
  find(root, 'a')!.completed = true;
  assert.equal(measure(find(root, 'B')!, false).state, 'complete');
  find(root, 't')!.completed = false;
  move('T', 'A')(root);
  move('a', 'A')(root);
  assert.equal(measure(find(root, 'B')!, false).state, 'complete');
});

test('a chain of finished tasks loses only a part for an open task at its end', () => {
  const root = start();
  for (const id of ['a', 'B']) find(root, id)!.completed = true;
  move('B', 'a')(root);
  assert.equal(percent(root, 'a'), 100);
  move('T', 'B')(root);
  assert.deepEqual([percent(root, 'B'), percent(root, 'a')], [50, 75]);
});

test('an open task and a place in the same list get no extra part', () => {
  const root = start();
  move('T', 'B')(root);
  assert.equal(percent(root, 'B'), 0);
  find(root, 'a')!.completed = true;
  move('a', 'A', 1)(root);
  find(root, 'a')!.completed = false;
  assert.equal(percent(root, 'A'), 0);
});

test('reopening a task or sending it back takes its own work back too', () => {
  const reopened = start();
  find(reopened, 'B')!.completed = true;
  move('T', 'B')(reopened);
  markSubtree(find(reopened, 'B')!, false);
  assert.equal(percent(reopened, 'B'), 0);
  const back = { ...start(), reviewStep: true };
  find(back, 'B')!.completed = true;
  move('T', 'B')(back);
  setTaskState(back, find(back, 'B')!, 'open');
  assert.equal(percent(back, 'B'), 0);
});

test('two people who move tasks under the same finished task both keep its work', () => {
  const done = (): GoalNode => { const root = start(); find(root, 'B')!.completed = true; return root; };
  const [base, local, remote] = [done(), done(), done()];
  move('T', 'B')(local);
  move('a', 'B')(remote);
  const both = mergeWorkspace(base, local, remote);
  assert.equal(percent(both, 'B'), 33);
  // As undo does it: back to what was there.
  assert.equal(measure(find(mergeWorkspace(local, local, base), 'B')!, false).state, 'complete');
});

// The app also writes `completed` on a task whose parts are all done.
const settle = (root: GoalNode): GoalNode => {
  measure(root, root.reviewStep === true, (node, { state }, finished) => { settleMark(node, state, finished); node.completed = state === 'complete'; });
  return root;
};

test('an open task is open again when the done task under it leaves', () => {
  for (const save of [settle, (root: GoalNode) => root]) {
    const root = start();
    find(root, 'a')!.completed = true;
    move('a', 'B')(root);
    save(root);
    assert.equal(percent(root, 'B'), 100);
    move('a', 'A')(root);
    save(root);
    assert.equal(percent(root, 'B'), 0);
    // The same when it is deleted there.
    move('a', 'B')(root);
    save(root);
    remove('a')(root);
    settleEmptied(find(root, 'B')!);
    assert.equal(percent(save(root), 'B'), 0);
  }
  // Someone completed it meanwhile, so it stays done.
  const root = start();
  find(root, 'a')!.completed = true;
  move('a', 'B')(root);
  markSubtree(find(root, 'B')!, true);
  move('a', 'A')(root);
  assert.equal(percent(root, 'B'), 100);
});

test('a task that waits for approval still waits after a done task came and left', () => {
  const root = { ...start(), reviewStep: true };
  setTaskState(root, find(root, 'B')!, 'review');
  find(root, 'a')!.completed = true;
  move('a', 'B')(root);
  move('a', 'A')(settle(root));
  assert.equal(measure(find(settle(root), 'B')!, true).state, 'review');
});

test('finished work counts the same after two people changed it, whoever saves last', () => {
  const both = (change: (root: GoalNode) => void, mine: (root: GoalNode) => void, theirs: (root: GoalNode) => void): number[] => {
    const make = (...changes: ((root: GoalNode) => void)[]): GoalNode => { const root = start(); for (const step of [change, ...changes]) { step(root); settle(root); } return root; };
    const [base, local, remote] = [make(), make(mine), make(theirs)];
    return [[local, remote], [remote, local]].map(([one, other]) => percent(settle(mergeWorkspace(base, one, other)), 'B'));
  };
  const tick = (id: string, done = true) => (root: GoalNode): void => { markSubtree(find(root, id)!, done); };
  // One connects a task to it, the other reopens it.
  assert.deepEqual(both(tick('B'), move('T', 'B'), tick('B', false)), [0, 0]);
  // One finishes it, the other connects an open task to it.
  assert.deepEqual(both(() => {}, tick('B'), move('T', 'B')), [50, 50]);
  // One reopens it, the other takes its only subtask away.
  assert.deepEqual(both(root => { tick('B')(root); move('T', 'B')(root); }, tick('B', false), move('T', 'A')), [0, 0]);
  // An open task with two done tasks: each person takes one away.
  assert.deepEqual(both(root => { tick('a')(root); tick('T')(root); move('a', 'B')(root); move('T', 'B')(root); }, move('a', 'A'), move('T', 'goal')), [0, 0]);
});

test('undoing the first of two moves keeps the finished work', () => {
  const base = start();
  find(base, 'B')!.completed = true;
  const first = structuredClone(base);
  move('T', 'B')(first);
  settle(first);
  const second = structuredClone(first);
  move('a', 'B')(second);
  settle(second);
  assert.equal(percent(settle(mergeWorkspace(first, second, base)), 'B'), 50);
});

test('a move past the 100 levels that a goal can have is refused', () => {
  const chain = (name: string, length: number): GoalNode => {
    let node = task(`${name}${length}`);
    for (let number = length - 1; number > 0; number--) node = task(`${name}${number}`, node);
    return node;
  };
  const root = task('goal', chain('a', 60), chain('b', 60));
  const valid = (): boolean => validWorkspace({ tabs: [{ id: 'tab', tree: root }] });
  assert.throws(() => move('b1', 'a41')(root), /up to 100 levels/);
  assert.equal(root.children!.length, 2);
  move('b1', 'a40')(root);
  assert.equal(valid(), true);
});
